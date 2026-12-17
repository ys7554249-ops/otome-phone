const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  const captures = [];
  let rejectContext=false;
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith('https://fixture.invalid/')) {
        captures.push(route.request().postDataJSON());
        if(rejectContext)return route.fulfill({status:400,json:{error:{code:'context_length_exceeded',message:'maximum context length exceeded'}}});
        return route.fulfill({ json: { choices: [{ message: { content: '他收起工具，走到门外。' }, finish_reason: 'stop' }] } });
      }
      return url.startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    const response = await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(() => {
      apiList = [{ id:'fixture', provider:'openai', baseUrl:'https://fixture.invalid/v1', key:'fixture-only', model:'fixture' }];
      activeApiId='fixture'; embApi={}; ttsApi={};
      store.set('streamDisplay',false); store.set('autoVoiceEnabled',false); store.set('autoBgMsgEnabled',false);
      store.set('context-sentinel','preserved');
    });
    async function seed({ offline=true, long=false, status=false }={}) {
      await page.evaluate(({offline,long,status}) => {
        Object.assign(C(), {offlineMode:offline,firstMsg:'',quote:'',worldBookIds:['always','trigger','disabled','future'],styleBookIds:[]});
        worldBooks=[
          {id:'always',content:'WB_ALWAYS：店铺只卖茶。',enabled:true},
          {id:'trigger',content:'WB_TRIGGER：青石镇禁止重复仪式。',enabled:true,triggers:'青石镇'},
          {id:'disabled',content:'WB_DISABLED',enabled:false},
          {id:'unbound',content:'WB_UNBOUND',enabled:true},
          {id:'future',content:'WB_FUTURE',enabled:true,triggers:'未来暗号'}
        ];
        store.set('maxHistoryCount',100);
        const mem=getCharMemory(C().id); mem.summary='';mem.keyEvents=[];mem.memoryTable={};
        const fact='FACT_DONE：刚刚已经剃完头，头发已全部剃掉。';
        store.set('msgs_other_g0',[{from:'c',text:'OTHER_CHARACTER'}]);
        store.set('msgs_'+C().id+'_g99',[{from:'c',text:'OTHER_BRANCH'}]);
        saveMsgs(C().id,[{from:'u',text:'EARLIEST_FACT 到镇上了',replied:true,mode:'online'},
          {from:'c',text:'这里是青石镇',mode:'offline',thoughts:'PRIVATE_THOUGHT',_chatState:{hidden:'PRIVATE_METADATA'}},
          {from:'c',text:status?`平静地站着。<status>${fact}</status>`:fact,mode:'offline'},
          ...(long?Array.from({length:510},(_,i)=>({from:i%2?'c':'u',text:`FACT_${i}：`+'沿街缓步行走。'.repeat(30),replied:true,mode:'offline'})):[])]);
        saveCharList();render('chat');
      }, {offline,long,status});
    }
    async function reply(text) {
      if(text){await page.locator('#_ci').fill(text);await page.locator('#_cadd').click();}
      const count=captures.length;
      await page.locator('#_creply').click();
      await page.waitForFunction(()=>_chatRequestsInFlight.size===0);
      assert.equal(captures.length,count+1);
      return JSON.stringify(captures.at(-1));
    }
    await seed();
    let body=await reply('接下来去喝茶');
    assert.match(body,/FACT_DONE/);assert.match(body,/WB_ALWAYS/);assert.match(body,/WB_TRIGGER/);
    assert.doesNotMatch(body,/WB_DISABLED|WB_UNBOUND|OTHER_CHARACTER|OTHER_BRANCH|PRIVATE_THOUGHT|PRIVATE_METADATA/);
    body=await reply();assert.match(body,/FACT_DONE/);assert.match(body,/WB_TRIGGER/);
    await seed({offline:false,long:true});
    body=await reply('去喝茶');assert.doesNotMatch(body,/FACT_DONE/);
    await seed({long:true});
    body=await reply('去喝茶');assert.match(body,/FACT_DONE/);assert.match(body,/EARLIEST_FACT/);assert.match(body,/FACT_255/);assert.match(body,/FACT_509/);
    body=await reply();assert.match(body,/EARLIEST_FACT/);assert.match(body,/FACT_255/);assert.match(body,/FACT_509/);
    await seed({status:true});
    body=await reply('去喝茶');assert.match(body,/FACT_DONE/);
    await seed({long:true,status:true});
    await reply('去喝茶');
    await page.evaluate(()=>{const a=getMsgs();a.push({from:'u',text:'未来暗号',replied:false,mode:'offline'});saveMsgs(C().id,a);render('chat');});
    const count=captures.length;
    await page.locator('._regen').last().click();
    await page.waitForFunction(()=>_chatRequestsInFlight.size===0);
    assert.equal(captures.length,count+1);
    body=JSON.stringify(captures.at(-1));
    assert.match(body,/FACT_DONE/);
    assert.match(body,/EARLIEST_FACT/);assert.match(body,/FACT_255/);assert.match(body,/FACT_509/);
    assert.doesNotMatch(body,/WB_FUTURE|未来暗号/,'regeneration must exclude future pending messages');
    const before=await page.evaluate(()=>getMsgs().map(m=>m.text));
    rejectContext=true;
    body=await reply('超限测试');
    assert.match(body,/EARLIEST_FACT/);
    assert.match(await page.locator('body').innerText(),/完整历史超出服务商上下文/);
    const after=await page.evaluate(()=>getMsgs().map(m=>m.text));
    for(const text of before)assert.ok(after.includes(text));
    assert.ok(after.includes('超限测试'));
    assert.equal(await page.evaluate(()=>store.get('context-sentinel')),'preserved');
    console.log('PASS: 513-message history reply/advance/regenerate, earliest/middle/latest/status facts, branch/privacy isolation, character-triggered books, online limits, context error without retry or record loss');
  } finally {
    fs.writeFileSync('/tmp/opencode/offline-context-requests.json',JSON.stringify(captures,null,2));
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
