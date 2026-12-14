const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

class FakeFileReader {
  readAsDataURL(blob) {
    setTimeout(() => {
      this.result = 'data:' + (blob.type || 'image/png') + ';base64,' +
        Buffer.from(blob.__data || '').toString('base64');
      this.onload?.();
    }, 0);
  }
}

function mediaContext() {
  const saved = [];
  const blobs = new Map([['img_keep', { type: 'image/png', __data: 'keep' }]]);
  const context = vm.createContext({
    console: { warn() {} },
    FileReader: FakeFileReader,
    Blob,
    atob,
    imgDB: {
      getBlob: async id => blobs.get(id) || null,
      save: async (id, blob) => { saved.push({ id, blob }); blobs.set(id, blob); }
    }
  });
  const start = html.indexOf('function collectLocalMediaIds(');
  const end = html.indexOf('// ===== 马甲生图参考图 =====', start);
  assert.ok(start >= 0 && end > start, 'media helper source exists');
  vm.runInContext(html.slice(start, end), context);
  return { context, blobs, saved };
}

test('character media export collects nested local image ids from chat and memory', () => {
  const { context } = mediaContext();
  const messages = [
    { text: '[图片] 桌面', image: 'img_chat' },
    { text: '普通消息', image: '' },
    { meta: { avatar: 'img_nested' } }
  ];
  const memory = { keyEvents: [{ image: 'img_memory' }], summary: 'https://example.com/a.png' };
  assert.deepEqual(
    [...context.collectLocalMediaIds([messages, memory])].sort(),
    ['img_chat', 'img_memory', 'img_nested']
  );
  assert.deepEqual([...context.collectLocalMediaIds([null, 1, 'img_x', 'data:image/png;base64,a'])], ['img_x']);
});

test('character media export reads existing blobs and skips missing entries', async () => {
  const { context, blobs } = mediaContext();
  blobs.set('img_gone', null);
  const media = await context.exportLocalMedia(['img_keep', 'img_missing']);
  assert.deepEqual(Object.keys(media), ['img_keep']);
  assert.equal(media.img_keep, 'data:image/png;base64,a2VlcA==');
});

test('character media import restores the same id and reports unusable entries', async () => {
  const { context, saved } = mediaContext();
  const failed = await context.importLocalMedia({
    img_ok: 'data:image/webp;base64,b2s=',
    'bad id': 'data:image/png;base64,b2s=',
    img_bad: 'not-a-data-url',
  });
  assert.equal(failed, 2);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, 'img_ok');
  assert.equal(saved[0].blob.type, 'image/webp');
  assert.equal(await saved[0].blob.text(), 'ok');
});

test('character archive writes media and restores it before chat messages', () => {
  assert.match(html, /type: 'character_save'[\s\S]{0,300}media\s*\}/);
  const importBlock = html.slice(html.indexOf("mb.querySelector('#_mm_import_save').onclick"), html.indexOf("mb.querySelector('#_mm_select')"));
  const mediaAt = importBlock.indexOf('await importLocalMedia(data.media)');
  const messagesAt = importBlock.indexOf('saveMsgs(c.id, data.messages)');
  assert.ok(mediaAt >= 0 && messagesAt > mediaAt, 'media is restored before chat messages');
  assert.match(importBlock, /failedMedia/);
});

test('full backup prefers current store values over stale migrated localStorage copies', async () => {
  let exported;
  const stored = new Map([['theme', 'new-theme']]);
  const entries = { ot_theme: '"old-theme"', customCSS: 'body{}' };
  const local = {
    getItem: key => entries[key] ?? null,
    ...entries
  };
  const context = vm.createContext({
    console: { warn() {} },
    Blob,
    atob,
    btoa,
    localStorage: local,
    store: { cache: Object.fromEntries(stored) },
    embApi: {}, imgApi: {}, imgApiList: [], activeImgApiId: '',
    ttsApi: {}, apiList: [], activeApiId: '',
    imgDB: {},
    navigator: { userAgent: 'node' },
    URL: { createObjectURL: blob => { exported = blob; return 'blob:backup'; } },
    showModal(_title, render) {
      render({ innerHTML: '', querySelector: () => ({}) }, () => {});
    },
    alert() {}
  });
  const start = html.indexOf('async function exportAllData(){');
  const end = html.indexOf('function importAllData()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(html.slice(start, end), context);
  await context.exportAllData();
  const data = JSON.parse(await exported.text());
  assert.equal(data.ot_theme, '"new-theme"');
  assert.equal(data.customCSS, 'body{}');
});
