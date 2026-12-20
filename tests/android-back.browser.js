const assert = require('node:assert/strict');
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await context.route('**/*', route => route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof _appBootstrapReady !== 'undefined' && _appBootstrapReady);

    assert.equal(await page.evaluate(() => window.otomeNativeBack()), false);
    await page.getByText('设置', { exact: true }).click();
    assert.equal(await page.evaluate(() => _curPage), 'settings');
    assert.equal(await page.evaluate(() => window.otomeNativeBack()), true);
    await page.waitForFunction(() => _curPage === 'home');

    await page.evaluate(() => showModal('返回验证', () => {}));
    assert.equal(await page.locator('.modal-mask').count(), 1);
    assert.equal(await page.evaluate(() => window.otomeNativeBack()), true);
    assert.equal(await page.locator('.modal-mask').count(), 0);
    assert.equal(await page.evaluate(() => _curPage), 'home');

    await page.getByText('设置', { exact: true }).click();
    await page.evaluate(() => showModal('弹窗验证', () => {}));
    assert.equal(await page.evaluate(() => window.otomeNativeBack()), true);
    assert.equal(await page.locator('.modal-mask').count(), 0);
    assert.equal(await page.evaluate(() => _curPage), 'settings');
    assert.equal(await page.evaluate(() => window.otomeNativeBack()), true);
    await page.waitForFunction(() => _curPage === 'home');
    assert.equal(await page.evaluate(() => _curPage), 'home');

    await page.evaluate(() => {
      let template = dungeonTemplates[0];
      if (!template) {
        template = {
          id: 'browser-test-template',
          name: '浏览器返回测试',
          description: '',
          targetRole: '测试者',
          difficulty: 'normal',
          rounds: 5,
          rules: '',
          scenario: '',
          worldBookIds: [],
          styleBookIds: []
        };
        dungeonTemplates.push(template);
        saveDungeonTemplates();
      }
      const templateId = template.id;
      activeDungeon = {
        id: 'browser-test-dungeon',
        templateId,
        charId: '__PLAYER__',
        isPlayerSelf: true,
        isMulti: false,
        partnerIds: [],
        npcProfiles: {},
        status: 'ongoing',
        currentRound: 0,
        maxRounds: 12,
        story: [],
        oocCount: 0,
        startTime: '',
        playerStats: { strength: 10, intelligence: 10, charm: 10, luck: 10 },
        usedItems: [],
        npcAffection: {}
      };
      initDungeonAffection(activeDungeon, template);
      saveActiveDungeon();
      render('dungeons');
    });
    await page.locator('#_continuedg').click();
    assert.equal(await page.evaluate(() => _curPage), 'dungeonplay');
    assert.equal(await page.evaluate(() => window.otomeNativeBack()), true);
    await page.waitForFunction(() => _curPage === 'dungeons');
    assert.equal(await page.evaluate(() => _curPage), 'dungeons');
    assert.equal(await page.evaluate(() => window.otomeNativeBack()), true);
    await page.waitForFunction(() => _curPage === 'home');

    await page.getByText('设置', { exact: true }).click();
    await page.evaluate(() => {
      const touch = (type, x) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const point = { clientX: x, clientY: 400, identifier: 1 };
        Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] });
        Object.defineProperty(event, 'changedTouches', { value: type === 'touchend' ? [point] : [] });
        document.querySelector('.page')?.dispatchEvent(event);
      };
      touch('touchstart', 10);
      touch('touchmove', 70);
      touch('touchmove', 140);
      touch('touchend', 140);
    });
    await page.waitForFunction(() => _curPage === 'home');

    console.log('PASS: Android back and edge swipe close overlays, navigate one page at a time, and exit on home');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
