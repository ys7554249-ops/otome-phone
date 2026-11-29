const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('card height accepts long content, shrinks, and rejects invalid measurements', () => {
  let receive;
  const frame = { style: {}, contentWindow: {} };
  const context = {
    window: { addEventListener: (_, fn) => { receive = fn; } },
    document: { getElementById: id => id === '_card_test' ? frame : null },
  };
  vm.runInNewContext(html.slice(html.indexOf('if(!window._cardHeightListenerBound)'), html.indexOf('pages.chat=()=>')), context);
  const send = (h, source = frame.contentWindow) => receive({ data: { type: '_cardHeight', id: '_card_test', h }, source });
  send(6400.2);
  assert.equal(frame.style.height, '6401px');
  send(180);
  assert.equal(frame.style.height, '180px');
  for (const value of [NaN, Infinity, -1, '900']) send(value);
  send(900, {});
  assert.equal(frame.style.height, '180px');
});

// Run with CHAT_LAYOUT_BROWSER=1 and Playwright available on NODE_PATH.
test('mobile HTML cards retain layout, expand, resize, and avoid the model button', {
  skip: !process.env.CHAT_LAYOUT_BROWSER,
  timeout: 60000,
}, async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.route('**/*', route => route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort());
    await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    const card = '<style>.fixture{width:100%;padding:12px;background:rgb(240,230,220)}.heading{display:flex;justify-content:space-between;gap:8px}.heat{flex-shrink:0}</style><div class="fixture"><div class="heading"><span>Topic with natural wrapping</span><span class="heat">99999</span></div><details><summary>Comments</summary><div style="height:5100px">Long thread</div></details><div id="last-comment">Last comment</div></div>';
    for (const mode of ['online', 'offline']) {
      for (const mixed of [false, true]) {
        await page.evaluate(({ card, mode, mixed }) => {
          charList = [{ id: 'layout-test', name: 'Layout', styleBookIds: [], worldBookIds: [] }];
          activeCharId = 'layout-test';
          saveMsgs(activeCharId, [{ from: 'c', mode, text: (mixed ? 'Story paragraph.\n' : '') + card }, { from: 'u', mode: 'online', text: 'Ordinary message' }]);
          render('chat');
        }, { card, mode, mixed });
        const iframe = page.locator('iframe[id^="_card_"]');
        await iframe.waitFor();
        const frame = await (await iframe.elementHandle()).contentFrame();
        for (const width of [320, 375, 430, 768]) {
          await page.setViewportSize({ width, height: 812 });
          await frame.waitForFunction(() => document.querySelector('.fixture'));
          const geometry = await iframe.evaluate(el => {
            const doc = el.contentDocument;
            return { width: el.clientWidth, scroll: doc.documentElement.scrollWidth, margin: getComputedStyle(doc.body).margin, box: getComputedStyle(doc.querySelector('.fixture')).boxSizing, flex: getComputedStyle(doc.querySelector('.heading')).flexWrap };
          });
          assert.ok(geometry.width >= width - (mode === 'online' ? 60 : 36), JSON.stringify({ width, mode, geometry }));
          assert.ok(geometry.scroll <= geometry.width + 1);
          assert.equal(geometry.margin, '0px');
          assert.equal(geometry.box, 'border-box');
          assert.equal(geometry.flex, 'nowrap');
        }
        await frame.evaluate(() => { document.querySelector('details').open = true; });
        await page.waitForFunction(() => document.querySelector('iframe[id^="_card_"]').clientHeight > 5100);
        await frame.evaluate(() => { document.querySelector('details').open = false; });
        await page.waitForFunction(() => document.querySelector('iframe[id^="_card_"]').clientHeight < 1000);
        assert.equal(await iframe.evaluate(el => el.contentDocument.querySelector('#last-comment').getBoundingClientRect().bottom <= el.clientHeight), true);
        await frame.evaluate(() => {
          const image = document.createElement('img');
          image.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="600"></svg>');
          document.querySelector('.fixture').append(image);
        });
        await page.waitForFunction(() => {
          const el = document.querySelector('iframe[id^="_card_"]');
          const image = el.contentDocument.querySelector('img');
          return image.complete && image.naturalHeight === 600 && el.clientHeight >= image.getBoundingClientRect().bottom;
        });
        assert.equal(await page.locator('._bubble-self').innerText(), 'Ordinary message');
        assert.equal(await frame.locator('.fixture').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(240, 230, 220)');
        assert.equal(await page.locator('.app-topbar #_apiFab').count(), 1);
        assert.equal(await page.locator('#_apiFab').evaluate(el => getComputedStyle(el).position), 'static');
        await frame.evaluate(() => { const wide = document.createElement('div'); wide.style.width = '900px'; wide.textContent = 'Wide preset'; document.querySelector('.fixture').append(wide); });
        assert.equal(await frame.evaluate(() => { window.scrollTo(200, 0); return window.scrollX > 0; }), true);
      }
    }
    await page.evaluate(() => render('home'));
    assert.equal(await page.locator('body > #_apiFab').count(), 1);
    assert.equal(await page.locator('#_apiFab').evaluate(el => getComputedStyle(el).position), 'fixed');
  } finally {
    await browser.close();
  }
});
