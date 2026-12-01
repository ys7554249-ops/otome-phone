const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
const plain = value => JSON.parse(JSON.stringify(value));
function environment(legacy = null) {
  const data = new Map([['activeDungeon', legacy]]), alerts = [], requests = [], nodes = new Map();
  const personas = { p: {}, q: {} }, nurture = { c: { fatigue: 98, lastFatigueDecay: 1, freePoints: 7 } };
  let cleanup;
  const node = () => ({ style: {}, isConnected: true, value: '', appendChild() {}, querySelector: key => get(key), querySelectorAll: () => [] });
  const get = key => nodes.get(key) || nodes.set(key, node()).get(key);
  const context = vm.createContext({
    activePersonaId: 'p', store: { get: (key, fallback) => data.has(key) ? data.get(key) : fallback,
      set: (key, value) => data.set(key, plain(value)), _realKey: key => key },
    P: () => personas[context.activePersonaId], charList: [], $: get, isN: () => false,
    render() { cleanup?.(); cleanup = null; }, _setPageTeardown: fn => { cleanup = fn; },
    alert: message => alerts.push(message), confirm: () => true, escHtml: String,
    getNurtureData: id => ({ ...nurture[id] }), saveNurtureData: (id, value) => { nurture[id] = { ...value }; },
    addDungeonFatigue: (id, amount) => { nurture[id].fatigue = Math.min(100, nurture[id].fatigue + amount); },
    buildDungeonTeam: () => [{ id: 'c', name: '角色', stats: {}, bonus: {} }],
    teamAssistBonus: () => 0, STATS4: ['strength', 'intelligence', 'charm', 'luck'], SN4: {},
    imgApi: null, mkStoryCard: () => ({}), _aiShowErr() {},
    askAIJson(...args) { return new Promise((resolve, reject) => requests.push({ args, resolve, reject })); },
    getApi: () => ({ key: 'fake' }), uid: () => 'template', dungeonTemplates: [], saveDungeonTemplates() {},
    showModal(title, build) { context.modal = node(); build(context.modal, () => { context.modal.isConnected = false; }); },
  });
  context.window = context;
  const run = code => vm.runInContext(code, context);
  run(section("let activeDungeon = store.get(", '\nfunction saveDungeonTemplates'));
  run(section('function saveActiveDungeon()', '\nfunction saveInventory()'));
  run(section('async function doDungeonAdvance(', '\nasync function doDungeonComplete('));
  const start = id => { context.next = { id, templateId: 't', currentRound: 0, maxRounds: 8, status: 'ongoing', story: [], oocCount: 0, npcAffection: { NPC: 0 }, npcProfiles: { NPC: { relation: '陌生' } } }; run('activeDungeon=next;saveActiveDungeon()'); return context.next; };
  const current = () => run('activeDungeon');
  const advance = text => context.doDungeonAdvance({ name: '副本' }, { name: '角色' }, null, text || '');
  return { context, run, data, alerts, requests, nurture, start, current, advance, get };
}

test('legacy migration is idempotent; multiple saves survive switching, reload and persona isolation', () => {
  const old = { id: 'old', story: [], status: 'ongoing', currentRound: 3 };
  const e = environment(old);
  e.context.loadDungeonSessions(); e.context.loadDungeonSessions();
  assert.equal(e.data.get('dungeonSessions').length, 1);
  assert.equal(e.current().personaId, 'p');
  e.start('second');
  assert.equal(e.data.get('dungeonSessions').length, 2);
  assert.equal(e.context.selectDungeonSession('old'), true);
  assert.equal(e.current().currentRound, 3);
  e.context.activePersonaId = 'q'; e.context.loadDungeonSessions();
  assert.equal(e.current(), null);
  assert.equal(e.context.selectDungeonSession('old'), false);
  e.start('third');
  e.context.activePersonaId = 'p'; e.context.loadDungeonSessions();
  assert.equal(e.current().id, 'old');
  e.run("dungeonSessions=store.get('dungeonSessions',[]);activeDungeon=store.get('activeDungeon',null)");
  e.context.loadDungeonSessions();
  assert.equal(e.data.get('dungeonSessions').length, 3);
  assert.equal(e.context.leaveDungeon(e.current()), true);
  assert.deepEqual(e.data.get('dungeonSessions').map(d => d.id), ['second', 'third']);
});

test('switching away and back rejects late progression and permits a new request', async () => {
  const e = environment();
  e.start('a'); const pending = e.advance('旧行动');
  await e.advance('重复点击'); assert.equal(e.requests.length, 1);
  e.start('b'); e.context.selectDungeonSession('a');
  const retry = e.advance('新行动');
  e.requests[0].resolve({ story: '迟到' }); await pending;
  assert.equal(e.current().currentRound, 0);
  e.requests[1].resolve({ story: '新剧情' }); await retry;
  assert.equal(e.current().currentRound, 1);
  assert.equal(e.current().story.at(-1).text, '新剧情');
});

test('rewind restores scores, profiles, memory, rounds, OOC and capped fatigue across reload', async () => {
  const e = environment(); const d = e.start('a');
  const pending = e.advance('行动');
  e.requests[0].resolve({ story: '到达山洞', ooc: true, npcChanges: [{ name: 'NPC', delta: 8 }], npcProfiles: [{ name: 'NPC', relation: '信任' }], stateUpdates: { location: '山洞', facts: ['找到钥匙'] } });
  await pending;
  assert.equal(d.npcAffection.NPC, 8); assert.equal(e.nurture.c.fatigue, 100);
  const next = e.advance(); e.requests[1].resolve({ story: '第二轮' }); await next;
  e.run("activeDungeon=JSON.parse(JSON.stringify(store.get('activeDungeon')))");
  assert.equal(e.context.rewindDungeon(e.current(), 1), true);
  assert.equal(e.current().currentRound, 0); assert.equal(e.current().oocCount, 0);
  assert.equal(e.current().npcAffection.NPC, 0); assert.equal(e.current().npcProfiles.NPC.relation, '陌生');
  assert.deepEqual(plain(e.current().dungeonMemory.facts), []);
  assert.equal(e.current().story.length, 0); assert.equal(e.nurture.c.fatigue, 98);
  assert.equal(e.nurture.c.freePoints, 7);
});

test('legacy rollback, shared fatigue conflicts, pending and rewarded sessions preserve data', async () => {
  const e = environment(); const d = e.start('a'); d.currentRound = 3;
  assert.equal(e.context.rewindDungeon(d), false); assert.match(e.alerts.at(-1), /旧存档/);
  const pending = e.advance();
  assert.equal(e.context.rewindDungeon(d), false);
  e.requests[0].resolve({ story: '新一轮' }); await pending;
  e.nurture.c.lastFatigueDecay = 2;
  const before = plain(d);
  assert.equal(e.context.rewindDungeon(d), false);
  assert.deepEqual(plain(d), before); assert.match(e.alerts.at(-1), /其他副本或活动/);
  d._settleData = {};
  assert.equal(e.context.rewindDungeon(d), false);
});

test('writing settings reach the actual prompt and token budget with bounded defaults', async () => {
  const e = environment(); const d = e.start('a');
  assert.equal(e.context.dungeonWritingSettings().max, 1200);
  assert.equal(e.context.dungeonWritingSettings({ length: 999999 }).length, 1000);
  d.writing = { instructions: '细腻心理，增加对话', length: 2000 };
  const pending = e.advance();
  assert.match(e.requests[0].args[0], /1600-2400字/);
  assert.match(e.requests[0].args[0], /细腻心理，增加对话/);
  assert.equal(e.requests[0].args[2], 8800);
  e.requests[0].resolve(null); await pending;
  assert.equal(d.roundHistory, undefined);
  assert.equal(e.context.dungeonWritingSettings({ instructions: 'x'.repeat(5000) }).instructions.length, 4000);
});

test('template generation blocks repeat clicks and ignores closed modal results', async () => {
  const e = environment();
  e.run(section('function openAIDungeonGen()', '// 开始副本'));
  e.context.openAIDungeonGen();
  const first = e.get('#_aidgg').onclick();
  await e.get('#_aidgg').onclick();
  assert.equal(e.requests.length, 1);
  e.context.modal.isConnected = false;
  e.requests[0].resolve({ name: '迟到模板' }); await first;
  assert.equal(e.context.dungeonTemplates.length, 0);
  assert.equal(e.get('#_aidga').onclick, undefined);
});
