const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
const plain = value => JSON.parse(JSON.stringify(value));

function setup() {
  const inputs = [], alerts = [], renders = [], writes = [], pending = [];
  let nextId = 0;
  const context = vm.createContext({
    document: { createElement: () => {
      const input = { click() {} };
      inputs.push(input);
      return input;
    } },
    alert: message => alerts.push(message),
    render: page => renders.push(page),
    $: selector => selector === '#_mplaylist' ? {} : null,
    uid: () => `song-${++nextId}`,
    saveAudioBlob: file => new Promise((resolve, reject) => pending.push({ file, resolve, reject })),
    dataDB: {
      set: async (key, value) => { writes.push({ key, value: plain(value) }); },
      del: async () => {}
    },
    activeApiId: '', activeImgApiId: '', curTheme: '', shopItems: {},
    loadCharList: () => [], readStickers: () => [], normalizeWallet() {},
    normalizeGroupOwners() {}, loadDungeonSessions() {}, cancelGroupInvitesForSlot() {},
    _chatRequestOwners: new Map(), _memoryScopeEpoch: 0
  });
  vm.runInContext([
    source('const GLOBAL_KEYS =', '// ===== TTS'),
    source('let musicList=store.get(', 'let musicState='),
    source('function getSavesMeta()', 'async function createSlot('),
    source('async function deleteSlot(', 'async function renameSlot('),
    source('function addMusicFromFile()', 'function addMusicFromUrl(')
  ].join('\n'), context);
  const store = vm.runInContext('store', context);
  store.setRaw('_saves_meta', { list: [{ id: 'default' }, { id: 'other' }] });
  store.setRaw('slot_default::musicList', [{ id: 'old', title: 'Original' }]);
  store.setRaw('slot_other::musicList', [{ id: 'other-song', title: 'Other' }]);
  context.reloadAllSlotData();
  writes.length = 0;
  return {
    context, store, inputs, alerts, renders, writes, pending,
    list: slot => plain(store.getRaw(`slot_${slot}::musicList`, [])),
    currentList: () => plain(vm.runInContext('musicList', context)),
    import: files => {
      context.addMusicFromFile();
      return inputs.at(-1).onchange({ target: { files: files.map(name => ({ name })) } });
    }
  };
}

test('switching slots during audio storage appends only to the original slot', async () => {
  const env = setup();
  const importing = env.import(['Artist - First.mp3', 'Second.ogg']);
  assert.equal(env.pending.length, 1);
  await env.context.switchSlot('other');
  env.pending[0].resolve('aud_first');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(env.pending.length, 2);
  env.pending[1].resolve('aud_second');
  await importing;
  assert.deepEqual(env.list('default').map(song => song.title), ['Original', 'First', 'Second']);
  assert.deepEqual(env.list('other'), [{ id: 'other-song', title: 'Other' }]);
  assert.deepEqual(env.currentList(), env.list('other'));
  assert.deepEqual(env.alerts, []);
  assert.deepEqual(env.renders, []);
  assert.equal(env.writes.filter(write => write.key === 'slot_other::musicList').length, 0);
});

test('deleting the original slot during audio storage never recreates its list', async () => {
  const env = setup();
  const importing = env.import(['First.mp3']);
  assert.equal(await env.context.deleteSlot('default'), true);
  env.pending[0].resolve('aud_first');
  await importing;
  assert.equal(env.store.getRaw('slot_default::musicList'), undefined);
  assert.deepEqual(env.list('other'), [{ id: 'other-song', title: 'Other' }]);
  assert.deepEqual(env.currentList(), env.list('other'));
  assert.deepEqual(env.alerts, []);
  assert.deepEqual(env.renders, []);
  assert.equal(env.writes.filter(write => write.key.endsWith('::musicList')).length, 0);
});

test('completion preserves concurrent removals, edits and additions to the original list', async () => {
  const env = setup();
  const importing = env.import(['First.mp3']);
  await env.context.switchSlot('other');
  const edited = [{ id: 'added', title: 'Added then renamed', artist: 'Edited' }];
  env.store.setRaw('slot_default::musicList', edited);
  env.pending[0].resolve('aud_first');
  await importing;
  assert.deepEqual(env.list('default').slice(0, 1), edited);
  assert.deepEqual(env.list('default').map(song => song.title), ['Added then renamed', 'First']);
});

test('ordinary import persists song metadata and refreshes the current playlist', async () => {
  const env = setup();
  const importing = env.import(['Artist - Title.mp3']);
  env.pending[0].resolve('aud_title');
  await importing;
  const songs = env.list('default');
  assert.equal(songs.length, 2);
  assert.deepEqual(songs[0], { id: 'old', title: 'Original' });
  assert.deepEqual({ ...songs[1], addTime: '' }, {
    id: 'song-1', title: 'Title', artist: 'Artist', audioId: 'aud_title', url: '', addTime: ''
  });
  assert.ok(songs[1].addTime);
  assert.deepEqual(env.currentList(), songs);
  assert.deepEqual(env.alerts, ['已添加 1 首歌']);
  assert.deepEqual(env.renders, ['music']);
  assert.deepEqual(env.writes, [{ key: 'slot_default::musicList', value: songs }]);
});

test('current-slot list replacements during import survive completion', async () => {
  const env = setup();
  const importing = env.import(['First.mp3']);
  env.store.set('musicList', [{ id: 'replacement', title: 'Replacement' }]);
  env.context.reloadAllSlotData();
  env.pending[0].resolve('aud_first');
  await importing;
  assert.deepEqual(env.currentList().map(song => song.title), ['Replacement', 'First']);
  assert.deepEqual(env.currentList(), env.list('default'));
});

test('overlapping imports preserve both completed batches', async () => {
  const env = setup();
  const first = env.import(['First.mp3']);
  const second = env.import(['Second.mp3']);
  env.pending[1].resolve('aud_second');
  await second;
  env.pending[0].resolve('aud_first');
  await first;
  assert.deepEqual(env.list('default').map(song => song.title), ['Original', 'Second', 'First']);
  assert.deepEqual(env.currentList(), env.list('default'));
});

test('failed audio writes are handled and remaining files still import', async () => {
  const env = setup();
  const importing = env.import(['Broken.mp3', 'Good.mp3']);
  env.pending[0].reject(new Error('Disk full'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(env.pending.length, 2);
  env.pending[1].resolve('aud_good');
  await assert.doesNotReject(importing);
  assert.deepEqual(env.list('default').map(song => song.title), ['Original', 'Good']);
  assert.match(env.alerts[0], /已添加 1 首歌.*1.*失败/);
});

test('an entirely failed batch leaves the list intact and reports failure', async () => {
  const env = setup();
  const importing = env.import(['Broken.mp3']);
  env.pending[0].reject(new Error('Disk full'));
  await assert.doesNotReject(importing);
  assert.deepEqual(env.currentList(), [{ id: 'old', title: 'Original' }]);
  assert.deepEqual(env.list('default'), env.currentList());
  assert.deepEqual(env.writes, []);
  assert.deepEqual(env.renders, []);
  assert.match(env.alerts[0], /1.*失败/);
});
