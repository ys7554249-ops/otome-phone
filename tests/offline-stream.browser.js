const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const context = await browser.newContext({ viewport });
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
    const checkAvatars = async (selector, stage) => {
      const positions = await page.evaluate(selector => {
        const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
        const header = document.querySelector(selector);
        const userRow = document.querySelector('._bubble-self').closest('._msgrow');
        const userAvatar = userRow.firstElementChild.firstElementChild.firstElementChild;
        return { character: rect(header.firstElementChild), header: rect(header), user: rect(userAvatar), userRow: rect(userRow), novel: rect(header.nextElementSibling) };
      }, selector);
      assert.ok(Math.abs(positions.character.left - positions.header.left) < 1, `${stage}: character aligned left ${JSON.stringify(positions)}`);
      assert.ok(Math.abs(positions.character.left - positions.novel.left) < 1, `${stage}: character at novel left edge`);
      assert.ok(Math.abs(positions.user.right - positions.userRow.right) < 1, `${stage}: user aligned right`);
      assert.ok(positions.character.right < positions.user.left, `${stage}: character left of user`);
      return positions;
    };
    await page.locator('#_ci').fill('一起走走');
    await page.locator('#_cadd').click();
    await page.locator('#_creply').click();
    await page.waitForFunction(() => !!window.fixtureChunk);
    assert.equal(await page.locator('#_typing ._novel-header').count(), 1);
    assert.equal(await page.locator('#_typing').getAttribute('data-offline'), '1');
    const waiting = await checkAvatars('#_typing ._novel-header', 'waiting');
    await page.evaluate(() => fixtureChunk('[剧情时间:午后|状态:散步|心情:期待|心声:舍不得松开]\n他走到你身边。\n“走吧。”'));
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#_typing ._novel').count(), 1);
    assert.match(await page.locator('#_typing').innerText(), /他走到你身边/);
    assert.doesNotMatch(await page.locator('#_typing').innerText(), /舍不得松开/);
    const streaming = await checkAvatars('#_typing ._novel-header', 'streaming');
    assert.deepEqual(streaming.character, waiting.character);
    const streamWidth = await page.locator('#_typing ._novel').evaluate(el => el.getBoundingClientRect().width);
    await page.evaluate(() => fixtureChunk('\n他停下脚步，等你跟上。'));
    await page.waitForFunction(() => document.querySelector('#_typing').textContent.includes('等你跟上'));
    await page.evaluate(() => fixtureEnd());
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
    assert.equal(await page.evaluate(() => getMsgs().findLast(m => m.from === 'c').thoughts), '舍不得松开');
    assert.equal(await page.locator('#_msglist ._statuspanel').count(), 0);
    assert.doesNotMatch(await page.locator('#_msglist').innerText(), /舍不得松开/);
    assert.equal(await page.locator('._bubble-outer ._novel-header').count(), 1);
    const completed = await checkAvatars('._bubble-outer ._novel-header', 'completed');
    assert.deepEqual(completed.character, waiting.character);
    assert.deepEqual(completed.user, waiting.user);
    const finalWidth = await page.locator('._bubble-outer ._novel').evaluate(el => el.getBoundingClientRect().width);
    assert.ok(Math.abs(streamWidth - finalWidth) < 2, `stream ${streamWidth}, final ${finalWidth}`);
    const readThought = async () => {
      assert.equal(await page.locator('#_msglist ._readmind').count(), 1);
      await page.locator('#_msglist ._readmind').click();
      assert.match(await page.locator('#_mbody').innerText(), /舍不得松开/);
      await page.locator('.modal-mask').click({ position: { x: 2, y: 2 } });
    };
    await readThought();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      await store.set('offline-test-sentinel', 'preserved');
    });
    await page.reload();
    await page.locator('#_homeslider').waitFor();
    assert.equal(await page.evaluate(() => store.get('offline-test-sentinel')), 'preserved');
    assert.equal(await page.evaluate(() => getMsgs().findLast(m => m.from === 'c').thoughts), '舍不得松开');
    const cacheName=fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8').match(/const STATIC_CACHE = '([^']+)'/)[1];
    assert.ok((await page.evaluate(() => caches.keys())).includes(cacheName));
    await page.evaluate(() => render('chat'));
    await readThought();
    await page.locator('#_chatmenu').click();
    await page.locator('#_mm_offline').click();
    await readThought();
    assert.equal(await page.locator('#_msglist ._statuspanel').count(), 0);
    // Preserve model-authored status, including its own thoughts, without appending saved thoughts.
    for (const status of ['地点：花园\n心情：期待', '地点：花园\n心声：卡片原有心声']) {
      const original = `他走到你身边。<status>${status}</status>`;
      await page.evaluate(text => {
        C().offlineMode = true;
        saveMsgs(activeCharId, [{ from:'c', text, thoughts:'舍不得松开', mode:'offline' }]);
        render('chat');
      }, original);
      assert.equal(await page.locator('#_msglist ._statuspanel').count(), 1);
      const body = await page.locator('._statuspanel-body').innerText();
      assert.match(body, /花园/);
      assert.match(body, status.includes('卡片原有心声') ? /卡片原有心声/ : /期待/);
      assert.doesNotMatch(body, /舍不得松开/);
      assert.equal(await page.evaluate(() => getMsgs()[0].text), original);
      await readThought();
    }
    // Isolated legacy save: split novel, trailing card, then an online reply.
    await page.evaluate(() => {
      saveMsgs(activeCharId, [
        {from:'u',text:'继续',mode:'offline'},
        {from:'c',text:'他走近。',mode:'offline',replyTurnId:'split'},
        {from:'c',text:'他停下。',thoughts:'舍不得松开',mode:'offline',replyTurnId:'split'},
        {from:'c',text:'<div>附加卡片</div>',isCard:true,_isCard:true,mode:'offline',replyTurnId:'split'},
        {from:'u',text:'到家了吗',mode:'online'},
        {from:'c',text:'到了',thoughts:'线上保存的心声',mode:'online',replyTurnId:'online'}
      ]);
      render('chat');
    });
    assert.deepEqual(await page.locator('#_msglist ._readmind').evaluateAll(els => els.map(el => el.dataset.idx)), ['2','5']);
    for (const [idx, thought] of [['2','舍不得松开'],['5','线上保存的心声']]) {
      await page.locator(`._readmind[data-idx="${idx}"]`).click();
      assert.match(await page.locator('#_mbody').innerText(), new RegExp(thought));
      await page.locator('.modal-mask').click({ position: { x: 2, y: 2 } });
    }
    console.log(`PASS ${viewport.width}px: menu -> offline -> send -> reply; waiting/streaming/completed avatars left/right; novel width and saved thoughts/storage preserved`);
    await context.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
