const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    // A fresh context isolates the fixture from existing user storage.
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const payloads = [];
    let response = '收到你的安排\n我们一起准备\n[状态:准备资料|心情:期待|心声:希望顺利]';
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://chat.invalid/')) {
        payloads.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: response } }] }) });
      }
      return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    const doc = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    assert.equal(await doc.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = [{ id: 'mock', provider: 'openai', baseUrl: 'https://chat.invalid/v1', key: 'mock-only', model: 'mock' }];
      activeApiId = 'mock'; embApi = {};
      store.set('streamDisplay', false); store.set('autoVoiceEnabled', false); store.set('autoBgMsgEnabled', false);
      Object.assign(C(), { avatar: '', offlineMode: false, personality: '普通朋友', firstMsg: '', quote: '', mood: '平静' });
      saveMsgs(C().id, []); render('chat');
    });
    async function clickReply(label) {
      const count = payloads.length;
      await page.getByText(label, { exact: true }).click();
      await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
      assert.equal(payloads.length, count + 1);
      return payloads.at(-1).messages;
    }
    async function send(text) {
      await page.locator('#_ci').fill(text);
      await page.locator('#_cadd').click();
      return clickReply('回复');
    }
    async function remove(text, subsequent = false) {
      await page.locator('._msgrow').filter({ hasText: text }).click({ button: 'right' });
      await page.locator(subsequent ? '#_lp_delafter' : '#_lp_del').click();
      if (subsequent) await page.locator('#_nc_ok').click();
      await page.getByText('推进', { exact: true }).waitFor();
    }
    const userText = '我明天要面试，想请你帮我准备';
    await send(userText);
    assert.equal(await page.evaluate(() => getMsgs().filter(m => m.from === 'c' && !m.isSystem).length), 2);
    await remove('我们一起准备');
    assert.equal(await page.evaluate(() => getMsgs().find(m => m.from === 'u').replied), true);
    const retained = await page.evaluate(() => getMsgs().filter(m => !m.isSystem).map(m => ({ role: m.from === 'u' ? 'user' : 'assistant', content: m.text })));
    response = '我们先练习自我介绍';
    const advance = await clickReply('推进');
    assert.deepEqual(advance.filter(m => m.role !== 'system').slice(0, retained.length), retained, 'advance preserves history order');
    assert.equal(advance.filter(m => m.role !== 'system').at(-1).role, 'user', 'advance ends with a user continuation');
    assert.doesNotMatch(JSON.stringify(advance), /我有一段时间没找你了|我没有说话/);
    assert.equal(advance.filter(m => m.role === 'user' && m.content === userText).length, 1);
    console.log('PASS: partial multi-bubble deletion retains user history and neutral system continuation');

    await remove('收到你的安排', true);
    assert.equal(await page.evaluate(() => C().mood), '平静', 'deleting the response rolls state back');
    const allDeleted = await clickReply('推进');
    assert.deepEqual(allDeleted.filter(m => m.role !== 'system').slice(0, 1), [{ role: 'user', content: userText }]);
    assert.equal(allDeleted.filter(m => m.role !== 'system').at(-1).role, 'user');
    assert.doesNotMatch(JSON.stringify(allDeleted), /收到你的安排|我们一起准备|我有一段时间没找你了|我没有说话/);
    console.log('PASS: delete-from menu removes all bubbles, rolls state back and preserves the user turn');

    await remove('我们先练习自我介绍');
    await page.evaluate(() => { C().offlineMode = true; render('chat'); });
    response = '他翻开面试资料。';
    const offline = await clickReply('推进');
    assert.deepEqual(offline.filter(m => m.role !== 'system').slice(0, 1), [{ role: 'user', content: '【微信消息】' + userText }]);
    assert.equal(offline.filter(m => m.role !== 'system').at(-1).role, 'user');
    assert.doesNotMatch(JSON.stringify(offline), /我有一段时间没找你了|我没有说话/);
    const next = await send('先练习英文介绍');
    assert.equal(next.filter(m => m.role === 'user').length, 2, 'a real new message adds exactly one user turn');
    assert.match(next.at(-1).content, /^先练习英文介绍/);
    console.log('PASS: single deletion, offline advance and subsequent real user message; external traffic blocked');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
