const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const payloads = [];
    let response = '早上好\n早餐想吃什么\n[剧情时间:08:00][时间依据:当前场景是早上八点]';
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://chat.invalid/')) {
        payloads.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: response } }] }) });
      }
      return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    await page.clock.setFixedTime(new Date('2026-12-10T23:30:00'));
    const doc = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    assert.equal(await doc.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = [{ id: 'mock', provider: 'openai', baseUrl: 'https://chat.invalid/v1', key: 'mock-only', model: 'mock' }];
      activeApiId = 'mock'; embApi = {};
      store.set('streamDisplay', false); store.set('autoVoiceEnabled', false);
      store.set('autoBgMsgEnabled', false);
      Object.assign(C(), {avatar:'',offlineMode:false,storyTimeline:'',personality:'普通朋友',firstMsg:'',quote:''});
      saveMsgs(C().id, []); render('chat');
    });
    async function send(text) {
      const count=payloads.length;
      await page.locator('#_ci').fill(text);
      await page.locator('#_cadd').click();
      await page.getByText('回复', {exact:true}).click();
      await page.waitForFunction(() => _chatRequestsInFlight.size===0);
      assert.equal(payloads.length,count+1);
      const prompt=JSON.stringify(payloads.at(-1));
      assert.match(prompt,/场景时间优先级/);
      assert.match(prompt,/设备时间（最低优先级兜底）.*23:30/);
      assert.doesNotMatch(prompt,/深夜→该睡了|根据这些标签里的真实时间判断/);
      return prompt;
    }
    await send('当前场景是早上八点');
    assert.equal(await page.evaluate(()=>C().storyTimeline),'08:00');
    response='接着聊\n吃什么\n[剧情时间:08:00]';
    for(let i=0;i<3;i++) assert.match(await send('继续聊早餐'),/已确认剧情时间：08:00/);
    await page.evaluate(()=>{C().offlineMode=true;render('chat');});
    response='走到早餐桌边。\n[剧情时间:第二天清晨]';
    assert.match(await send('跳到第二天清晨'),/跳到第二天清晨/);
    assert.equal(await page.evaluate(()=>C().storyTimeline),'第二天清晨');
    await page.evaluate(()=>{C().offlineMode=false;C().isTavernCard=true;render('chat');});
    response='<status>心情：平静</status>\n继续聊\n[剧情时间:第二天清晨]';
    assert.match(await send('继续'),/已确认剧情时间：第二天清晨/);
    response='好的\n[剧情时间:清除][时间依据:清除场景时间，恢复现实时间]';
    await send('清除场景时间，恢复现实时间');
    assert.equal(await page.evaluate(()=>C().storyTimeline),'');
    response='你好\n[剧情时间:午夜]';
    await send('你好');
    assert.equal(await page.evaluate(()=>C().storyTimeline),'');
    response='你好\n[剧情时间:08:00][时间依据:当前场景是早上八点]';
    await send('继续');
    assert.equal(await page.evaluate(()=>C().storyTimeline),'');
    await page.evaluate(async()=>{
      const target={...C(),id:'time-target',name:'目标角色',storyTimeline:'08:00'};
      charList.push(target);
      C().storyTimeline='其他角色午夜';
      await callAI('目标角色继续早餐',target);
      window.timeContextOnly=sysPrompt(true,target,'继续',true);
    });
    const legacy=JSON.stringify(payloads.at(-1));
    assert.match(legacy,/已确认剧情时间：08:00/);
    assert.doesNotMatch(legacy,/其他角色午夜|\[当前时间：/);
    assert.match(await page.evaluate(()=>window.timeContextOnly),/场景时间优先级/);
    console.log('PASS: real send/reply clicks, 23:30 device vs 08:00 scene, repeated turns, modes, tavern, clear, no invented freeze, callAI target and context-only priority; all external traffic blocked');
  } finally { await browser.close(); }
})().catch(error=>{ console.error(error); process.exitCode=1; });
