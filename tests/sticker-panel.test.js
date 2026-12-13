const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

// Node 22: node --test tests/sticker-panel.test.js (local dependencies or NODE_PATH).
let skip = false;
try {
  require.resolve('jsdom');
  require.resolve('fake-indexeddb');
} catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err;
  skip = 'Install with npm install --no-save jsdom@26 fake-indexeddb@6.2.9';
}

function loadPage(errors) {
  const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');
  const { IDBFactory } = require('fake-indexeddb');
  const read = name => readFileSync(path.join(__dirname, '..', name));
  const local = new Set([
    'desktop-css.js', 'desktop-widgets.js', 'desktop-studio.js', 'desktop-widgets.css',
    'builtin-art.js', 'builtin-ui.js', 'builtin-ui.css', 'sticker-import.js',
    'sticker-art.js', 'sticker-library.js', 'sticker-panel.js', 'sticker-panel.css',
  ]);
  class Local extends ResourceLoader {
    fetch(url) {
      const { origin, pathname } = new URL(url);
      const name = pathname.slice(1);
      return origin === 'https://test.invalid' && local.has(name) ? Promise.resolve(read(name)) : null;
    }
  }
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', err => {
    if (!/stylesheet|HTMLCanvasElement|navigation/.test(err.message)) errors.push(err.detail || err);
  });
  return new JSDOM(read('index.html'), {
    url: 'https://test.invalid/', runScripts: 'dangerously', resources: new Local(),
    pretendToBeVisual: true, virtualConsole,
    beforeParse(w) {
      Object.assign(w, {
        indexedDB: new IDBFactory(), structuredClone, TextEncoder, TextDecoder,
        fetch: async () => { throw new Error('offline'); },
      });
      w.HTMLElement.prototype.scrollIntoView = w.HTMLElement.prototype.scrollTo = () => {};
      w.File.prototype.text = function () {
        return new Promise((resolve, reject) => {
          const reader = new w.FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsText(this);
        });
      };
    },
  }).window;
}

test('sticker panel in the full chat page', { skip, timeout: 90000 }, async t => {
  const errors = [], notices = [];
  const w = loadPage(errors);
  t.after(() => w.close());
  const run = code => w.eval(code);
  async function until(ready, description, timeout = 4000) {
    const end = Date.now() + timeout;
    while (!ready()) {
      if (errors.length) throw errors[0];
      if (Date.now() > end) assert.fail(`Timed out: ${description}. ${notices.slice(-2).join(' ')}`);
      await delay(15);
    }
  }
  await until(() => run('typeof _appBootstrapReady !== "undefined" && _appBootstrapReady'), 'bootstrap', 12000);
  w.alert = w.showToast = text => { notices.push(String(text)); };
  w.confirm = () => true;
  const db = run('dataDB'), store = run('store');
  const get = selector => {
    const node = w.document.querySelector(selector);
    assert.ok(node, `Missing ${selector}`);
    return node;
  };
  const click = selector => get(selector).click();
  const buttons = () => get('#_sticker_list').querySelectorAll('._stk_send');
  const library = () => structuredClone(run('stickers'));
  const open = () => {
    click('#_cfunc');
    click('._fp[data-fn="sticker"]');
    // Older builds already open on the custom library.
    w.document.querySelector('#_stk_mine')?.click();
  };
  const scenario = (name, check) => t.test(name, { timeout: 20000 }, async () => {
    notices.length = errors.length = 0;
    const slot = await w.createSlot(name);
    assert.ok(await w.switchSlot(slot));
    run(`
      charList = [{ id:'qa', name:'测试联系人', bindPersonaId:activePersonaId,
        styleBookIds:[], worldBookIds:[], offlineMode:false }];
      activeCharId = 'qa'; saveCharList();
      store.set('autoBgMsgEnabled', false); store.set('autoVoiceEnabled', false);
      store.set('streamDisplay', false); embApi = {}; ttsApi = {}; apiList = [];
      render('msglist');
    `);
    click('._msgenter[data-id="qa"]');
    open();
    await check(slot);
    if (errors.length) throw errors[0];
  });

  function enterImport(){
    if (!w.document.querySelector('#_stk_bulk')) click('#_stk_import');
    assert.ok(!get('#_stk_bulk').closest('[hidden]'));
  }
  function paste(text, group = '') {
    enterImport();
    get('#_stk_grp').value = group;
    get('#_stk_bulk').value = text;
    click('#_stk_add');
  }
  function upload(kind, files, group = '') {
    enterImport();
    get('#_stk_grp').value = group;
    const proto = w.HTMLInputElement.prototype, original = proto.click;
    let picker;
    proto.click = function () {
      if (this.type === 'file') picker = this;
      else original.call(this);
    };
    try { click('#_stk_import_' + kind); } finally { proto.click = original; }
    assert.equal(typeof picker?.onchange, 'function', `${kind} file chooser`);
    Object.defineProperty(picker, 'files', { configurable: true, value: files });
    return picker.onchange({ target: picker, currentTarget: picker });
  }
  const file = (text, name = '收集.json') => new w.File([text], name, {
    type: name.endsWith('.json') ? 'application/json' : 'text/plain',
  });
  const images = () => [1, 2, 3].map(i => {
    // Distinct 1x1 GIFs, no canvas or external image decoder needed.
    const bytes = Buffer.from('R0lGODlhAQABAIAAAAD/AP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    bytes[13] = i * 70;
    return new w.File([bytes], `团子0${i}.gif`, { type: 'image/gif' });
  });

  async function checkStored(expected) {
    const key = store._realKey('stickers');
    const saved = await db.get(key);
    assert.deepEqual(saved ?? [], expected, 'IndexedDB');
    assert.deepEqual(structuredClone(store.get('stickers', [])), expected, 'slot cache');
    assert.deepEqual(library(), expected, 'active library');
  }
  async function imported(count) {
    await until(() => run('stickers.length') === count && buttons().length === count,
      `${count} custom stickers in memory and panel`);
    const items = library();
    await checkStored(items);
    return items;
  }
  const src = button => (button.matches('img') ? button : button.querySelector('img'))?.src;
  function send(button) {
    const index = run('getMsgs().length');
    button.click();
    assert.equal(run('getMsgs().length'), index + 1);
    const msg = run('getMsgs().at(-1)');
    assert.equal(msg.from, 'u');
    return msg.text;
  }
  function redraw(expected) {
    run('render("chat")');
    const index = run('getMsgs().length') - 1;
    const images = get('#_msglist').querySelectorAll(`[data-idx="${index}"] img`);
    assert.ok([...images].some(img => img.src === expected), 'redraw shows the selected image in this message');
  }

  await scenario('blue and pink each send a short reference and stay out of My stickers', async () => {
    const art = new Set();
    for (const pack of ['blue', 'pink']) {
      click(`[data-stk-pack="${pack}"]`);
      const tiles = buttons();
      assert.equal(tiles.length, 16, pack);
      for (const tile of tiles) {
        assert.ok(src(tile), `missing ${pack} art`);
        art.add(src(tile));
      }
      const image = src(tiles[0]);
      const text = send(tiles[0]);
      assert.match(text, /\[sticker:[^\]]+\]/);
      assert.doesNotMatch(text, /data:image/i);
      assert.ok(text.length < 128);
      redraw(image);
      open();
      click('#_stk_mine');
      assert.equal(buttons().length, 0);
      await checkStored([]);
    }
    assert.equal(art.size, 32);
  });

  await scenario('the import form opens from both built-in and personal tabs', async () => {
    click('[data-stk-pack=blue]');
    enterImport();
    click('#_stk_back');
    click('#_stk_mine');
    click('#_stk_import');
    assert.ok(w.document.querySelector('#_stk_bulk'));
    assert.deepEqual(library(), []);
    await checkStored([]);
  });

  await scenario('numbered images respect the target group and stay distinguishable', async () => {
    const files = images();
    await upload('img', files, '我的团子');
    const items = await imported(3);
    assert.deepEqual(items.map(s => s.group), Array(3).fill('我的团子'));
    assert.equal(new Set(items.map(s => s.meaning)).size, 3);
    assert.equal(new Set(items.map(s => s.url)).size, 3);
    await upload('img', files);
    await checkStored(items);
    click('#_stk_back');
    assert.equal(buttons().length, 3);
    const image = src(buttons()[1]);
    assert.ok(items.some(s => s.url === image));
    send(buttons()[1]);
    redraw(image);
  });

  await scenario('batch selection toggles checkboxes without sending', async () => {
    await upload('img', images(), '选择测试');
    await imported(3);
    const before = structuredClone(run('getMsgs()'));
    click('#_stk_selmode');
    for (const [index, count] of [[0, 1], [1, 2], [0, 1]]) {
      buttons()[index].click();
      assert.deepEqual(structuredClone(run('getMsgs()')), before);
      assert.equal(w.document.querySelectorAll('._stk_cb:checked').length, count);
    }
  });

  const cat = { meaning: '开心', url: 'https://test.invalid/cat01.png', group: '小猫' };
  const dog = { meaning: '委屈', url: 'https://test.invalid/dog.png', group: '小狗' };
  const fields = items => items.map(({ meaning, url, group }) => ({ meaning, url, group }));
  const pack = JSON.stringify({ stickers: [cat, dog] });
  for (const kind of ['json', 'txt', 'paste']) {
    await scenario(`${kind} preserves the groups in an exported JSON pack`, async () => {
      if (kind === 'paste') paste(pack);
      else await upload(kind, [file(pack)]);
      const items = await imported(2);
      assert.deepEqual(fields(items), [cat, dog]);
      await upload('json', [file(pack)]);
      await checkStored(items);
      click('#_stk_back');
      assert.equal(buttons().length, 2);
    });
  }

  await scenario('pasted pairs keep their meanings and chosen group', async () => {
    paste(`(开心:${cat.url}) (委屈:${dog.url})`, '同一组');
    assert.deepEqual(fields(await imported(2)), [cat, dog].map(s => ({ ...s, group: '同一组' })));
  });

  await scenario('JSON skips malformed entries without partial in-memory changes', async () => {
    const mixed = [cat, null, { meaning: '坏图', url: {} }, {}, dog, cat];
    await upload('json', [file(JSON.stringify(mixed))]);
    assert.deepEqual(fields(await imported(2)), [cat, dog]);
  });

  await scenario('auto group joins a series without moving an assigned category', async () => {
    const rows = [
      { meaning: '开心', url: cat.url },
      { meaning: '委屈', url: 'https://test.invalid/cat02.png' },
      { meaning: '哈', url: dog.url, category: '狗狗' },
    ];
    await upload('json', [file(JSON.stringify(rows))]);
    await imported(3);
    click('#_stk_autogroup');
    w.document.querySelector('#_stk_applyauto')?.click();
    await until(() => library().every(s => s.group), 'automatic grouping');
    assert.deepEqual((await imported(3)).map(s => s.group), ['cat', 'cat', '狗狗']);
  });

  await scenario('a completed text import survives switching slots', async slot => {
    await upload('txt', [file(`开心 ${cat.url}\n委屈 ${dog.url}`, '正常组.txt')]);
    const saved = await imported(2);
    assert.deepEqual(fields(saved), [cat, dog].map(s => ({ ...s, group: '正常组' })));
    assert.ok(await w.switchSlot(await w.createSlot('空档')));
    await checkStored([]);
    assert.ok(await w.switchSlot(slot));
    await checkStored(saved);
  });

  await scenario('a file still reading at slot change cannot write into the new slot', async () => {
    const next = await w.createSlot('乙');
    const pending = Promise.withResolvers();
    let reading = false;
    const slow = file('', '甲组.txt');
    slow.text = () => { reading = true; return pending.promise; };
    const job = upload('txt', [slow]);
    await until(() => reading, 'file read started');
    click('.modal-mask');
    assert.ok(await w.switchSlot(next));
    run('render("home")');
    pending.resolve(`甲图 ${cat.url}`);
    await job;
    assert.equal(w.getCurrentSlotId(), next);
    await checkStored([]);
  });

  await scenario('a rejected save leaves the panel, library, cache and disk intact', async () => {
    paste(`开心 ${cat.url}`, '保留组');
    const saved = await imported(1);
    // Abort at the IDB boundary, including saves that use a multi-key transaction.
    const key = store._realKey('stickers');
    const proto = require('fake-indexeddb').IDBObjectStore.prototype, put = proto.put;
    let failed = false;
    notices.length = 0;
    proto.put = function (record, ...args) {
      const request = put.call(this, record, ...args);
      if (record.key === key) {
        failed = true;
        this.transaction.abort();
      }
      return request;
    };
    try {
      paste(`委屈 ${dog.url}`, '未保存组');
      await until(() => failed && notices.length, 'rejected sticker write and feedback');
      await checkStored(saved);
      assert.equal(get('#_stk_grp').value,'未保存组');
      click('#_stk_back');
      assert.equal(buttons().length, 1);
    } finally { proto.put = put; }
  });

  await scenario('manage groups, keep empty folders and restore an exported library', async () => {
    const field=(name,value)=>{get('#_stk_'+name).value=value;};
    const idle=()=>until(()=>get('#_mbody').getAttribute('aria-busy')!=='true','group change saved');
    const manage=group=>{
      click('#_stk_groups');
      if(group!==undefined){field('source',group);get('#_stk_source').onchange();}
    };
    const emptyGroups=()=>structuredClone(store.get('stickerEmptyGroups',[]));
    manage(); field('newgroup','收藏'); click('#_stk_create'); await idle();
    assert.deepEqual(emptyGroups(),['收藏']);
    click('#_stk_import'); assert.equal(get('#_stk_grp').value,'收藏');
    paste(`开心 ${cat.url}\n晚安 ${dog.url}`,'收藏'); await imported(2);
    click('#_stk_selmode'); buttons()[0].click(); click('#_stk_meaning');
    field('newname','你好'); click('#_stk_applyname'); await idle();
    assert.equal(library()[0].meaning,'你好');
    click('#_stk_selmode'); buttons()[1].click(); click('#_stk_move');
    field('to','睡前'); click('#_stk_applymove'); await idle();
    assert.deepEqual(library().map(s=>s.group),['收藏','睡前']);
    manage('睡前'); field('newtitle','夜话'); click('#_stk_retitle'); await idle();
    manage('夜话'); field('mergeinto','收藏'); click('#_stk_merge'); click('#_nc_cancel');
    assert.deepEqual(library().map(s=>s.group),['收藏','夜话']);
    click('#_stk_merge'); click('#_nc_ok'); await idle();
    assert.deepEqual(library().map(s=>s.group),['收藏','收藏']);
    click('#_stk_selmode'); click('#_stk_selectall'); click('#_stk_move');
    field('to','日常'); click('#_stk_applymove'); await idle();
    assert.deepEqual(emptyGroups(),['收藏']);
    const saved=library();
    let blob;
    w.URL.createObjectURL=value=>{blob=value;return 'blob:https://test.invalid/backup';};
    w.URL.revokeObjectURL=()=>{};
    const linkClick=w.HTMLAnchorElement.prototype.click;
    try{
      w.HTMLAnchorElement.prototype.click=()=>{};
      manage('日常'); click('#_stk_backup');
    }finally{w.HTMLAnchorElement.prototype.click=linkClick;}
    const backup=await new Promise((res,rej)=>{const reader=new w.FileReader();reader.onload=()=>res(reader.result);reader.onerror=rej;reader.readAsText(blob);});
    click('#_stk_deletegroup'); click('#_nc_cancel'); assert.equal(library().length,2);
    click('#_stk_deletegroup'); click('#_nc_ok'); await idle(); await checkStored([]);
    assert.deepEqual(emptyGroups(),['收藏']);
    manage();click('#_stk_clearall');click('#_nc_ok');await idle();assert.deepEqual(emptyGroups(),[]);
    await upload('json',[file(backup)]);await checkStored(saved);assert.deepEqual(emptyGroups(),['收藏']);
    manage('日常');click('#_stk_removegroup');click('#_nc_ok');await idle();
    assert.deepEqual(library().map(s=>s.group),['','']);assert.equal(run('getMsgs().length'),0);
  });

  await scenario('role reply distinguishes same-meaning images in built-in and custom packs', async () => {
    const pair=JSON.stringify([{...cat,meaning:'抱抱'},{...dog,meaning:'抱抱'}]);
    await upload('json',[file(pair)]);await imported(2);
    const texts=['蓝莓团子·抱抱','蜜桃软兔·抱抱','小猫·抱抱','小狗·抱抱'];
    const expected=w.StickerLibrary.packs.map(p=>p.items.find(s=>s.meaning==='抱抱').url).concat(cat.url,dog.url);
    run(`apiList=[{id:'mock',key:'mock-only',model:'test'}];activeApiId='mock'`);
    let catalog='';w.callLLM=async opt=>{catalog=JSON.stringify(opt.messages);return {ok:true,text:texts.map(k=>'[sticker:'+k+']').join('\n')};};
    click('#_stk_close');run(`saveMsgs('qa',[{from:'u',text:'在吗',replied:false}]);render('chat')`);click('#_creply');
    await until(()=>catalog&&!run('_chatRequestsInFlight.size'),'four sticker replies');
    for(const key of texts)assert.ok(catalog.includes(key),key);
    assert.deepEqual([...w.document.querySelectorAll('#_msglist .ot-sticker-bubble')].map(im=>im.src),Array.from(expected));
  });

  function mockChat() {
    run(`apiList=[{id:'mock',key:'mock-only',model:'test'}]; activeApiId='mock'`);
    const requests = [];
    w.callLLM = async ({ system, messages }) => {
      requests.push(JSON.stringify({ system, messages }));
      return { ok: true, text: '收到' };
    };
    return requests;
  }

  await scenario('the normal private chat prompt offers an unsent custom sticker', async () => {
    paste(`试验兔834 ${cat.url}`, '宠物');
    await imported(1);
    const requests = mockChat();
    await w.getSmartChatReply('在吗', w.C());
    assert.ok(requests.length, 'expected a mocked model call');
    assert.ok(requests[0].includes('试验兔834'), 'custom meaning missing from menu');
    assert.ok(requests[0].includes('[sticker:'), 'sticker instruction missing');
  });

  await scenario('the reply request never contains the sent GIF data URL', async () => {
    await upload('img', [images()[0]], '本地图片');
    const [item] = await imported(1);
    assert.match(item.url, /^data:image\/gif;base64,/);
    send(buttons()[0]);
    redraw(item.url);
    const requests = mockChat();
    click('#_creply');
    await until(() => requests.length && !run('_chatRequestsInFlight.size'), 'mocked reply');
    assert.ok(requests.every(body => !body.includes(item.url)), 'full data URL leaked to the model');
  });
});
