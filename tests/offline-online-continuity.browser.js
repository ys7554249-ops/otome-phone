const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const payloads = [];
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://fixture.invalid/')) {
        payloads.push(route.request().postDataJSON());
        const content = payloads.length === 1
          ? '他送你到路口，停下脚步。\n“周五书店见。”\n[状态:停在路灯下|心情:不舍]'
          : '好，周五书店见。';
        return route.fulfill({ json: { choices: [{ message: { content }, finish_reason: 'stop' }] } });
      }
      return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });

    const page = await context.newPage();
    const response = await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = [{ id: 'fixture', provider: 'openai', baseUrl: 'https://fixture.invalid/v1', key: 'fixture-only', model: 'fixture' }];
      activeApiId = 'fixture'; embApi = {}; ttsApi = {};
      store.set('streamDisplay', false); store.set('autoVoiceEnabled', false); store.set('autoBgMsgEnabled', false);
      Object.assign(C(), { offlineMode: false, firstMsg: '', quote: '', worldBookIds: [], styleBookIds: [] });
      saveMsgs(C().id, []);
      saveCharList();
      render('chat');
    });

    // 线下聊天：实际走完整发送与回复保存链路。
    await page.locator('#_chatmenu').click();
    await page.locator('#_mm_offline').click();
    await page.locator('#_ci').fill('那我们周五在书店见面吧');
    await page.locator('#_cadd').click();
    await page.locator('#_creply').click();
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
    assert.equal(payloads.length, 1);
    assert.match(payloads[0].messages.at(-1).content, /当前是线下小说剧情模式/);

    const offlineTurn = await page.evaluate(() => getMsgs().filter(m => !m.isSystem).map(m => ({ from: m.from, text: m.text, mode: m.mode })));
    assert.equal(offlineTurn.length, 2);
    assert.ok(offlineTurn.every(m => m.mode === 'offline'));
    assert.match(offlineTurn[1].text, /周五书店见/);

    // 菜单切换回线上，再发送一条线上消息并检查真实请求内容。
    await page.locator('#_chatmenu').click();
    await page.locator('#_mm_offline').click();
    await page.locator('#_ci').fill('到家了，你呢？');
    await page.locator('#_cadd').click();
    await page.locator('#_creply').click();
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
    assert.equal(payloads.length, 2);

    const messages = payloads[1].messages;
    const body = JSON.stringify(messages);
    assert.match(body, /【线下见面时】那我们周五在书店见面吧/);
    assert.match(body, /【线下见面时】[^"]*他送你到路口/);
    assert.match(messages.at(-1).content, /现在回到线上用手机聊天，请承接最后一段线下剧情中的话题、情绪和态度/);
    assert.ok(messages.findIndex(m => String(m.content).includes('他送你到路口')) < messages.findIndex(m => String(m.content).includes('到家了，你呢？')));
    assert.doesNotMatch(body, /承接最后一段线下剧情[^"]*"他送你到路口/);
    console.log('PASS: offline reply is persisted and replayed as mode-tagged history after switching back online');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
