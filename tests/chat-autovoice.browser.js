const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    let requests = 0, release;
    let delay = false;
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (url === 'https://tts.invalid/v1/audio/speech') {
        requests++;
        if (delay) await new Promise(resolve => { release = resolve; });
        const wav = Buffer.alloc(16044);
        wav.write('RIFF'); wav.writeUInt32LE(16036, 4); wav.write('WAVEfmt ', 8);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
        wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
        wav.write('data', 36); wav.writeUInt32LE(16000, 40);
        return route.fulfill({ contentType: 'audio/wav', body: wav });
      }
      return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    await page.addInitScript(() => {
      window.testPlays = []; window.testPauses = [];
      HTMLMediaElement.prototype.play = function () {
        window.testPlays.push(this.src);
        return Promise.resolve();
      };
      HTMLMediaElement.prototype.pause = function () { window.testPauses.push(this.src); };
    });
    await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      ttsApi = { provider: 'openai', key: 'local-mock', baseUrl: 'https://tts.invalid/v1', model: 'tts-1', autoVoice: true };
      store.set('autoVoiceEnabled', true); saveTtsApi();
      Math.random = () => 0.1;
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#_homeslider').waitFor();
    assert.equal(await page.evaluate(() => ttsApi.autoVoice), true);
    assert.equal(await page.evaluate(() => chatAutoVoiceEnabled()), false);
    await page.evaluate(() => { Math.random = () => 0.1; });
    async function reply(text, offline = false) {
      await page.evaluate(({ text, offline }) => {
        C().offlineMode = offline;
        saveMsgs(activeCharId, []);
        // Mock the remote reply boundary, keeping parsing, persistence, rendering and TTS real.
        window.getSmartChatReply = async () => ({ text, thoughts: '' });
        render('chat');
      }, { text, offline });
      await page.getByText('推进', { exact: true }).click();
      await page.waitForFunction(() => _chatRequestsInFlight.size === 0 && getMsgs().some(m => m.from === 'c'));
    }
    await reply('刚忙完\n[语音回复] 今天路过那家店，想起你喜欢的蛋糕。\n有件事想跟你说\n[语音回复] 明天一起去吧，你几点有空？');
    assert.deepEqual(await page.evaluate(() => getMsgs().filter(m => m.from === 'c').map(m => m.text)), [
      '刚忙完', '有件事想跟你说', '[语音] 今天路过那家店，想起你喜欢的蛋糕。\n明天一起去吧，你几点有空？',
    ]);
    assert.equal(await page.locator('._voicebubble').count(), 1);
    assert.equal(requests, 0);
    await page.evaluate(() => { Math.random = () => 0.6; });
    await reply('第一句\n第二句\n第三句\n第四句\n第五句');
    assert.equal(await page.locator('._voicebubble').count(), 1,
      'multi-line replies preserve the previous automatic voice frequency');
    assert.deepEqual(await page.evaluate(() => getMsgs().filter(m => m.from === 'c').map(m => m.text)),
      ['第一句', '第二句', '第三句', '第四句', '[语音] 第五句']);
    await page.evaluate(() => { Math.random = () => 0.1; });
    for (const offline of [false, true]) {
      for (const text of ['[语音回复] 你好', '旁白。“你好。”']) {
        await reply(text, offline);
        assert.equal(requests, 0, 'legacy settings must not synthesize');
        assert.equal(await page.evaluate(() => testPlays.length), 0);
        await page.evaluate(() => render('chat'));
        assert.equal(requests, 0, 'rerender must remain silent');
      }
    }
    await reply('[语音回复] 手动语音');
    await page.locator('._voicebubble').first().click();
    await page.waitForFunction(() => testPlays.length === 1);
    assert.equal(requests, 1);
    await page.evaluate(() => currentTts.finish());
    await page.evaluate(() => render('settings'));
    await page.locator('#_sw_autoplay').check();
    await reply('[语音回复] 自动语音');
    await page.waitForFunction(() => testPlays.length === 2);
    assert.equal(requests, 2);
    await reply('[语音回复] 排队语音');
    await page.waitForFunction(() => audioQueue.length === 1);
    delay = true;
    await reply('[语音回复] 延迟语音');
    await page.waitForFunction(() => document.querySelector('#_msglist'));
    for (let i = 0; !release && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(release, 'delayed synthesis request reached the mock endpoint');
    await page.evaluate(() => render('settings'));
    await page.locator('#_sw_autoplay').uncheck();
    assert.equal(await page.evaluate(() => audioQueue.length), 0);
    assert.equal(await page.evaluate(() => currentTts), null);
    assert.ok(await page.evaluate(() => testPauses.length > 0));
    // Reenabling must not resurrect work started before the opt-out.
    await page.locator('#_sw_autoplay').check();
    release();
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => testPlays.length), 2);
    assert.equal(await page.evaluate(() => audioQueue.length), 0);
    await page.locator('#_sw_autoplay').uncheck();
    await reply('普通消息仍显示为语音');
    assert.ok(await page.locator('._voicebubble').count());
    assert.equal(requests, 4);
    await page.evaluate(() => render('settings'));
    await page.locator('#_sw_autoplay').check();
    await page.locator('#_sw_autovoice').uncheck();
    await reply('[语音回复] 全局关闭');
    assert.equal(requests, 4);
    await page.evaluate(() => {
      saveMsgs(activeCharId, [{ from: 'c', text: '[音乐] Test Song - Test Artist', time: '12:00',
        musicCard: { title: 'Test Song', artist: 'Test Artist', url: 'https://music.invalid/song.wav' } }]);
      render('chat');
    });
    const card = page.locator('._chatmusicplay');
    await card.click();
    assert.equal(await card.locator('._musicstatus').textContent(), '暂停');
    await page.evaluate(() => { window._mAudio.currentTime = 7; });
    await card.click();
    assert.equal(await page.evaluate(() => musicState.playing), false);
    await card.click();
    assert.equal(await page.evaluate(() => window._mAudio.currentTime), 7);
    await page.evaluate(() => { playTtsUrl('https://tts.invalid/manual.wav', 'test'); });
    const beforeResume = await page.evaluate(() => testPlays.length);
    await page.evaluate(() => currentTts.finish());
    await page.waitForFunction(count => testPlays.length === count, beforeResume + 1);
    assert.equal(await page.evaluate(() => testPlays.length), beforeResume + 1);
    await page.evaluate(() => { window.testVoiceFinish = null; playTtsUrl('https://tts.invalid/manual.wav', 'test'); });
    await page.waitForFunction(() => window.isAudioPlaying && currentTts !== null);
    await page.evaluate(() => { window.testVoiceFinish = currentTts.finish; });
    await card.click();
    const beforeStop = await page.evaluate(() => testPlays.length);
    await page.evaluate(() => window.testVoiceFinish());
    await page.waitForFunction(() => currentTts === null && !window.isAudioPlaying);
    assert.equal(await page.evaluate(() => testPlays.length), beforeStop);
    await card.click();
    const beforeEnd = await page.evaluate(() => testPlays.length);
    await page.evaluate(() => window._mAudio.dispatchEvent(new Event('ended')));
    assert.equal(await page.evaluate(() => musicState.playing), false);
    assert.equal(await page.evaluate(() => testPlays.length), beforeEnd);
    assert.equal(await card.locator('._musicstatus').textContent(), '播放');
    console.log('PASS: music card pause/resume, voice interruption, manual pause and single playback');
    console.log('PASS: real chat reply, parser, rendering, manual click, genTTS, queue, settings opt-in and async opt-out');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
