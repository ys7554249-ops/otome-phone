const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {loadPage,skip}=require('./chat-page-fixture');
const ctx=vm.createContext({URL});
for(const name of ['sticker-art.js','sticker-import.js','sticker-library.js']){
  ctx.window=ctx;vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name),'utf8'),ctx);
}
const lib=ctx.StickerLibrary;
const pink='蜜桃软兔·抱抱',blue='蓝莓团子·抱抱',tag=k=>`[sticker:${k}]`;
const row=(from,text,turn)=>({from,text,replyTurnId:turn,mode:'online'});
const saved=[row('u','我有点难过'),row('c',tag(pink),'a')];
const pick=(ask,hist=saved,list=[])=>lib.forReply(list,{history:hist,userText:ask});

test('recent role images and their same-name pack variants are suppressed; user picks are untouched',()=>{
  for(const name of [pink,blue,'抱抱'])assert.equal(pick('听我说').apply('我在听\n'+tag(name)),'我在听');
  assert.equal(pick('听我说',[row('u',tag(pink))]).apply('听着呢'+tag(pink)),'听着呢'+tag(pink));
  assert.equal(pick('新对话',[]).apply(tag(pink)),tag(pink));
  assert.equal(lib.code(lib.lookup([],pink)),tag(pink));
  assert.equal(pick('好',saved.concat(['b','c','d'].map(id=>row('c','继续聊',id)))).apply(tag(pink)),tag(pink));
});
test('named packs, explicit repeat, and text-only requests take precedence',()=>{
  assert.equal(pick('把刚才那张再发一遍').apply('给你\n'+tag(blue)),'给你\n'+tag(pink));
  assert.equal(pick('给我发蓝莓团子·抱抱这个表情').apply(tag(pink)),tag(blue));
  assert.equal(pick('这次只回文字').apply('我在\n'+tag(blue)),'我在');
  assert.equal(pick('别再发刚才那张表情').apply('好\n'+tag(pink)),'好');
  assert.ok(!pick('只回文字').apply(tag(pink)).includes('[sticker:'));
  assert.ok(!pick('再发一下刚才那张照片').apply('照片晚点发').includes('[sticker:'));
});
test('context cues prioritize apologies or encouragement, never transmit artwork or force an unsolicited sticker',()=>{
  const apology=pick('你该给我道歉');assert.match(apology.menu.split('可选名称：')[0],/蓝莓团子·对不起/);
  assert.equal(apology.apply('我错了'), '我错了');
  assert.equal(apology.apply('我错了\n'+tag('蓝莓团子·听歌')+'\n'+tag('蓝莓团子·对不起')),'我错了\n'+tag('蓝莓团子·对不起'));
  assert.match(pick('明天有面试，给我打打气').menu.split('可选名称：')[0],/加油/);
  assert.doesNotMatch(apology.menu,/data:image|https?:\/\//);
  const raw={meaning:'递纸巾',group:'小兔',url:'https://test.invalid/pic(2).gif'};
  const recent=[row('c',lib.code(raw),'d')];assert.equal(pick('听我说',recent,[raw]).apply('在听\n'+tag('递纸巾')),'在听');
  assert.equal(pick('刚才那张再发一次',recent,[raw]).apply('好的'),'好的\n'+tag('递纸巾'));
});
test('private replies count calls, retain thoughts, respect text-only, resend and do not cool down another role', {skip,timeout:60000},async t=>{
  const errors=[],w=loadPage(errors);t.after(()=>w.close());const d=w.document,ev=c=>w.eval(c);
  const until=async f=>{const end=Date.now()+14000;while(!f()){if(errors.length)throw errors[0];if(Date.now()>end)assert.fail('page timed out');await new Promise(r=>setTimeout(r,16));}};
  await until(()=>ev('typeof _appBootstrapReady!=="undefined"&&_appBootstrapReady'));
  ev(`charList=['x','y'].map(id=>({id,name:id,bindPersonaId:activePersonaId,styleBookIds:[],worldBookIds:[],offlineMode:false}));activeCharId='x';saveCharList();apiList=[{id:'m',key:'offline',model:'test'}];activeApiId='m';embApi={};imgApi={};ttsApi={};for(const k of ['streamDisplay','autoImageEnabled','autoVoiceEnabled','autoBgMsgEnabled'])store.set(k,false);saveMsgs('x',[]);saveMsgs('y',[]);render('chat');`);
  let calls=0;w.callLLM=async()=>({ok:true,text:`回应${++calls}\n${tag(pink)}\n[状态:聊天|心情:平静|心声:保存的心声]`});
  async function send(ask){const start=w.getMsgs().length,n=calls;d.querySelector('#_ci').value=ask;d.querySelector('#_cadd').click();d.querySelector('#_creply').click();await until(()=>calls>n&&!ev('_chatRequestsInFlight.size'));assert.equal(calls,n+1);const replies=Array.from(w.getMsgs().slice(start)).filter(m=>m.from==='c');assert.equal(replies.at(-1).thoughts,'保存的心声');return replies.map(m=>m.text);}
  assert.deepEqual(await send('有点难过'),['回应1',tag(pink)]);
  assert.deepEqual(await send('然后呢'),['回应2']);
  assert.deepEqual(await send('再发刚才那张'),['回应3',tag(pink)]);
  assert.deepEqual(await send('不要发表情包'),['回应4']);
  ev(`activeCharId='y';saveCharList();render('chat');`);assert.deepEqual(await send('有点难过'),['回应5',tag(pink)]);
  assert.equal(calls,5);assert.deepEqual(errors,[]);
});
