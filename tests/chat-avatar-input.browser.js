const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const requests = [];
    await page.route('**/*', route => {
      if (route.request().url().startsWith('https://chat.invalid/')) {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ json: { choices: [{ message: { content: '收到\n<memory_facts>[]</memory_facts>' } }] } });
      }
      return route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    const response = await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.waitForFunction(() => typeof _appBootstrapReady !== 'undefined' && _appBootstrapReady);
    const fixtures = await page.evaluate(() => {
      const image = color => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 16, 16);
        return canvas.toDataURL('image/png');
      };
      window.avatarFixtures = { user: image('red'), character: image('blue'), photo: image('green') };
      apiList = [{ id: 'mock', provider: 'openai', baseUrl: 'https://chat.invalid/v1', key: 'mock-only', model: 'mock' }];
      activeApiId = 'mock'; embApi = {}; imgApi = {};
      store.set('streamDisplay', false); store.set('autoVoiceEnabled', false); store.set('autoBgMsgEnabled', false);
      Object.assign(P(), { avatar: image('yellow'), name: 'ActivePersona' });
      personaList.push({ id: 'bound-avatar', name: 'BoundPersona', avatar: avatarFixtures.user });
      Object.assign(C(), { avatar: avatarFixtures.character, bindPersonaId: 'bound-avatar', offlineMode: false, firstMsg: '', quote: '' });
      saveMsgs(C().id, []); render('chat');
      return avatarFixtures;
    });
    const images = request => request.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url').map(p => p.image_url.url) : []);
    async function reply() {
      const before = requests.length;
      await page.getByText('回复', { exact: true }).click();
      await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
      assert.equal(requests.length, before + 1);
      return requests.at(-1);
    }
    async function send(text) {
      await page.locator('#_ci').fill(text); await page.locator('#_cadd').click();
      return reply();
    }
    async function upload(caption = '') {
      await page.locator('#_cfunc').click();
      await page.locator('[data-fn="sendimage"]').click();
      await page.locator('#_imgfile').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(fixtures.photo.split(',')[1], 'base64') });
      await page.locator('#_imgmsg').fill(caption);
      await page.locator('#_imgsend').click();
      await page.getByText('回复', { exact: true }).waitFor();
      return reply();
    }
    for (const text of ['你好，今天吃什么', '看看我的照片', '这是我的自拍', '[图片]']) {
      const request = await send(text);
      assert.equal(images(request).length, 0);
      assert.equal(typeof request.messages.at(-1).content, 'string');
      assert.ok(!request.messages.at(-1).content.includes('用户在聊天中发来了一张图片'));
    }
    for (const text of ['看看我的头像', '你的头像是什么', 'compare our profile pictures']) {
      const request = await send(text);
      assert.equal(images(request).length, 2);
      assert.equal(images(request)[0], fixtures.character);
      assert.match(request.messages.at(-1).content[2].text, /BoundPersona.*非本轮附件/);
      assert.ok(request.messages[0].content.includes('不代表用户本轮发送图片'));
      assert.ok(!JSON.stringify(request.messages.at(-1)).includes('用户在聊天中发来了一张图片'));
    }
    assert.equal(images(await send('继续聊午饭')).length, 0, 'avatar history does not trigger repeated injection');
    const photo = await upload();
    assert.equal(images(photo).length, 1);
    assert.match(photo.messages.at(-1).content[0].text, /本轮聊天附件/);
    const both = await upload('和我们俩的头像对比一下');
    assert.equal(images(both).length, 3);
    assert.equal(images(both)[0], fixtures.character);
    assert.equal(images(both)[2], images(photo)[0], 'the actual uploaded image survives alongside avatars');
    assert.notEqual(images(both)[1], images(both)[2]);
    assert.match(both.messages.at(-1).content[4].text, /本轮聊天附件/);
    // Supplemental edge checks execute the full request builder and transport.
    await page.evaluate(() => getSmartChatReply([], C(), null, { history: [], userMessages: [] }));
    assert.equal(images(requests.at(-1)).length, 0);
    assert.ok(!JSON.stringify(requests.at(-1).messages.at(-1)).includes('用户发送了一张图片'));
    const before = requests.length;
    const failed = await page.evaluate(() => getSmartChatReply(['看看照片'], C(), null, { history: [], userMessages: [{ from: 'u', image: 'img_missing' }] }));
    assert.match(failed.err, /图片读取失败/);
    assert.equal(requests.length, before, 'missing attachment never falls back to avatar');
    await page.evaluate(() => callAI('看看我的照片', C()));
    assert.equal(images(requests.at(-1)).length, 0, 'legacy caller does not inject avatars for photos');
    await page.evaluate(() => callAI('看看我的头像', C()));
    assert.equal(images(requests.at(-1)).length, 1);
    console.log('PASS: real text/send/reply and file upload, ordinary text, photo words without files, both avatars, bound persona, actual attachment, combined images, empty input, failed attachment, legacy caller; final HTTP bodies checked and external traffic blocked');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
