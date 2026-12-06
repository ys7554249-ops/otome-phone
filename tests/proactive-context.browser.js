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
    let response = { shouldSend: true, messages: ['先聊之前的安排', '时间还照旧吗？'] };
    await page.route('**/*', route => {
      if (route.request().url().startsWith('https://chat.invalid/')) {
        payloads.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: typeof response === 'string' ? response : JSON.stringify(response) } }] }) });
      }
      return route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    const document = await page.goto('http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    assert.equal(await document.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = [{ id: 'mock', provider: 'openai', baseUrl: 'https://chat.invalid/v1', key: 'mock-only', model: 'mock' }];
      activeApiId = 'mock';
      store.set('streamDisplay', false);
      store.set('autoBgMsgEnabled', true);
      store.set('autoVoiceEnabled', false);
      embApi = {};
      worldBooks.push({ id: 'test-world', enabled: true, content: '世界事实：住在灯塔', triggers: '' });
      styleBooks.push({ id: 'test-style', enabled: true, content: '文风：直接简洁', scope: 'all' });
      C().worldBookIds = ['test-world']; C().styleBookIds = ['test-style'];
      C().avatar = '';
      P().name = '测试马甲'; P().identity = '公开身份';
      getCharMemory(C().id).summary = '长期记忆：一起修过灯塔';
      charList.push({id:'private-other',name:'其他角色',bindPersonaId:'another-persona',personality:'隔离人格秘密'});
      saveMsgs('private-other',[{from:'u',text:'其他私聊秘密',ts:1}]);
    });
    for (const relation of ['', '陌生人', '非恋爱助手', '普通朋友', '明确恋人', '占有型恋人']) {
      await page.evaluate(async relation => {
        const c = C(); c.relation = relation;
        c.personality = '完整人格'.repeat(70) + '尾部关键：尊重当前关系。' + relation;
        saveMsgs(c.id, [{ from: 'u', text: '旧待回复', ts: 1 }]);
        store.set('autoMessageAttempt:' + c.id, 0);
        await _runAutoMessage(c.id, (r, valid) => triggerCharCheckup(c.id, r, valid));
      }, relation);
      const sent = payloads.at(-1).messages[0].content;
      assert.match(sent, /尾部关键/);
      assert.match(sent, /世界事实：住在灯塔/);
      assert.match(sent, /文风：直接简洁/);
      assert.match(sent, /测试马甲/);
      assert.match(sent, /一起修过灯塔/);
      assert.doesNotMatch(sent, /隔离人格秘密|其他私聊秘密/);
      assert.match(sent, /shouldSend/);
      assert.doesNotMatch(sent, /必须连发2-8条|偷偷越权调取|强烈的反差和吃醋/);
      if (!relation) assert.match(sent, /关系：未知\/尚未建立/);
      else assert.ok(sent.includes('关系：' + relation));
    }
    response = '我刚才问的是安排，先说清楚这件事。';
    await page.evaluate(() => {
      const list = getMsgs();
      list.push({ from: 'u', text: '你居然有那种想法', ts: Date.now() });
      saveMsgs(activeCharId, list);
      render('chat');
    });
    await page.getByText('回复', { exact: true }).click();
    await page.waitForFunction(() => _chatRequestsInFlight.size === 0);
    const follow = payloads.at(-1).messages;
    assert.equal(follow[1].content, '旧待回复');
    assert.equal(follow[2].content, '先聊之前的安排');
    assert.equal(follow[3].content, '时间还照旧吗？');
    assert.match(follow.at(-1).content, /^你居然有那种想法/);
    assert.match(follow.at(-1).content, /先聊之前的安排\n时间还照旧吗？/);
    assert.equal(follow.filter(m => m.role === 'user' && m.content.includes('你居然有那种想法')).length, 1);
    console.log('PASS: 6 relationship generation payloads; real reply click; interleaved history; grouped continuity; served HTML matches');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
