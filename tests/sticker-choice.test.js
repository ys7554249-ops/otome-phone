const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {loadPage,skip}=require('./chat-page-fixture');
const ctx=vm.createContext({URL});
for(const name of ['sticker-art.js','sticker-import.js','sticker-library.js']){
  ctx.window=ctx;vm.runInContext(fs.readFileSync(path.join(__dirname,'..',name),'utf8'),ctx);
}
const lib=ctx.StickerLibrary;
const pink='蜜桃软兔·抱抱',blue='蓝莓团子·加油',tag=k=>`[sticker:${k}]`;
const row=(from,text,turn)=>({from,text,replyTurnId:turn,mode:'online'});
const saved=[row('u','今天有点难过'),row('c',tag(pink),'a')];

test('role context gives the model real sticker names and recent context without keyword recommendations',()=>{
  const prompt=lib.roleContext([],saved,'我到了');
  assert.match(prompt,/私聊贴纸 · 角色自行表达/);
  assert.match(prompt,/自己决定要不要发贴纸、发哪张/);
  assert.match(prompt,/对方没有开口要也可以自然地发/);
  assert.match(prompt,/只想看贴纸时可以只发贴纸/);
  assert.match(prompt,/可用贴纸名称/);
  assert.match(prompt,new RegExp(pink));
  assert.doesNotMatch(prompt,/对方点名|推荐发送|鼓励|安慰（|抱抱（/);
  assert.ok(prompt.includes('你在这段私聊最近发过：'+JSON.stringify([pink])));
  for(const text of ['你怎么又发'+pink,'别再发'+pink+'了','不开心','开心','再发刚才那张']){
    assert.equal(lib.roleContext([],saved,text),prompt);
  }
  const old=saved.concat(['b','c','d'].map(id=>row('c','接着说',id)),row('u',tag(blue)));
  assert.doesNotMatch(lib.roleContext([],old),/你在这段私聊最近发过/);
});

test('the catalog identifies custom images by name without exposing URLs or inventing actions',()=>{
  const custom=Array.from({length:500},(_,i)=>({meaning:`图${i}号`,url:`https://test.invalid/pic(${i}).gif`}));
  const prior=lib.code(custom[488]);
  const prompt=lib.roleContext(custom,[row('c',prior,'previous')],'不要再发图499号');
  const keys=JSON.parse(prompt.split('可用贴纸名称：')[1].split('\n')[0]);
  assert.ok(keys.length<=64 && keys.includes('图488号') && keys.includes('图499号'));
  assert.doesNotMatch(prompt,/data:image|https?:\/\/|对方点名|本轮可考虑/);
  assert.deepEqual([...lib.replyParts(custom,'收到')],['收到']);
  assert.deepEqual([...lib.replyParts(custom,tag('图488号'))],[prior]);
});

test('sticker understanding uses visible evidence and does not infer appearance from names',()=>{
  for(const character of [undefined,{stickerBook:{text:'按角色性格自由使用表情，可以连续发多张。'}}]){
    const prompt=lib.roleContext([],saved,'你发的这张表情长什么样？',character);
    assert.match(prompt,/你发过的贴纸也是你的聊天内容/);
    assert.match(prompt,/结合发送记录和上下文记住自己用它表达了什么/);
    assert.match(prompt,/图名和组名用于识别、选择贴纸，不能据此推断画面/);
    assert.match(prompt,/收到可读取的实际图片时，以图片内容为准/);
    assert.match(prompt,/只有名称时，按已知含义和对话回应，不编造外观细节/);
    assert.match(prompt,/对方描述或纠正表情内容时/);
    assert.match(prompt,/发送贴纸时只写标记/);
  }
  assert.equal(lib.roleContext([],saved,'你发的这张表情长什么样？',{stickerBook:{enabled:false}}),'');
});

test('streaming preview hides complete and partial internal sticker actions',()=>{
  for(const action of [tag(pink),`[STICKER：${blue}]`,'[状态:等车|心情:期待|心声:想见你]']){
    for(let i=1;i<=action.length;i++){
      assert.equal(lib.preview('等你\n'+action.slice(0,i)),'等你\n');
    }
  }
  assert.equal(lib.preview(`之前${tag(pink)}之后`),'之前之后');
  assert.equal(lib.preview('[图片] 海边的日落'),'[图片] 海边的日落');
  assert.equal(lib.preview('在[studio]等你'),'在[studio]等你');
});

test('render parser preserves exactly the model-selected action and never invents a line',()=>{
  assert.equal(JSON.stringify(lib.replyParts([],tag(pink))),JSON.stringify([tag(pink)]));
  assert.equal(JSON.stringify(lib.replyParts([],`我在听\n${tag(blue)}`)),JSON.stringify(['我在听',tag(blue)]));
  assert.equal(JSON.stringify(lib.replyParts([], '好，不发了。')),JSON.stringify(['好，不发了。']));
  assert.equal(JSON.stringify(lib.replyParts([],`好\n${tag('不存在的表情')}`)),JSON.stringify(['好','〔表情不可用〕']));
  assert.equal(lib.lookup([],pink).meaning,'抱抱');
});

test('private chat sends live mood and history; saved bubbles preserve only the role response', {skip,timeout:60000},async t=>{
  const errors=[],w=loadPage(errors);t.after(()=>w.close());const d=w.document,ev=c=>w.eval(c);
  const until=async f=>{const end=Date.now()+14000;while(!f()){if(errors.length)throw errors[0];if(Date.now()>end)assert.fail('page timed out');await new Promise(r=>setTimeout(r,16));}};
  await until(()=>ev('typeof _appBootstrapReady!=="undefined"&&_appBootstrapReady'));
  ev(`charList=['x','y'].map(id=>({id,name:id,bindPersonaId:activePersonaId,styleBookIds:[],worldBookIds:[],offlineMode:false}));charList[0].mood='刚下班有点疲惫，也有些期待';activeCharId='x';saveCharList();apiList=[{id:'m',key:'offline',model:'test'}];activeApiId='m';embApi={};imgApi={};ttsApi={};for(const k of ['streamDisplay','autoImageEnabled','autoVoiceEnabled','autoBgMsgEnabled'])store.set(k,false);saveMsgs('x',[]);saveMsgs('y',[]);render('chat');`);
  const responses=[
    `${tag(pink)}\n[状态:聊天|心情:期待|心声:看到他到了，我挺开心]`,
    `好，不发了。\n[状态:聊天|心情:安心|心声:不想让他觉得我没听进去]`,
    `别紧张，我相信你。\n${tag(blue)}\n[状态:聊天|心情:认真|心声:希望他顺利]`,
    `嗯，我听你的。\n[状态:聊天|心情:平静|心声:这次先不发表情]`,
    `${tag(blue)}\n[状态:聊天|心情:开心|心声:只想给他打气]`,
    `${tag(blue)}\n[状态:聊天|心情:期待|心声:今天的好消息也想和你分享]`,
  ];
  const requests=[],frames=[];let calls=0;
  ev(`store.set('streamDisplay',true)`);
  w.callLLM=async opt=>{
    requests.push(opt);
    const text=responses[calls++];
    if(opt.onChunk)for(let i=1;i<=text.length;i++){
      opt.onChunk(text.slice(0,i));
      frames.push(d.querySelector('#_typing')?.textContent||'');
    }
    return {ok:true,text};
  };
  async function send(ask){
    const start=w.getMsgs().length,n=calls;d.querySelector('#_ci').value=ask;d.querySelector('#_cadd').click();d.querySelector('#_creply').click();
    await until(()=>calls>n&&!ev('_chatRequestsInFlight.size'));assert.equal(calls,n+1);
    const replies=Array.from(w.getMsgs().slice(start)).filter(m=>m.from==='c');
    assert.ok(replies.length>0);
    assert.equal(replies.at(-1).thoughts,responses[n].match(/心声:([^\]]+)/)[1]);
    assert.equal(w.C().mood,responses[n].match(/心情:([^|]+)/)[1]);
    const chosen=replies.filter(m=>m.text.startsWith('[sticker:')).map(m=>lib.lookup([],m.text.slice(9,-1)).url);
    const shown=[...d.querySelectorAll('#_msglist ._msgrow')].filter(r=>Number(r.dataset.idx)>=start)
      .flatMap(r=>[...r.querySelectorAll('.ot-sticker-bubble')].map(im=>im.getAttribute('src')));
    assert.equal(chosen.length,shown.length);
    assert.ok(chosen.every((url,i)=>url===shown[i]));
    return replies.map(m=>m.text);
  }
  assert.deepEqual(await send('我到了'),[tag(pink)]);
  assert.deepEqual(await send('别再发蜜桃软兔·抱抱了'),['好，不发了。']);
  assert.deepEqual(await send('明天面试有点紧张'),['别紧张，我相信你。',tag(blue)]);
  assert.deepEqual(await send('这次只回文字，不要发表情'),['嗯，我听你的。']);
  assert.deepEqual(await send('只发一张表情，不要说话'),[tag(blue)]);
  assert.equal(calls,5);
  assert.match(requests[0].system,/心情：刚下班有点疲惫，也有些期待/);
  assert.match(requests[0].system,/私聊贴纸 · 角色自行表达/);
  assert.match(requests[0].system,new RegExp(pink));
  assert.doesNotMatch(requests[0].system,/对方点名：|你应该发送|推荐发送/);
  assert.match(JSON.stringify(requests[1].messages),/我到了/);
  assert.match(requests[1].system,/心情：期待/);
  assert.match(JSON.stringify(requests[1].messages),new RegExp(pink));
  assert.doesNotMatch(requests[3].system,/只回文字.*可用贴纸名称/);

  ev(`activeCharId='y';charList[1].mood='刚收到一份好消息';saveCharList();render('chat');`);
  assert.deepEqual(await send('我到了'),[tag(blue)]);
  assert.match(requests[5].system,/心情：刚收到一份好消息/);
  assert.equal(calls,6);
  assert.doesNotMatch(requests[5].system,/你在这段私聊最近发过|疲惫/);
  assert.doesNotMatch(JSON.stringify(requests[5].messages),/面试|别再发/);
  responses.push('到哪一层了？\n[状态:等电梯|心情:着急|心声:怕错过你]');
  assert.deepEqual(await send('我到了'),['到哪一层了？']);
  assert.match(requests[6].system,/心情：期待/);
  assert.ok(frames.some(text=>text.includes('到哪一层了？')));
  assert.ok(frames.every(text=>!text.includes('[')&&!text.includes('心声:')));
  for(const packet of requests){
    assert.doesNotMatch(packet.system,/只发一条的回复|必须连发2-8|本轮可考虑|对方点名：/);
    assert.doesNotMatch(JSON.stringify(packet.messages),/可用贴纸名称：|角色当前状态·内部参考/);
  }
  const before=w.getMsgs().length;
  responses.push(`${tag(pink)}\n[状态:等电梯|心情:放松|心声:见到了]`,
    `${tag(blue)}\n[状态:等电梯|心情:松了口气|心声:见到了]`);
  d.querySelector('#_creply').click();
  await until(()=>calls===8&&!ev('_chatRequestsInFlight.size'));
  assert.match(requests[7].system,/系统续写指令/);
  assert.equal(requests[7].messages.at(-1).role,'user');
  assert.match(requests[7].messages.at(-1).content,/^【系统续写指令】/);
  assert.equal(w.getMsgs().at(-1).text,tag(pink));
  d.querySelector(`._regen[data-idx="${before}"]`).click();
  await until(()=>calls===9&&!ev('_chatRequestsInFlight.size'));
  assert.match(requests[8].system,/心情：着急/);
  assert.equal(w.getMsgs().length,before+1);
  assert.equal(w.getMsgs().at(-1).text,tag(blue));
  assert.deepEqual(errors,[]);
});
