const assert = require('node:assert/strict');
const test = require('node:test');
const {setTimeout: delay} = require('node:timers/promises');
const {loadPage,skip} = require('./chat-page-fixture');

test('private chat reads only stored thoughts and groups whole-reply actions', {skip,timeout:60000}, async t=>{
  const errors=[], requests=[];
  const w=loadPage(errors), doc=w.document;
  t.after(()=>w.close());
  const run=code=>w.eval(code);
  const all=selector=>Array.from(doc.querySelectorAll(selector));
  const ids=selector=>all('#_msglist '+selector).map(el=>Number(el.dataset.idx));
  async function until(fn){
    const end=Date.now()+10000;
    while(!fn()){
      if(errors.length)throw errors[0];
      if(Date.now()>end)assert.fail('chat did not finish updating');
      await delay(15);
    }
  }
  await until(()=>run('typeof _appBootstrapReady!=="undefined" && _appBootstrapReady'));
  run(`
    charList=[{id:'audit',name:'测试角色',bindPersonaId:activePersonaId,styleBookIds:[],worldBookIds:[],offlineMode:false}];
    activeCharId='audit';saveCharList();
    apiList=[{id:'mock',key:'test-only',model:'test'}];activeApiId='mock';
    ttsApi={};imgApi={};embApi={};memApi={};
    for(const k of ['streamDisplay','autoVoiceEnabled','autoImageEnabled','autoBgMsgEnabled'])store.set(k,false);
  `);
  let replyText='';
  w.callLLM=async opt=>{requests.push(opt);return {ok:true,text:replyText};};
  let generatedThoughts=0;
  w.askAI=async()=>{generatedThoughts++;return 'unexpected generated thoughts';};
  w.alert=()=>{};
  const msgs=()=>structuredClone(w.getMsgs('audit'));
  const set=items=>{w.saveMsgs('audit',items);w.render('chat');};
  const click=sel=>{const el=doc.querySelector(sel);assert.ok(el,sel);el.click();};
  const user=(text,replied=true)=>({from:'u',text,replied,mode:'online',time:'16:02'});
  const role=(text,thoughts)=>({from:'c',text,thoughts,mode:'online',time:'16:02'});
  async function ask(selector,answer){
    const n=requests.length;replyText=answer;click(selector);
    await until(()=>requests.length>n && !run('_chatRequestsInFlight.size'));
    assert.equal(requests.length,n+1);
    return requests[n];
  }

  await t.test('text, sticker and voice bubbles in an existing save open the original thought locally',async()=>{
    set([user('回我一下'),role('第一句','旧版单独补写的内容'),role('第二句'),role('[sticker:蜜桃软兔·哼]',''),role('第四句',' '),role('第五句',''),role('第六句',''),role('[语音] 明天见','明天想见你。')]);
    const before=msgs();
    for(const page of [1,2]){
      if(page===2){w.render('msglist');w.render('chat');}
      assert.deepEqual(ids('._readmind'),[7]);assert.deepEqual(ids('._regen'),[7]);
      assert.equal(all('#_msglist ._quoteact').length,7);
      for(let i=0;i<3;i++){
        click('._readmind');assert.match(doc.querySelector('#_mbody').textContent,/明天想见你。/);
        click('.modal-mask');
      }
    }
    assert.deepEqual(msgs(),before);assert.equal(generatedThoughts,0);assert.equal(requests.length,0);
  });

  await t.test('empty and stale thought entries never open a generator',async()=>{
    set([user('你好'),role('收到','  \n '),role('已到家','心声')]);
    const last=doc.querySelector('._readmind');assert.ok(last);
    const changed=msgs();changed[2].thoughts='';w.saveMsgs('audit',changed);
    last.click();assert.equal(all('.modal-mask').length,0);
    w.render('chat');assert.deepEqual(ids('._readmind'),[]);assert.deepEqual(ids('._regen'),[2]);
    assert.equal(requests.length,0);assert.equal(generatedThoughts,0);
  });

  await t.test('a missing thought stays absent after generating and reopening a real reply',async()=>{
    set([user('不带心声的回复',false)]);
    await ask('#_creply','第一句\n第二句');
    assert.deepEqual(ids('._readmind'),[]);assert.deepEqual(ids('._regen'),[2]);
    assert.equal(generatedThoughts,0);
  });

  await t.test('consecutive advances keep a separate last bubble and retry replaces only that reply',async()=>{
    set([user('问候',false)]);
    await ask('#_creply','第一轮上句\n第一轮下句\n[状态:候车|心情:平静|心声:想等你]');
    await ask('#_creply','第二轮上句\n第二轮下句\n[状态:上车|心情:开心|心声:已买好票]');
    await ask('#_creply','第三轮上句\n第三轮下句\n[状态:到站|心情:期待|心声:快见到了]');
    assert.deepEqual(ids('._readmind'),[2,4,6]);assert.deepEqual(ids('._regen'),[2,4,6]);
    const old=msgs(),lastState=w.C().status;
    const request=await ask('._regen[data-idx="4"]','重说的第一句\n重说的最后一句\n[状态:坐下|心情:开心|心声:我有点期待]');
    assert.ok(request.system.includes('系统续写指令'));
    assert.equal(request.messages.at(-1).role,'user');
    assert.match(request.messages.at(-1).content,/^【系统续写指令】/);
    assert.ok(!JSON.stringify(request.messages).includes('第三轮'));
    const next=msgs();assert.deepEqual(next.slice(0,3),old.slice(0,3));assert.deepEqual(next.slice(5).map(m=>m.text),old.slice(5).map(m=>m.text));
    assert.deepEqual(next.slice(3,5).map(m=>m.text),['重说的第一句','重说的最后一句']);
    assert.equal(w.C().status,lastState);assert.equal(next[6]._chatState.status.before,'坐下');assert.deepEqual(ids('._regen'),[2,4,6]);
    const count=requests.length;click('._readmind[data-idx="4"]');assert.match(doc.querySelector('#_mbody').textContent,/我有点期待/);
    click('.modal-mask');assert.equal(requests.length,count);assert.equal(generatedThoughts,0);
  });

  await t.test('real legacy turn evidence survives reopening and cached intermediate thoughts stay hidden',async()=>{
    const saved=[user('出发了吗'),role('第一句','旧缓存'),role('到了','想到你了'),role('下一轮上句','另一条旧缓存'),role('下一轮末句','带了咖啡')];
    saved.forEach((m,i)=>m._memoryId='fixture'+i);
    const memory=w.getCharMemory('audit');
    memory.keyEvents.push({source:'chat',messageIds:['fixture0','fixture1','fixture2']},{source:'chat',messageIds:['fixture3','fixture4']});
    set(saved);assert.deepEqual(ids('._readmind'),[2,4]);assert.deepEqual(ids('._regen'),[2,4]);
    const count=requests.length;click('._readmind[data-idx="4"]');assert.match(doc.querySelector('#_mbody').textContent,/带了咖啡/);click('.modal-mask');
    assert.equal(msgs()[1].thoughts,'旧缓存');assert.equal(requests.length,count);assert.equal(generatedThoughts,0);
  });

  await t.test('a reply from the voice panel uses the saved photo renderer and reads its thought locally',async()=>{
    set([]);
    click('#_cfunc');click('._fp[data-fn="sendvoice"]');
    await until(()=>typeof doc.querySelector('#_voicefake')?.onclick==='function');
    doc.querySelector('#_voicetxt').value='分享一张照片吧';
    await ask('#_voicefake','给你看看\n[图片] 午后的天空\n[状态:看天空|心情:开心|心声:想和你一起看]');
    const list=msgs();assert.equal(list.length,3);assert.equal(list[2].text,'[图片] 午后的天空');
    assert.deepEqual(ids('._readmind'),[2]);assert.deepEqual(ids('._regen'),[2]);
    assert.match(doc.querySelector('._chat-photo').textContent,/图片尚未生成/);
    const n=requests.length;
    // Supply a completed image in this isolated save; do not call an image model.
    const image='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    list[2].image=image;w.saveMsgs('audit',list);w.render('msglist');w.render('chat');
    await until(()=>typeof doc.querySelector('._chat-photo img')?.onclick==='function');
    click('._chat-photo img');assert.equal(doc.querySelector('#_mbody img').src,image);click('.modal-mask');
    click('._readmind');assert.match(doc.querySelector('#_mbody').textContent,/想和你一起看/);click('.modal-mask');
    assert.equal(requests.length,n);assert.equal(generatedThoughts,0);
  });

  await t.test('a stored offline monologue remains readable alongside an attached card',async()=>{
    set([user('剧情'),{...role('角色说了一句话','本来就存在的心声'),mode:'offline'},
      {from:'c',isCard:true,_isCard:true,text:'<div>附加卡片</div>',mode:'offline'}]);
    const count=requests.length;assert.deepEqual(ids('._regen'),[1]);assert.deepEqual(ids('._readmind'),[1]);
    click('._readmind');assert.match(doc.querySelector('#_mbody').textContent,/本来就存在的心声/);click('.modal-mask');
    assert.match(doc.querySelector('._statuspanel')?.textContent||'',/本来就存在的心声/);
    assert.equal(requests.length,count);assert.equal(generatedThoughts,0);
  });

  await t.test('offline replies keep a leading inner-thought tag as 读心 and a status panel',async()=>{
    run(`C().offlineMode=true;saveCharList();`);
    set([user('见面了',false)]);
    await ask('#_creply','[状态:扶住袖口|心情:平静|心声:舍不得松开]\n他伸手扶住轮圈。');
    const last=msgs().at(-1);
    assert.equal(last.mode,'offline');
    assert.equal(last.thoughts,'舍不得松开');
    assert.doesNotMatch(last.text,/心声|扶住袖口/);
    assert.match(last.text,/他伸手扶住轮圈/);
    assert.deepEqual(ids('._readmind'),[1]);
    assert.match(doc.querySelector('._statuspanel')?.textContent||'',/舍不得松开/);
    click('._readmind');assert.match(doc.querySelector('#_mbody').textContent,/舍不得松开/);click('.modal-mask');
    assert.equal(generatedThoughts,0);
    run(`C().offlineMode=false;saveCharList();`);
  });
  assert.deepEqual(errors,[]);
});
