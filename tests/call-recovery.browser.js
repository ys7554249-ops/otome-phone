const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const calls = [];
    let mode = 'fail';
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === 'https://call.invalid/v1/chat/completions') {
        calls.push(route.request().postDataJSON());
        if (mode === 'stall') return;
        return route.fulfill({ status: mode === 'fail' ? 503 : 200, contentType: 'application/json', body: JSON.stringify(mode === 'fail' ? { error: { message: 'mock failed' } } : { choices: [{ message: { content: '“恢复成功。”' } }] }) });
      }
      return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    const response = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = ['a', 'b'].map(id => ({ id, name: id, model: id, key: 'mock-only', baseUrl: 'https://call.invalid/v1', provider: 'openai' }));
      activeApiId = 'a'; ttsApi = {}; imgApi = {}; Math.random = () => 0.5;
      render('chat');
    });
    for (const [kind, hang, input, send] of [['voicecall', '#_callhangup', '#_callinp', '#_callsend'], ['videocall', '#_vchangup', '#_vcinp', '#_vcsend']]) {
      mode = 'fail';
      await page.locator('#_cfunc').click();
      await page.locator(`[data-fn="${kind}"]`).click();
      await page.waitForFunction(() => !document.querySelector('[data-call-retry]').disabled);
      const mask = page.locator('.modal-mask').last();
      await mask.dispatchEvent('click');
      assert.equal(await page.locator(hang).count(), 1);
      await page.locator('[data-call-model]').click();
      assert.equal(await page.locator('.modal-mask').last().evaluate(el => getComputedStyle(el).zIndex), '10001');
      await page.locator('._fabapi[data-id="b"]').click();
      mode = 'ok';
      await page.locator('[data-call-retry]').click();
      await page.waitForFunction(() => document.querySelector('[data-call-state]').textContent === '');
      assert.equal(calls.at(-1).model, 'b');
      mode = 'stall';
      await page.locator(input).fill('继续');
      await page.locator(send).click();
      await page.locator('[data-call-cancel]').click();
      assert.equal(await page.locator('[data-call-retry]').isEnabled(), true);
      mode = 'ok';
      await page.locator('[data-call-retry]').click();
      await page.waitForFunction(() => document.querySelector('[data-call-state]').textContent === '');
      const before = await page.evaluate(() => getMsgs().length);
      await page.locator(hang).click();
      assert.equal(await page.evaluate(() => getMsgs().length), before + 1);
      assert.equal(await page.locator('.modal-mask').count(), 0);
    }
    mode = 'stall';
    await page.evaluate(() => {
      Math.random = () => 0.01;
      C().offlineMode = false;
      window.getSmartChatReply = async () => ({ text: '你好', thoughts: '' });
    });
    await page.locator('#_creply').click();
    await page.locator('#_inaccept').waitFor();
    await page.locator('.modal-mask').last().dispatchEvent('click');
    assert.equal(await page.locator('#_inaccept').count(), 1);
    await page.locator('#_inaccept').click();
    await page.waitForFunction(() => !document.querySelector('[data-call-cancel]').disabled);
    const beforeIncoming = await page.evaluate(() => getMsgs().length);
    await page.locator('#_incallhang').click();
    assert.equal(await page.evaluate(() => getMsgs().length), beforeIncoming + 1);
    assert.equal(await page.locator('.modal-mask').count(), 0);
    console.log('PASS: real chat menu voice/video entry, backdrop, JSON failure/recovery, model layering, cancel/retry, hangup persistence, incoming hangup during stalled first request; external requests blocked');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
