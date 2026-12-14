const test=require('node:test'),assert=require('node:assert/strict');
const {loadPage,skip}=require('./chat-page-fixture');
test('内置表情书：世界书与聊天入口、隐藏和恢复、真实输出兼容',{skip,timeout:80000},async t=>{
 const errors=[],w=loadPage(errors),ev=x=>w.eval(x),d=w.document,$=s=>d.querySelector(s);t.after(()=>w.close());
 const until=async f=>{const end=Date.now()+35000;while(!f()){if(errors.length)throw errors[0];if(Date.now()>end)throw Error('timeout');await new Promise(r=>setTimeout(r,15));}};
 await until(()=>ev('typeof _appBootstrapReady!=="undefined"&&_appBootstrapReady'));
 ev(`charList=['A','B'].map(id=>({id,name:id,bindPersonaId:activePersonaId,styleBookIds:[],worldBookIds:[],offlineMode:false,isTavernCard:id==='B'}));activeCharId='A';saveCharList();apiList=[{id:'m',key:'offline',model:'test'}];activeApiId='m';embApi={};imgApi={};ttsApi={};worldBooks=[];styleBooks=[];stickers=[];for(const k of ['streamDisplay','autoImageEnabled','autoVoiceEnabled','autoBgMsgEnabled'])store.set(k,false);render('worldbooks');`);
 const click=s=>{assert.ok($(s),s);$(s).click()};
 click('.ot-book-link');click('.ot-book-panel .ot-book-link');assert.ok($('.ot-book-toggle').checked);
 $('.ot-book-text').value='用小狐狸表达害羞';click('.ot-book-save');assert.equal(ev('store.get("charList")[0].stickerBook.text'),'用小狐狸表达害羞');
 const payload=[];let reply='你好';w.callLLM=async opt=>{payload.push(opt);return {ok:true,text:reply}};
 async function packet(c){await w.getSmartChatReply('我到了',c);return payload.at(-1).system;}
 const a=w.C(),b=ev('charList[1]');let p=await packet(a);
 assert.equal(p.split('【内置表情包世界书】').length,2);assert.ok(p.includes('用小狐狸表达害羞')&&p.includes('可用贴纸名称：'));
 assert.match(p,/图名和组名用于识别、选择贴纸，不能据此推断画面/);
 p=await packet(b);assert.ok(!p.includes('用小狐狸')&&p.includes('【内置表情包世界书】'));
 assert.match(p,/收到可读取的实际图片时，以图片内容为准/);
 ev(`worldBooks=[{id:'x',enabled:true,title:'旧书',content:'旧书保留'}];C().worldBookIds=['x'];render('chat')`);
 click('#_chatmenu');click('#_mm_world_hd');click('#_mm_world_bd .ot-book-link');click('.ot-book-toggle');click('.ot-book-save');
 p=await packet(a);assert.ok(!p.includes('可用贴纸名称')&&!p.includes('用小狐狸')&&p.includes('旧书保留'));
 assert.doesNotMatch(p,/图名和组名用于识别、选择贴纸/);
 assert.equal(a.stickerBook.text,'用小狐狸表达害羞');assert.equal(ev('worldBooks.length'),1);
 ev(`render('charedit')`);click('.ot-book-link');click('.ot-book-reset');click('.ot-book-save');assert.equal(a.stickerBook,undefined);
 assert.ok((await packet(a)).includes('【内置表情包世界书】'));
 a.offlineMode=true;assert.ok(!(await packet(a)).includes('【内置表情包世界书】'));a.offlineMode=false;
 for(const [raw,target] of [['[sticker:好耶]','蜜桃软兔·好耶'],['<bqb>好耶</bqb>','蜜桃软兔·好耶'],['[发了一个表情包：蓝莓团子·抱抱]','蓝莓团子·抱抱'],['[sticker:抱抱]',null],['别再发抱抱了',null]]){
   reply=raw;const n=payload.length;w.saveMsgs('A',[{from:'u',text:'我到了',replied:false}]);w.render('chat');click('#_creply');await until(()=>payload.length>n&&!ev('_chatRequestsInFlight.size'));
   assert.equal(payload.length,n+1);const last=w.getMsgs('A').at(-1).text;
   assert.equal(last,target?`[sticker:${target}]`:raw.startsWith('[')?'〔表情不可用〕':raw);
   assert.equal(d.querySelectorAll('#_msglist .ot-sticker-bubble').length,target?1:0);
 }
 assert.deepEqual(errors,[]);
});
