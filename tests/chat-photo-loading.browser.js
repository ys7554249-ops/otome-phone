const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(10000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://localhost:8000'
      ? route.continue() : route.abort());
    await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      C().offlineMode = false;
      store.set('autoImageEnabled', true);
      store.set('autoVoiceEnabled', false);
      imgApi.key = 'fake-photo-test-key';
      Math.random = () => 0.5;
      saveMsgs(activeCharId, []);
      window.photoCalls = [];
      window.photoReply = '[图片:桌面和耳机]\n刚整理好了桌面。';
      window.getSmartChatReply = async () => ({ text: window.photoReply, thoughts: '' });
      window.generatedPhoto = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>');
      // Keep parsing, rendering and image persistence real; control only generation.
      genImage = (prompt, opts) => {
        window.photoCalls.push({ prompt, opts });
        return new Promise((resolve, reject) => {
          window.resolvePhoto = () => resolve(window.generatedPhoto);
          window.rejectPhoto = () => reject(new Error('生图超时（超过3分钟），请重试'));
        });
      };
      render('chat');
    });
    const photo = page.locator('._chat-photo');
    async function assertLoading() {
      await page.locator('._chat-photo[aria-busy="true"]').waitFor();
      assert.equal(await photo.count(), 1);
      assert.equal(await photo.getAttribute('aria-busy'), 'true');
      assert.equal(await photo.locator('svg').count(), 1);
      const animation = photo.locator('svg animateTransform');
      assert.equal(await animation.getAttribute('type'), 'rotate');
      assert.equal(await animation.getAttribute('repeatCount'), 'indefinite');
      assert.doesNotMatch(await photo.innerText(), /图片尚未生成|重新生成/);
      assert.equal(await photo.locator('button, img').count(), 0);
    }
    await page.getByText('推进', { exact: true }).click();
    await page.waitForFunction(() => window.photoCalls.length === 1);
    await assertLoading();
    assert.equal(await page.getByText('刚整理好了桌面。', { exact: true }).isVisible(), true);
    assert.match(await page.evaluate(() => window.photoCalls[0].prompt), /桌面和耳机/);
    assert.equal(await page.evaluate(() => window.photoCalls[0].opts.throwOnError), true);

    await page.evaluate(() => { window.photoReply = '耳机也放好了。'; });
    await page.getByText('推进', { exact: true }).click();
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0 && getMsgs().some(m => m.text === '耳机也放好了。'));
    await assertLoading();
    assert.equal(await page.evaluate(() => window.photoCalls.length), 1, 'advancing must not regenerate the old pending photo');

    await page.evaluate(() => window.rejectPhoto());
    await photo.getByRole('button', { name: '重新生成', exact: true }).waitFor();
    assert.match(await photo.innerText(), /生图超时（超过3分钟），请重试/);
    assert.equal(await photo.getAttribute('aria-busy'), null);
    assert.equal(await page.evaluate(() => getMsgs().find(m => m.text.startsWith('[图片]')).imageError), '生图超时（超过3分钟），请重试');
    await page.waitForFunction(() => typeof document.querySelector('._chat-photo button')?.onclick === 'function');
    await photo.getByRole('button', { name: '重新生成', exact: true }).click();
    await assertLoading();
    assert.equal(await page.evaluate(() => window.photoCalls.length), 2);
    await page.evaluate(() => window.resolvePhoto());
    await page.waitForFunction(() => {
      const image = document.querySelector('._chat-photo img');
      return image && image.complete && image.naturalWidth > 0 && chatPhotoRetries.size === 0;
    });
    const saved = await page.evaluate(() => getMsgs().find(m => m.text.startsWith('[图片]')));
    assert.match(saved.image, /^img_/);
    assert.equal(saved.imageError, undefined);
    assert.equal(await photo.locator('img').getAttribute('data-chimg'), saved.image);
    assert.equal(await photo.getAttribute('aria-busy'), null);
    assert.equal(await page.evaluate(async id => {
      const response = await fetch(await loadImage(id));
      return response.text();
    }, saved.image), await page.evaluate(() => atob(window.generatedPhoto.split(',')[1])));
    assert.equal(await page.getByText('刚整理好了桌面。', { exact: true }).isVisible(), true);

    await page.evaluate(() => {
      store.set('autoImageEnabled', false);
      window.photoReply = '[图片：窗边的书]\n今天读了这本书。';
    });
    await page.getByText('推进', { exact: true }).click();
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0 && getMsgs().some(m => m.text === '今天读了这本书。'));
    assert.equal(await page.getByText('今天读了这本书。', { exact: true }).isVisible(), true);
    assert.equal(await page.evaluate(() => window.photoCalls.length), 2, 'disabled auto-image must not generate');
    assert.equal(await page.evaluate(() => getMsgs().filter(m => m.text.startsWith('[图片]')).length), 1);
    assert.equal(await photo.count(), 1);
    assert.equal(await photo.locator('img').getAttribute('data-chimg'), saved.image);
    console.log('PASS: real advance clicks, pending SVG spinner, no duplicate generation, timeout reason, retry click, saved visible image and auto-image opt-out');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
