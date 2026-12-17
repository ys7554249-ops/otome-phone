const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort());
    const page = await context.newPage();
    const doc = await page.goto('http://127.0.0.1:8000/');
    assert.equal(await doc.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = [{ id: 'fixture', provider: 'openai', baseUrl: 'https://fixture.invalid/v1', key: 'fixture-only', model: 'fixture' }];
      activeApiId = 'fixture'; embApi = {}; ttsApi = {};
      store.set('streamDisplay', true); store.set('autoVoiceEnabled', false); store.set('autoBgMsgEnabled', false);
      C().offlineMode = false; C().firstMsg = ''; C().quote = '';
      saveCharList();
      // Intercept only the transport: the production request/parser/render/save path runs unchanged.
      const nativeFetch = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).startsWith('https://fixture.invalid/')) return nativeFetch(url, options);
        window.fixturePayload = JSON.parse(options.body);
        const encoder = new TextEncoder();
        return Promise.resolve(new Response(new ReadableStream({ start(controller) {
          window.fixtureChunk = text => controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'));
          window.fixtureEnd = () => { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close(); };
        }}), { headers: { 'Content-Type': 'text/event-stream' } }));
      };
      render('chat');
    });
    await page.locator('#_chatmenu').click();
    await page.locator('#_mm_offline').click();
    await page.locator('#_ci').fill('一起走走');
    await page.locator('#_cadd').click();
    await page.locator('#_creply').click();
    await page.waitForFunction(() => !!window.fixtureChunk);
    assert.equal(await page.locator('#_typing ._novel-header').count(), 1);
    assert.equal(await page.locator('#_typing').getAttribute('data-offline'), '1');
    await page.evaluate(() => fixtureChunk('[剧情时间:午后|状态:散步|心情:期待|心声:舍不得松开]\n他走到你身边。\n“走吧。”'));
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#_typing ._novel').count(), 1);
    assert.match(await page.locator('#_typing').innerText(), /他走到你身边/);
    assert.doesNotMatch(await page.locator('#_typing').innerText(), /舍不得松开/);
    const streamWidth = await page.locator('#_typing ._novel').evaluate(el => el.getBoundingClientRect().width);
    await page.evaluate(() => fixtureChunk('\n他停下脚步，等你跟上。'));
    await page.waitForFunction(() => document.querySelector('#_typing').textContent.includes('等你跟上'));
    await page.evaluate(() => fixtureEnd());
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
    assert.equal(await page.evaluate(() => getMsgs().findLast(m => m.from === 'c').thoughts), '舍不得松开');
    assert.match(await page.locator('#_msglist').innerText(), /舍不得松开/);
    assert.equal(await page.locator('._bubble-outer ._novel-header').count(), 1);
    const finalWidth = await page.locator('._bubble-outer ._novel').evaluate(el => el.getBoundingClientRect().width);
    assert.ok(Math.abs(streamWidth - finalWidth) < 2, `stream ${streamWidth}, final ${finalWidth}`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      await store.set('offline-test-sentinel', 'preserved');
    });
    await page.reload();
    await page.locator('#_homeslider').waitFor();
    assert.equal(await page.evaluate(() => store.get('offline-test-sentinel')), 'preserved');
    assert.equal(await page.evaluate(() => getMsgs().findLast(m => m.from === 'c').thoughts), '舍不得松开');
    assert.ok((await page.evaluate(() => caches.keys())).includes('otome-phone-static-20261217-offline-2'));
    console.log('PASS: menu -> offline -> send -> reply -> incremental novel -> saved visible thoughts');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
