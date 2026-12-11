const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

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
