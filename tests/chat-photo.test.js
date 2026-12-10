const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function chatPhotoRequest('), html.indexOf('// ===== 免费翻译'));
function setup() {
  const timers = [], image = {}, modal = { innerHTML: '', querySelector: () => ({}) };
  let opened = false;
  const ctx = vm.createContext({
    charList: [{ id: 'c', gender: '女', refStrength: 0.55 }],
    imgApi: { provider: 'openai' }, charRef: () => 'identity.png', personaRef: () => 'persona.png',
    uid: () => 'test', escHtml: s => String(s).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;'),
    setTimeout: fn => timers.push(fn), document: { getElementById: () => image },
    loadImage: async () => 'data:image/png;base64,mock',
    showModal: (title, fn) => { opened = true; fn(modal, () => {}); }, downloadImage: () => {},
  });
  vm.runInContext(source, ctx);
  return { ctx, timers, image, modal, opened: () => opened };
}
test('scene photos have zero references and no injected face/gender tags', () => {
  const { ctx } = setup();
  for (const desc of ['刚退了游戏的电脑桌面，显示器散发着微光，旁边放着喝了一半的饮料和摘下来的耳机', '风景', '食物', '耳机', '没有人物的桌面', '普通旧描述']) {
    const photo = ctx.chatPhotoRequest(desc, 'c');
    assert.equal(photo.opts.refs.length, 0);
    assert.doesNotMatch(photo.prompt, /1girl|1boy|1person|detailed face|looking at viewer|skin texture/);
  }
});
test('selfies including desk selfies and empty descriptions use identity references', () => {
  const { ctx } = setup();
  for (const desc of ['自拍', '我坐在桌前自拍', '', '[图片]']) {
    const photo = ctx.chatPhotoRequest(desc, 'c');
    assert.deepEqual(Array.from(photo.opts.refs), ['identity.png']);
    assert.match(photo.prompt, /1girl/);
    assert.match(photo.prompt, /only for character identity/);
    assert.match(photo.prompt, /Do not copy the reference background/);
    assert.match(photo.prompt, /screen, frame or inset/);
  }
});
test('structured subject controls references and old random scene prompts discard portrait tags', () => {
  const { ctx } = setup();
  assert.equal(ctx.chatPhotoRequest('桌前自拍', 'c', { subject: 'scene' }).opts.refs.length, 0);
  assert.equal(ctx.chatPhotoRequest('坐在桌前', 'c', { subject: 'character' }).opts.refs.length, 1);
  assert.equal(ctx.chatPhotoRequest('双人合照', 'c', { hasCharacter: true, includePersona: true }).opts.refs.length, 2);
  assert.doesNotMatch(ctx.chatPhotoRequest('桌面', 'c', { prompt: '1boy, detailed face' }).prompt, /1boy|detailed face/);
});
test('actual photos retain alt metadata, omit visible caption and open full image', async () => {
  const { ctx, timers, image, modal, opened } = setup();
  const message = { text: '[图片] 桌面描述', image: 'img_saved' };
  const markup = ctx.chatPhotoHtml(message);
  assert.match(markup, /alt="桌面描述"/);
  assert.equal(markup.replace(/<[^>]*>/g, ''), '');
  assert.equal(message.text, '[图片] 桌面描述');
  await timers[0]();
  assert.equal(image.src, 'data:image/png;base64,mock');
  image.onclick();
  assert.equal(opened(), true);
  assert.match(modal.innerHTML, /max-height:70vh/);
});
test('pending and failed photos show honest placeholders without prompts', () => {
  const { ctx } = setup();
  assert.match(ctx.chatPhotoHtml({ text: '[图片] 私密生图思路' }), /图片尚未生成/);
  assert.match(ctx.chatPhotoHtml({ imageError: true }), /图片生成失败/);
  assert.doesNotMatch(ctx.chatPhotoHtml({ text: '[图片] 私密生图思路' }), /私密生图思路/);
});
test('all four photo render paths share renderer and group completion captures original target', () => {
  assert.match(html, /bubbleContent=chatPhotoHtml\(m,radius\)/);
  assert.match(html, /bubbleContent=chatPhotoHtml\(photoMessage\|\|\{text\},radius\)/);
  assert.match(html, /uContent=chatPhotoHtml\(m,uRadius\)/);
  assert.match(html, /contentHtml=chatPhotoHtml\(m\)/);
  const group = html.slice(html.indexOf('// Generate from this message'), html.indexOf("}else if(msgText.startsWith('[语音]'))"));
  assert.doesNotMatch(group, /const gid=store|getSmartImagePrompt|activeCharId=/);
  assert.match(group, /latestArr\[i\]\.text===_m\.text/);
  assert.match(group, /latestArr\[i\]\.time===_m\.time/);
  assert.match(html, /parsedGroupText = escHtml\(msgText\)/);
});
test('all inline scripts remain syntactically valid', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
});

test('private auto-fill passes scene-aware request to mocked genImage', async () => {
  const { ctx } = setup();
  const start = html.indexOf('const photo=chatPhotoRequest(desc,targetCharId)');
  const end = html.indexOf('if(!url){', start);
  const block = html.slice(start, end);
  for (const desc of ['电脑桌面', '我坐在桌前自拍', '自拍']) {
    let captured;
    Object.assign(ctx, { desc, targetCharId: 'c', store: { get: () => true },
      genImage: async (prompt, opts) => { captured = { prompt, opts }; return 'mock:photo'; } });
    await vm.runInContext(`(async()=>{for(const pm of [{}]){${block}}})()`, ctx);
    assert.equal(captured.opts.refs.length, desc === '电脑桌面' ? 0 : 1);
  }
});

async function proactivePhoto(decision, options = {}) {
  const { ctx } = setup();
  let messages = options.messages || [{ from: 'c', text: '刚打完一局' }];
  const calls = [], saved = new Map();
  Object.assign(ctx, {
    c: { name: '角色', personality: '随性', gender: '女' }, targetCharId: 'c',
    texts: options.texts || ['你桌上有什么？'], processedLines: messages,
    maxHistoryCount: options.maxHistoryCount,
    Math: Object.assign(Object.create(Math), { random: () => 0 }),
    store: { get: (k, d) => k === 'autoImageEnabled' ? true : saved.get(k) || d, set: (k, v) => saved.set(k, v) },
    getMsgs: () => structuredClone(messages), saveMsgs: (id, arr) => { messages = structuredClone(arr); },
    askAIJson: async (...args) => { calls.push(['decision', ...args]); return decision; },
    genImage: async (...args) => { calls.push(['image', ...args]); if (options.fail) throw Error('mock'); return options.empty ? '' : 'mock:photo'; },
    now: () => new Date(), ftime: () => '12:00', window: {}, activeCharId: 'other', console: { log() {} },
  });
  ctx.imgApi.key = 'mock-only';
  const block = html.slice(html.indexOf('// ===== 线上模式AI主动发图'), html.indexOf('// AI有概率主动发起通话'));
  vm.runInContext(block, ctx);
  await new Promise(resolve => setImmediate(resolve));
  return { messages, calls, saved };
}
const photoDecision = { send: true, caption: '这桌子乱得我都看不下去了', desc: '电脑桌面和耳机', subject: 'scene', prompt: 'computer desk and headphones' };
test('proactive photo considers recent online chat context before deciding and saves text then image', async () => {
  const history = [
    { from: 'u', text: '你今天是不是又熬夜了', replied: true },
    { from: 'c', text: '刚才在修电脑，屏幕又卡住了' },
    { from: 'u', text: '你桌上有什么？', replied: true },
    { from: 'c', text: '刚打完一局' },
  ];
  const h = await proactivePhoto(photoDecision, { messages: history, maxHistoryCount: 20 });
  assert.deepEqual(h.calls.map(c => c[0]), ['decision', 'image']);
  assert.match(h.calls[0][2], /"caption"/);
  assert.match(h.calls[0][2], /你桌上有什么/);
  assert.match(h.calls[0][2], /你今天是不是又熬夜了[\s\S]*刚才在修电脑/);
  assert.match(h.calls[0][2], /完整聊天上下文/);
  assert.match(h.calls[1][1], /computer desk and headphones/);
  assert.equal(h.calls[1][1].includes(photoDecision.caption), false);
  assert.deepEqual(h.messages.slice(-3).map(m => m.text), ['刚打完一局', photoDecision.caption, '[图片] ' + photoDecision.desc]);
  assert.equal(h.messages.at(-2).image, undefined);
  assert.equal(h.messages.at(-1).image, 'mock:photo');
  assert.equal(h.messages.at(-2).time, h.messages.at(-1).time);
  assert.equal(h.saved.get('generatedImages')[0].scene, photoDecision.desc);
});
test('invalid, missing, descriptive and duplicate captions skip paid generation', async () => {
  for (const caption of [undefined, null, 1, {}, '', '  ', '...', '[图片] 耳机', '【照片】', '（拿起手机）', '一句\n两句', photoDecision.desc, photoDecision.prompt, '刚打完一局']) {
    const h = await proactivePhoto({ ...photoDecision, caption });
    assert.deepEqual(h.calls.map(c => c[0]), ['decision']);
    assert.equal(h.messages.length, 1);
  }
});
test('failed or empty generation sends neither orphan dialogue nor empty image', async () => {
  for (const options of [{ fail: true }, { empty: true }]) {
    const h = await proactivePhoto(photoDecision, options);
    assert.equal(h.messages.length, 1);
    assert.equal(h.saved.size, 0);
  }
});
test('explicit photo requests and existing photo replies skip random extra photos', async () => {
  for (const options of [{ texts: ['只发照片，不要文字'] }, { messages: [{ from: 'c', text: '[图片] 桌面' }] }]) {
    const h = await proactivePhoto(photoDecision, options);
    assert.equal(h.calls.length, 0);
  }
  assert.match(html, /同一轮另起一行说一句.*已有自然对白就无需重复补话/);
  assert.match(html, /用户明确要求只发照片、不要文字时，允许仅输出图片行/);
});

test('browser private and group photos show no prompt below image and keep ordinary text', {
  skip: !process.env.CHAT_PHOTO_BROWSER, timeout: 60000,
}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.request().url() === 'http://photo.test/'
      ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto('http://photo.test/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof _appBootstrapReady !== 'undefined' && _appBootstrapReady);
    await page.evaluate(() => {
      imgApi.key = '';
      charList = [{ id: 'photo-char', name: 'Photo', styleBookIds: [], worldBookIds: [] }];
      activeCharId = 'photo-char';
      const image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="blue"/></svg>');
      window.photoFixture = { from: 'c', text: '[图片] 刚退了游戏的电脑桌面，显示器散发着微光', image, time: '12:00' };
      saveMsgs(activeCharId, [window.photoFixture, { from: 'c', text: '普通聊天仍然可见', time: '12:01' }]);
      render('chat');
    });
    for (const mode of ['private', 'group']) {
      if (mode === 'group') await page.evaluate(() => {
        groups = [{ id: 'photo-group', name: 'Photos', charIds: ['photo-char'] }];
        store.set('activeGroupId', 'photo-group');
        saveGroupMsgs('photo-group', [{ ...window.photoFixture, from: 'photo-char' }, { from: 'photo-char', text: '普通聊天仍然可见', time: '12:01' }]);
        render('groupchat');
      });
      const photo = page.locator('._chat-photo').first();
      assert.ok(await photo.count(), mode + ': ' + await page.locator('body').innerText());
      await photo.waitFor();
      assert.equal(await photo.innerText(), '');
      assert.equal(await page.locator('body').innerText().then(t => t.includes('刚退了游戏的电脑桌面')), false);
      assert.equal(await page.locator('body').innerText().then(t => t.includes('普通聊天仍然可见')), true);
      await photo.locator('img').click();
      await page.locator('[data-close]').click();
    }
  } finally { await browser.close(); }
});
