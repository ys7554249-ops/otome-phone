const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
      const requests = [];
      await page.route('**/*', route => {
        const url = route.request().url();
        if (url === 'https://tts.invalid/v1/t2a_v2') {
          requests.push(route.request().postDataJSON());
          return route.fulfill({ json: { data: { audio: 'abcd' } } });
        }
        return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
      });
      await page.addInitScript(() => { HTMLMediaElement.prototype.play = () => Promise.resolve(); });
      const response = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
      assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
      await page.locator('#_homeslider').waitFor();
      await page.evaluate(() => {
        ttsApi = { provider: 'minimax', model: 'speech-2.8-hd', key: 'mock-only', baseUrl: 'https://tts.invalid', emotion: 'neutral', temperature: 1.7, customField: 'keep' };
        render('settings');
      });
      await page.locator('#_setttsapi').click();
      assert.equal(await page.locator('#_tmemotion').inputValue(), 'calm');
      assert.equal(await page.locator('#_tatemp').count(), 0);
      await page.locator('._mmmodel[data-v="speech-2.8-turbo"]').click();
      await page.locator('#_tatest').click();
      await page.waitForFunction(() => !document.querySelector('#_tatest').hasAttribute('aria-busy'));
      assert.equal(requests.length, 1);
      assert.equal(requests[0].model, 'speech-2.8-turbo');
      assert.equal(requests[0].voice_setting.emotion, 'calm');
      assert.equal(requests[0].parameters, undefined);
      await page.locator('#_tatest').click();
      await page.waitForFunction(() => !document.querySelector('#_tatest').hasAttribute('aria-busy'));
      assert.equal(requests.length, 1);
      await page.locator('#_tasave').click();
      assert.deepEqual(await page.evaluate(() => [ttsApi.temperature, ttsApi.customField, ttsApi.emotion]), [1.7, 'keep', 'calm']);
      const text = '你好(laughs)，今天想把这段话完整地告诉你，请慢慢听我说完。<#0.3#>晚安。';
      await page.evaluate(text => {
        C().offlineMode = false; ttsApi.autoPlay = false;
        window.getSmartChatReply = async () => ({ text: '[语音回复] ' + text, thoughts: '' });
        saveMsgs(activeCharId, []); render('chat');
      }, text);
      await page.getByText('推进', { exact: true }).click();
      await page.waitForFunction(() => _chatRequestsInFlight.size === 0 && getMsgs().some(m => m.from === 'c'));
      assert.equal(await page.evaluate(() => getMsgs().find(m => m.from === 'c').text), '[语音] ' + text);
      assert.equal(requests.length, 1);
      await page.locator('._voicebubble').first().click();
      await page.waitForFunction(() => !document.querySelector('._voicebubble')._isLoading);
      assert.equal(requests.length, 2);
      assert.equal(requests[1].text, text);
      await page.evaluate(() => _toggleVoiceTrans(document.querySelector('._voicebubble')));
      assert.equal(await page.locator('._vtrans').textContent(), text.replace('(laughs)', '').replace('<#0.3#>', ''));
      await page.close();
    }
    console.log('PASS: mobile and desktop settings, model preview cache, legacy fields, full voice parsing, manual synthesis, clean transcript; external network blocked');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
