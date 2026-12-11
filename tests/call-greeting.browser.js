const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  const origin = 'http://127.0.0.1:8000';
  const endpoint = 'https://call.invalid/v1/chat/completions';
  const greetings = { default: '默认故事：你在书店整理书架。', alternate: '替代故事：你留着寸头刚成为飞行员，正在准备首次飞行。' };
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const calls = [];
    await context.route('**/*', route => {
      const request = route.request();
      if (request.url() === endpoint) {
        calls.push(request.postDataJSON());
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: '听到了。' } }] }) });
      }
      return new URL(request.url()).origin === origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const response = await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'), 'served HTML matches workspace');
    await page.locator('#_homeslider').waitFor();
    // Seed only this fresh context; navigation and greeting switches use real UI handlers.
    const charId = await page.evaluate(g => {
      apiList = [{ id: 'greeting-test', model: 'mock-model', key: 'mock-only', baseUrl: 'https://call.invalid/v1', provider: 'openai' }];
      activeApiId = 'greeting-test'; ttsApi = {}; imgApi = {}; Math.random = () => 0.5;
      const c = C();
      Object.assign(c, { firstMsg: g.default, quote: g.default, altGreetings: [g.alternate], currentGreeting: 0, offlineMode: false });
      saveCharList();
      saveMsgs(c.id, [{ from: 'c', text: g.default, time: ftime(now()) }]);
      return c.id;
    }, greetings);
    await page.locator('#_app_msg').click();
    await page.locator(`._msgenter[data-id=${JSON.stringify(charId)}]`).click();
    await page.locator('#_chatmenu').waitFor();

    let promptChecks = 0;
    for (const phase of ['alternate', 'long-history', 'default']) {
      if (phase !== 'long-history') {
        const slot = phase === 'alternate' ? 1 : 0;
        await page.locator('#_chatmenu').click();
        await page.locator('#_mm_greetings').click();
        await page.locator(`._gm_sw[data-gi="${slot}"]`).click();
        assert.equal(await page.evaluate(() => C().currentGreeting), slot);
        assert.equal(await page.evaluate(() => getMsgs()[0].text), greetings[phase]);
      } else {
        await page.evaluate(() => {
          const history = getMsgs();
          for (let i = 0; i < 25; i++) history.push({ from: i % 2 ? 'c' : 'u', text: `history-marker-${i}`, time: ftime(now()) });
          saveMsgs(C().id, history);
        });
        assert.ok(await page.evaluate(() => getMsgs().length > 20));
      }
      const expected = phase === 'default' ? greetings.default : greetings.alternate;
      const absent = phase === 'default' ? greetings.alternate : greetings.default;
      const prompts = await page.evaluate(() => {
        const c = C(), original = c.offlineMode, results = [];
        try {
          for (const offline of [false, true]) {
            c.offlineMode = offline;
            for (const stable of [false, true]) for (const contextOnly of [false, true]) {
              results.push({ offline, stable, contextOnly, text: sysPrompt(stable, c, '', contextOnly) });
            }
          }
          return results;
        } finally { c.offlineMode = original; }
      });
      for (const { text, ...branch } of prompts) {
        const label = `${phase} ${JSON.stringify(branch)}`;
        assert.ok(text.includes('【开场设定】\n' + expected), label);
        assert.ok(!text.includes(absent), label + ' excludes other greeting');
        promptChecks++;
      }
      for (const [kind, hang] of [['voicecall', '#_callhangup'], ['videocall', '#_vchangup']]) {
        const before = calls.length;
        const recent = await page.evaluate(() => getMsgs().slice(-20).map(m => ({ role: m.from === 'u' ? 'user' : 'assistant', content: m.text || '' })));
        await page.locator('#_cfunc').click();
        const request = page.waitForRequest(req => req.url() === endpoint && req.method() === 'POST');
        await page.locator(`[data-fn="${kind}"]`).click();
        const body = (await request).postDataJSON();
        await page.waitForFunction(() => document.querySelector('[data-call-state]')?.textContent === '');
        assert.equal(calls.length, before + 1, `${phase} ${kind}: one model request`);
        const system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
        assert.ok(system.includes('【开场设定】\n' + expected), `${phase} ${kind}: selected greeting in system`);
        assert.ok(!system.includes(absent), `${phase} ${kind}: excludes other greeting`);
        if (phase === 'long-history') {
          const history = body.messages.filter(m => m.role !== 'system');
          assert.equal(history.length, kind === 'voicecall' ? 21 : 22, `${kind}: recent history plus call instructions`);
          assert.deepEqual(history.slice(0, 20), recent, `${kind}: exactly the latest 20 messages`);
          assert.ok(!JSON.stringify(history).includes(greetings.alternate), `${kind}: greeting truncated from history`);
          assert.ok(!history.some(m => m.content === 'history-marker-0'), `${kind}: oldest history truncated`);
          assert.ok(JSON.stringify(history).includes('history-marker-24'), `${kind}: latest history retained`);
        }
        await page.locator(hang).click();
        assert.equal(await page.locator('.modal-mask').count(), 0);
      }
      console.log(`PASS: ${phase}, voice/video request system prompts and 8 real sysPrompt branches`);
    }
    console.log(`PASS: ${calls.length} intercepted call requests, ${promptChecks} sysPrompt checks; real home/chat/greeting-switch UI; >20 history truncation; isolated context, external network blocked, mock credentials only`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
