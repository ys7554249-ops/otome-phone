const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('sent user bubbles keep their geometry after a mocked reply', {
  skip: !process.env.CHAT_BUBBLE_BROWSER, timeout: 180000,
}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    for (const themed of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 320, height: 900 }, serviceWorkers: 'block' });
      let calls = 0;
      await context.route('**/*', route => {
        const url = route.request().url();
        if (url === 'https://bubble.invalid/v1/chat/completions') {
          calls++;
          return route.fulfill({ json: { choices: [{ message: { content: '收到\n<memory_facts>[]</memory_facts>' } }] } });
        }
        return new URL(url).origin === 'http://127.0.0.1:8000' ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const response = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
      assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'));
      await page.waitForFunction(() => typeof _appBootstrapReady !== 'undefined' && _appBootstrapReady);
      const sticker = await page.evaluate(themed => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
        canvas.getContext('2d').fillRect(0, 0, 32, 32);
        const image = canvas.toDataURL();
        apiList = [{ id: 'mock', provider: 'openai', baseUrl: 'https://bubble.invalid/v1', key: 'mock-only', model: 'mock' }];
        activeApiId = 'mock'; embApi = {}; imgApi = {}; ttsApi = {};
        store.set('nightMode', 'light'); store.set('streamDisplay', false);
        store.set('autoVoiceEnabled', false); store.set('autoBgMsgEnabled', false);
        Math.random = () => 0.5;
        charList = [{ id: 'send-bubble', name: 'Send Bubble', bindPersonaId: activePersonaId, styleBookIds: [], worldBookIds: [], offlineMode: false }];
        saveMsgs('send-bubble', []);
        if (themed) {
          localStorage.setItem('_bubbleCssSelf', 'width:180px;padding:15px;background:rgb(255,255,255);border:2px solid rgb(232,160,180);border-radius:17px;');
          localStorage.setItem('_bubbleDecoSelf', image);
        }
        applyBeauty();
        return `(sticker:${image})`;
      }, themed);
      await page.locator('#_app_msg').click();
      await page.locator('._msgenter[data-id="send-bubble"]').click();
      for (const width of [320, 375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        for (const text of ['行', '长消息自动换行。'.repeat(40), 'https://example.invalid/' + 'abcdefgh'.repeat(50), sticker]) {
          const index = await page.evaluate(() => getMsgs().length);
          await page.locator('#_ci').fill(text);
          await page.evaluate(() => { window.bubbleInputBefore = document.querySelector('#_ci'); });
          await page.locator('#_cadd').click();
          assert.equal(await page.evaluate(() => window.bubbleInputBefore === document.querySelector('#_ci')), true, 'send must preserve the input DOM');
          // Locate by the message's edit control in both incremental and full render paths.
          const bubble = page.locator(`._uedit[data-idx="${index}"]`).locator('..').locator('..').locator(':scope > div').first();
          const measure = () => bubble.evaluate(async el => {
            await Promise.all([...el.querySelectorAll('img')].map(img => img.decode().catch(() => {})));
            const r = el.getBoundingClientRect(), s = getComputedStyle(el);
            const column = el.parentElement.getBoundingClientRect();
            const row = el.parentElement.parentElement.getBoundingClientRect();
            return {
              width: r.width, height: r.height, rightGap: column.right - r.right,
              avatarGap: row.right - r.right, topGap: r.top - row.top,
              paddingTop: parseFloat(s.paddingTop), paddingRight: parseFloat(s.paddingRight),
              paddingBottom: parseFloat(s.paddingBottom), paddingLeft: parseFloat(s.paddingLeft), lineHeight: parseFloat(s.lineHeight),
              background: s.backgroundColor, border: s.borderTopWidth, radius: s.borderRadius,
              deco: el.querySelectorAll('._deco-img').length,
              ordinary: el.classList.contains('_bubble'), scroll: el.scrollWidth, client: el.clientWidth,
            };
          });
          const sent = await measure();
          const before = calls;
          await page.locator('#_creply').click();
          await page.waitForFunction(index => _chatRequestsInFlight.size === 0 && getMsgs().slice(index + 1).some(m => m.from === 'c'), index);
          assert.equal(calls, before + 1, 'reply uses the intercepted transport');
          const replied = await measure();
          for (const key of ['width', 'height', 'rightGap', 'avatarGap', 'topGap', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'lineHeight']) {
            assert.ok(Math.abs(sent[key] - replied[key]) <= 1, `${key}: ${sent[key]} -> ${replied[key]} (viewport=${width}, theme=${themed}, text=${text.slice(0, 20)})`);
          }
          for (const key of ['background', 'border', 'radius', 'deco', 'ordinary']) assert.equal(sent[key], replied[key], key);
          assert.equal(sent.deco, themed ? 1 : 0);
          if (text === sticker) {
            assert.equal(sent.ordinary, false);
            assert.equal(sent.paddingTop, 0);
            assert.equal(sent.background, 'rgba(0, 0, 0, 0)');
            assert.equal(sent.border, '0px');
          } else {
            assert.ok(Math.abs(sent.rightGap) <= 1, 'text aligns toward the avatar');
            assert.ok(sent.scroll <= sent.client + 1, 'long text wraps inside the bubble');
            if (themed) {
              assert.equal(sent.width, 180); assert.equal(sent.paddingTop, 15);
              assert.equal(sent.background, 'rgb(255, 255, 255)'); assert.equal(sent.radius, '17px');
            }
          }
          console.log(JSON.stringify({ viewport: width, themed, kind: text === sticker ? 'sticker' : text.length === 1 ? 'single' : 'long', sent, replied }));
        }
      }
      await context.close();
    }
  } finally { await browser.close(); }
});

// NODE_PATH=$(npm root -g) CHAT_BUBBLE_BROWSER=1 node --test tests/chat-bubble-browser.test.js
test('ordinary bubbles fit content through the home and contact UI', {
  skip: !process.env.CHAT_BUBBLE_BROWSER, timeout: 180000,
}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, timeout: 60000, args: ['--disable-gpu'] });
  try {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:8000' ? route.continue() : route.abort());
    const page = await context.newPage();
    const response = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'));
    await page.locator('#_app_msg').waitFor({ state: 'attached', timeout: 60000 });
    await page.evaluate(() => {
      charList = [{ id: 'bubble-test', name: 'Bubble Test', bindPersonaId: activePersonaId, styleBookIds: [], worldBookIds: [] }];
      store.set('nightMode', 'light');
      saveMsgs('bubble-test', ['c', 'u'].flatMap(from => [
        { from, text: '行', mode: 'online' },
        { from, text: '长消息自动换行。'.repeat(40), mode: 'online' },
        { from, text: 'https://example.invalid/' + 'abcdefgh'.repeat(50), mode: 'online' },
        { from, text: '[语音] 一二三四五六七八', mode: 'online' },
        { from, text: '[语音] ' + '一二三四'.repeat(30), mode: 'online' },
      ]));
    });
    await page.locator('#_app_msg').click();
    await page.locator('._msgenter[data-id="bubble-test"]').click();
    for (const width of [320, 375, 430, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const start of [0, 5]) {
        const short = page.locator(`._bubble[data-idx="${start}"]`);
        const size = await short.evaluate(el => {
          const r = el.getBoundingClientRect(), s = getComputedStyle(el);
          return { width: r.width, height: r.height, padding: s.padding, lineHeight: s.lineHeight };
        });
        console.log(JSON.stringify({ viewport: width, side: start ? 'self' : 'other', ...size }));
        assert.ok(size.width < 60, 'one character must not stretch to the tools width');
        assert.ok(size.height <= 42, 'single line remains compact');
        assert.equal(await short.evaluate((el, self) => {
          const bubble = el.getBoundingClientRect(), column = el.parentElement.getBoundingClientRect();
          return Math.abs(self ? bubble.right - column.right : bubble.left - column.left) < 1;
        }, !!start), true, 'bubble aligns toward its avatar');
        for (const index of [start + 1, start + 2]) {
          const box = await page.locator(`._bubble[data-idx="${index}"]`).evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight, parent: el.parentElement.clientWidth }));
          assert.ok(box.height > size.height && box.width <= box.parent + 1);
          assert.ok(box.scroll <= box.width + 1, 'long text wraps within bubble');
        }
        const voice = page.locator(`._msgrow[data-idx="${start + 3}"] ._voicebubble`);
        const voiceBox = await voice.boundingBox();
        const longBox = await page.locator(`._msgrow[data-idx="${start + 4}"] ._voicebubble`).boundingBox();
        console.log(JSON.stringify({ viewport: width, voiceWidth: voiceBox.width, voiceHeight: voiceBox.height, longVoiceWidth: longBox.width }));
        assert.match(await voice.innerText(), /3"/);
        assert.ok(voiceBox.width <= 110 && voiceBox.height <= 40);
        assert.ok(longBox.width > voiceBox.width);
        assert.equal(await voice.evaluate(el => el.scrollWidth <= el.clientWidth), true);
      }
    }
    // Reload and re-enter via UI to apply a user's theme and decoration.
    await page.evaluate(() => {
      const css = 'background:rgb(255,255,255);border:2px solid rgb(232,160,180);border-radius:17px;';
      for (const side of ['Self', 'Other']) {
        localStorage.setItem('_bubbleCss' + side, css);
        localStorage.setItem('_bubbleDeco' + side, 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5" fill="pink"/></svg>'));
      }
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#_app_msg').click();
    await page.locator('._msgenter[data-id="bubble-test"]').click();
    for (const index of [0, 5]) {
      const bubble = page.locator(`._bubble[data-idx="${index}"]`);
      assert.equal(await bubble.locator('._deco-img').count(), 1);
      const style = await bubble.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, border: getComputedStyle(el).borderTopColor, radius: getComputedStyle(el).borderRadius, width: el.getBoundingClientRect().width }));
      assert.equal(style.bg, 'rgb(255, 255, 255)');
      assert.equal(style.border, 'rgb(232, 160, 180)');
      assert.equal(style.radius, '17px');
      assert.ok(style.width < 60);
    }
    await page.evaluate(() => {
      localStorage.setItem('_bubbleCssOther', 'width:180px;padding:15px;background:rgb(255,255,255);');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#_app_msg').click();
    await page.locator('._msgenter[data-id="bubble-test"]').click();
    assert.equal(await page.locator('._bubble[data-idx="0"]').evaluate(el => getComputedStyle(el).width), '180px');
    assert.equal(await page.locator('._bubble[data-idx="0"]').evaluate(el => getComputedStyle(el).padding), '15px');
  } finally {
    await browser.close();
  }
});
