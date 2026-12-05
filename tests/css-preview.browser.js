const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [{ width: 375, height: 667 }, { width: 1280, height: 800 }]) {
      const page = await browser.newPage({ viewport });
      // Keep this verification entirely local, including fonts and model endpoints.
      await page.route('**/*', route => route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort());
      await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof pages !== 'undefined' && pages.beauty && typeof store !== 'undefined');
      await page.locator('#_homeslider').waitFor();
      await page.evaluate(() => render('beauty'));
      await page.locator('#_previewcss').click();
      const css = 'body #app #_app_beauty{outline:3px solid rgb(1,2,3)!important} body #app .card{color:rgb(4,5,6)!important}';
      await page.locator('#_cssPvEditor').fill(css);
      const frame = page.frameLocator('#_cssPvFrame');
      await page.waitForFunction(() => document.querySelector('#_cssPvFrame').srcdoc.includes('rgb(1,2,3)'));
      await frame.locator('#_app_beauty').waitFor();
      assert.equal(await frame.locator('#_app_beauty').evaluate(el => getComputedStyle(el).outlineColor), 'rgb(1, 2, 3)');
      const scroll = await frame.locator('#_homeslider > div').first().evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return { top: el.scrollTop, height: el.clientHeight, total: el.scrollHeight };
      });
      assert.ok(scroll.top > 0 && scroll.total > scroll.height, JSON.stringify(scroll));
      for (const [scene, selector] of [['desktop', '#_homeav'], ['calendar', '#_s3body'], ['chat', '#_msglist ._bubble'], ['components', '.card']]) {
        await page.locator('#_cssPvScene').selectOption(scene);
        await frame.locator(selector).first().waitFor();
      }
      assert.equal(await frame.locator('.card').first().evaluate(el => getComputedStyle(el).color), 'rgb(4, 5, 6)');
      assert.equal(await page.locator('#_customcss').inputValue(), css);
      assert.equal(await page.evaluate(() => store.get('customCSS', '')), '');
      await page.locator('#_cssPvCloseBtn').click();
      assert.equal(await page.locator('#_cssPvFrame').count(), 0);
      console.log(`PASS ${viewport.width}x${viewport.height}: selectors, scroll, five scenes, live edit, isolation, cleanup`);
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
