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
    charList: [{ id: 'c', name: '夏以昼', gender: '女', refStrength: 0.55 }],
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
  for (const desc of ['刚退了游戏的电脑桌面，显示器散发着微光，旁边放着喝了一半的饮料和摘下来的耳机', '风景', '食物', '耳机', '没有人物的桌面', '普通旧描述', '没有人物的全身镜', '无人场景中的半身雕塑', '纯场景，不要自拍', 'no people, full body mirror', 'without people, portrait on a wall']) {
    const photo = ctx.chatPhotoRequest(desc, 'c');
    assert.equal(photo.opts.refs.length, 0);
    assert.doesNotMatch(photo.prompt, /1girl|1boy|1person|detailed face|looking at viewer|skin texture/);
  }
});
test('person descriptions and empty descriptions use identity references', () => {
  const { ctx } = setup();
  for (const desc of ['自拍', '我坐在桌前自拍', '半身照', '全身照', '我坐在桌前', '我站在窗边', '我穿着毛衣', '我靠在沙发上', '我躺在床上', '我的照片', '男人在看书', '女人在喝茶', '男生', '女生', '脸庞', '眼眸', '面容', 'selfie', 'self-portrait', 'portrait', 'full body', '夏以昼站在窗边', '夜色里的背影', '', '[图片]']) {
    const photo = ctx.chatPhotoRequest(desc, 'c');
    assert.deepEqual(Array.from(photo.opts.refs), ['identity.png']);
    assert.match(photo.prompt, /1girl/);
    assert.match(photo.prompt, /Use the reference image ONLY as an identity reference/);
    assert.match(photo.prompt, /Do NOT copy the reference hairstyle, hair color, clothing, accessories, pose, expression, camera angle, background or composition/);
    assert.match(photo.prompt, /scene description above and the current story are authoritative for the character's present appearance/);
    assert.match(photo.prompt, /shaved head, buzz cut, bald/);
    assert.match(photo.prompt, /Do not copy the reference background/);
    assert.match(photo.prompt, /screen, frame or inset/);
  }
});
test('character photos preserve the reference medium without forcing photorealism', () => {
  const { ctx } = setup();
  const photo = ctx.chatPhotoRequest('宿舍里的自拍', 'c', { subject: 'character', prompt: 'black suit, short black hair' });
  assert.match(photo.prompt, /preserve the visual style and rendering medium of the reference image/);
  assert.match(photo.prompt, /match the character's facial features, eye color, apparent age and body type/);
  assert.match(photo.prompt, /preserve its visual medium and level of realism/);
  assert.doesNotMatch(photo.prompt, /authoritative for character identity/);
  assert.match(photo.prompt, /do not turn an illustrated or CG character into a photorealistic human/);
  assert.doesNotMatch(photo.prompt, /realistic photography/);
  assert.doesNotMatch(photo.prompt, /single natural candid photo/);
  assert.match(photo.prompt, /single cohesive image/);
});
test('story hair and outfit changes override the reference image instead of copying it', () => {
  const { ctx } = setup();
  const photo = ctx.chatPhotoRequest('寸头，穿着新买的连帽卫衣坐在操场看台', 'c', { subject: 'character', prompt: 'buzz cut, wearing a new hoodie, sitting on the bleachers' });
  assert.match(photo.prompt, /buzz cut, wearing a new hoodie, sitting on the bleachers/);
  assert.match(photo.prompt, /depict those changes clearly even when they differ from the reference/);
  assert.match(photo.prompt, /choose what suits the current scene instead of copying the reference/);
  assert.match(photo.prompt, /Create a new pose, expression, camera angle and composition from the scene text/);
});

test('characters without a reference get no reference instructions or refs', () => {
  const { ctx } = setup();
  ctx.charRef = () => '';
  const photo = ctx.chatPhotoRequest('自拍', 'c', { subject: 'character' });
  assert.equal(photo.opts.refs.length, 0);
  assert.doesNotMatch(photo.prompt, /reference image/);
  assert.match(photo.prompt, /realistic photography/);
  assert.match(photo.prompt, /single natural candid photo/);
});
test('structured subject controls references and old random scene prompts discard portrait tags', () => {
  const { ctx } = setup();
  assert.equal(ctx.chatPhotoRequest('桌前自拍', 'c', { subject: 'scene' }).opts.refs.length, 0);
  assert.equal(ctx.chatPhotoRequest('坐在桌前', 'c', { subject: 'character' }).opts.refs.length, 1);
  assert.equal(ctx.chatPhotoRequest('双人合照', 'c', { hasCharacter: true, includePersona: true }).opts.refs.length, 2);
  assert.doesNotMatch(ctx.chatPhotoRequest('桌面', 'c', { prompt: '1boy, detailed face' }).prompt, /1boy|detailed face/);
});
test('smart prompts keep the bound reference authoritative instead of forcing photorealism', async () => {
  const smartSource = html.slice(html.indexOf('async function genSmartImagePrompt('), html.indexOf('// 一键智能生图'));
  const setupPrompt = ({ hasRef = true, reply } = {}) => {
    const calls = [];
    const char = { id: 'c', name: '夏以昼', gender: '男', refImg: hasRef ? 'identity.png' : '', refStrength: 0.55 };
    const ctx = vm.createContext({
      imgApi: { provider: 'openai' }, activeCharId: 'c', charList: [char], worldBooks: [],
      C: () => char, P: () => ({ name: '我' }), charRef: () => hasRef ? 'identity.png' : '',
      getApi: () => ({ key: 'mock-only' }), getMsgs: () => [{ from: 'c', text: '晚上好' }],
      getMemoryPromptText: () => '', askAIJson: async (...args) => { calls.push(args); return reply ? structuredClone(reply) : null; },
    });
    vm.runInContext(smartSource, ctx);
    return { ctx, calls };
  };

  const withRefReply = { prompt: 'realistic photography, natural skin texture, realistic lighting, anime, moody dorm room', negative: 'low quality', subject: 'character', hasCharacter: true };
  const withRef = setupPrompt({ reply: withRefReply });
  const result = await withRef.ctx.genSmartImagePrompt('c');
  const instruction = withRef.calls[0][1];
  assert.match(instruction, /【参考图角色模式】/);
  assert.match(instruction, /参考图：已绑定角色参考图/);
  assert.match(instruction, /参考图只用于锁定五官长相、瞳色、年龄感、体型和画面媒介/);
  assert.match(instruction, /发型、发色、服装、配饰、姿态、表情和构图必须以最近剧情为准/);
  assert.match(instruction, /剃头、寸头、光头、剪短、染发、换装/);
  assert.doesNotMatch(instruction, /角色的长相、发型、发色、瞳色、年龄感、体型、服装、配饰和画面媒介由参考图决定/);
  assert.doesNotMatch(instruction, /【真人写实模式】/);
  assert.doesNotMatch(instruction, /使用真实摄影风格/);
  assert.doesNotMatch(result.prompt, /realistic photography|natural skin texture|realistic lighting|anime/i);
  assert.match(result.prompt, /moody dorm room/);

  const withoutRefReply = { prompt: 'realistic photography, natural skin texture, dorm room', negative: '', subject: 'character', hasCharacter: true };
  const withoutRef = setupPrompt({ hasRef: false, reply: withoutRefReply });
  const plainResult = await withoutRef.ctx.genSmartImagePrompt('c');
  assert.match(withoutRef.calls[0][1], /【真人写实模式】/);
  assert.match(withoutRef.calls[0][1], /使用真实摄影风格/);
  assert.equal(plainResult.prompt, withoutRefReply.prompt);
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
test('private and group photos share the renderer, including completed feature-panel replies', () => {
  assert.match(html, /bubbleContent=chatPhotoHtml\(m,radius,\{charId:c.id\}\)/);
  const feature=html.slice(html.indexOf('const funcReply=async(userText,aiPrompt)=>{'),html.indexOf('    switch(fn){',html.indexOf('const funcReply=async(userText,aiPrompt)=>{')));
  assert.match(feature, /saveMsgs\(targetCharId,newArr\)\s+request\.finish\(true\)\s+if\(activeCharId===targetCharId\)\{updateDraft\(\);render\('chat'\)\}/);
  assert.match(html, /uContent=chatPhotoHtml\(m,uRadius\)/);
  assert.match(html, /contentHtml=chatPhotoHtml\(m,'12px',\{groupId:gid,charId:m.from\}\)/);
  const group = html.slice(html.indexOf('// Generate from this message'), html.indexOf("}else if(msgText.startsWith('[语音]'))"));
  assert.doesNotMatch(group, /const gid=store|getSmartImagePrompt|activeCharId=/);
  assert.match(group, /latestArr\[i\]\.text===_m\.text/);
  assert.match(group, /latestArr\[i\]\.time===_m\.time/);
  assert.match(html, /parsedGroupText = escHtml\(msgText\)/);
});
test('all inline scripts remain syntactically valid', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
});

test('private auto-fill delegates only current-turn photos sequentially and respects the switch', async () => {
  const start = html.indexOf('// ===== 补图：AI回复了[图片]文字但没有实际图 =====');
  const end = html.indexOf('// ===== 线上模式AI主动发图 =====', start);
  const block = html.slice(start, end);
  for (const options of [{}, { enabled: false }, { offline: true }, { historyOnly: true }, { disableAfterFirst: true }]) {
    const { ctx } = setup();
    const history = [{ from: 'c', text: '[图片] 旧历史', time: '11:00' }];
    const pending = [
      { from: 'c', text: '[图片] 电脑桌面', time: '12:00' },
      { from: 'c', text: '[图片] 自拍', time: '12:01' },
    ];
    const replies = options.historyOnly ? [] : [
      pending[0],
      { from: 'u', text: '[图片] 用户图片' },
      { from: 'c', text: '[图片] 已完成', image: 'img_saved' },
      { from: 'c', text: '[图片] 已失败', imageError: 'mock failure' },
      { from: 'c', text: '普通回复' },
      { from: 'c' },
      pending[1],
    ];
    const calls = [], completed = [];
    let enabled = options.enabled !== false;
    Object.assign(ctx, {
      c: { offlineMode: !!options.offline }, targetCharId: 'c',
      newArr: [...history, ...replies], firstReplyIndex: history.length,
      imgApi: { key: '' },
      store: { get: (key, fallback) => key === 'autoImageEnabled' ? enabled : fallback },
      getMsgs: () => { throw new Error('Auto-fill must not scan stored history'); },
      genImage: () => { throw new Error('Auto-fill must delegate generation'); },
      regenerateChatPhoto: async (message, context) => {
        assert.equal(calls.length, completed.length, 'Wait for each photo before starting the next');
        assert.equal(context.charId, 'c');
        assert.deepEqual(Object.keys(context), ['charId']);
        calls.push(message);
        await new Promise(resolve => setImmediate(resolve));
        completed.push(message);
        if (options.disableAfterFirst) enabled = false;
      },
    });
    await vm.runInContext(`(async()=>{${block}})()`, ctx);
    const expected = options.enabled === false || options.offline || options.historyOnly
      ? [] : options.disableAfterFirst ? pending.slice(0, 1) : pending;
    assert.deepEqual(calls, expected);
    assert.deepEqual(completed, expected);
    assert.deepEqual(history, [{ from: 'c', text: '[图片] 旧历史', time: '11:00' }]);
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

test('browser private and group photos regenerate through clicks and preserve messages on failure', {
  skip: !process.env.CHAT_PHOTO_BROWSER, timeout: 60000,
}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const displayFailures = [];
    const page = await browser.newPage();
    await page.route('**/*', route => route.request().url() === 'http://photo.test/'
      ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto('http://photo.test/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof _appBootstrapReady !== 'undefined' && _appBootstrapReady);
    await page.evaluate(() => {
      imgApi.key = 'mock-only';
      charList = [{ id: 'photo-char', name: 'Photo', refImg: 'identity.png', styleBookIds: [], worldBookIds: [] }];
      activeCharId = 'photo-char';
      const image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="blue"/></svg>');
      window.photoFixture = { from: 'c', text: '[图片] 刚退了游戏的电脑桌面，显示器散发着微光', image, time: '12:00' };
      window.photoCalls = [];
      window.generatedPhoto = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>');
      genImage = (prompt, opts) => {
        window.photoCalls.push({ prompt, opts });
        return new Promise((resolve, reject) => {
          window.completePhoto = outcome => outcome === 'throw' ? reject(new Error('mock generation failure'))
            : resolve(outcome === 'empty' ? '' : window.generatedPhoto);
        });
      };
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
      assert.equal(await page.locator('[data-regenerate]').count(), 1);
      await page.locator('[data-close]').click();

      for (const desc of ['电脑桌面和耳机', '我坐在桌前的半身照']) {
        for (const placeholder of [false, true]) {
          await page.evaluate(({ mode, desc, placeholder }) => {
            const message = { ...window.photoFixture, from: mode === 'group' ? 'photo-char' : 'c', text: '[图片] ' + desc };
            if (placeholder) { delete message.image; message.imageError = true; }
            const messages = [message, { from: message.from, text: '普通聊天仍然可见', time: '12:01' }];
            if (mode === 'group') saveGroupMsgs('photo-group', messages);
            else saveMsgs('photo-char', messages);
            render(mode === 'group' ? 'groupchat' : 'chat');
          }, { mode, desc, placeholder });
          const readMessages = () => page.evaluate(mode => mode === 'group'
            ? getGroupMsgs('photo-group') : getMsgs('photo-char'), mode);
           let original = await readMessages();
          const otherMode = await page.evaluate(mode => mode === 'group'
            ? getMsgs('photo-char') : getGroupMsgs('photo-group'), mode);
          for (const outcome of ['empty', 'throw', 'success']) {
            const label = `${mode}/${desc}/${placeholder ? 'placeholder' : 'image'}/${outcome}`;
            const callsBefore = await page.evaluate(() => window.photoCalls.length);
            await page.waitForFunction(() => {
              const el = document.querySelector('._chat-photo img, ._chat-photo button');
              return el && typeof el.onclick === 'function';
            });
            if (placeholder) {
              assert.match(await photo.innerText(), /图片生成失败/);
              await photo.getByRole('button', { name: '重新生成' }).click();
              assert.equal(await photo.getAttribute('aria-busy'), 'true', label);
            } else {
              await photo.locator('img').click();
              await page.locator('[data-regenerate]').click();
            }
            await page.waitForFunction(count => window.photoCalls.length === count + 1, callsBefore);
            assert.deepEqual(await readMessages(), original, label + ': pending retains original');
            const request = await page.evaluate(() => window.photoCalls.at(-1));
            assert.deepEqual(request.opts.refs, desc === '电脑桌面和耳机' ? [] : ['identity.png'], label);
            assert.ok(request.prompt.includes(desc), label);
            await page.evaluate(outcome => window.completePhoto(outcome), outcome);
            await page.waitForFunction(() => chatPhotoRetries.size === 0);
            const saved = await readMessages();
            if (outcome === 'success') {
              assert.match(saved[0].image, /^img_/, label);
              assert.notEqual(saved[0].image, original[0].image, label);
              const expected = structuredClone(original);
              expected[0].image = saved[0].image;
              delete expected[0].imageError;
              assert.deepEqual(saved, expected, label + ': only photo fields change');
              assert.equal(await page.evaluate(async image => {
                const response = await fetch(await loadImage(image));
                return response.text();
              }, saved[0].image), await page.evaluate(() => atob(window.generatedPhoto.split(',')[1])),
              label + ': saved image content');
              await page.waitForFunction(image => {
                const el = document.querySelector('._chat-photo img');
                return el && el.dataset.chimg === image && el.complete && el.naturalWidth > 0;
              }, saved[0].image, { timeout: 5000 }).catch(async error => {
                displayFailures.push(label + ': ' + error.message + '\n' + await photo.innerHTML());
              });
            } else {
              const expected = structuredClone(original);
              if (placeholder) expected[0].imageError = outcome === 'empty' ? '生图接口没有返回可识别的图片' : 'mock generation failure';
              assert.deepEqual(saved, expected, label + ': failure retains history with error details');
              original = saved;
              if (placeholder) assert.equal(await photo.locator('button').isEnabled(), true, label);
              else assert.equal(await photo.locator('img').getAttribute('data-chimg'), original[0].image, label);
            }
            assert.deepEqual(await page.evaluate(mode => mode === 'group'
              ? getMsgs('photo-char') : getGroupMsgs('photo-group'), mode), otherMode, label + ': other chat untouched');
          }
        }
      }
    }
    assert.deepEqual(displayFailures, [], 'regenerated photos must update the visible chat');
  } finally { await browser.close(); }
});
