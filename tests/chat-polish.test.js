const assert=require('node:assert/strict');
const test=require('node:test');
const {loadPage,skip}=require('./chat-page-fixture');

test('chat spacing and composer feedback apply in the rendered chat page',{skip,timeout:30000},async t=>{
  const errors=[],w=loadPage(errors),d=w.document;t.after(()=>w.close());
  const until=async f=>{const end=Date.now()+12000;while(!f()){if(errors.length)throw errors[0];if(Date.now()>end)assert.fail('chat did not initialize');await new Promise(r=>setTimeout(r,15));}};
  await until(()=>w.eval('typeof _appBootstrapReady!=="undefined"&&_appBootstrapReady'));
  w.eval(`charList=[{id:'polish',name:'样式测试',bindPersonaId:activePersonaId,styleBookIds:[],worldBookIds:[],offlineMode:false}];activeCharId='polish';saveCharList();render('chat')`);
  const list=d.querySelector('#_msglist'),input=d.querySelector('#_ci'),reply=d.querySelector('#_creply');
  assert.ok(list&&input&&reply);
  assert.equal(w.getComputedStyle(list).gap,'10px');
  assert.equal(w.getComputedStyle(list).paddingTop,'12px');
  input.focus();
  assert.equal(d.activeElement,input);
  const focused=w.getComputedStyle(input);
  assert.equal(focused.minWidth,'0');
  assert.equal(focused.minHeight,w.getComputedStyle(reply).height);
  assert.ok(focused.boxShadow.includes('3px'));
  assert.deepEqual(errors,[]);
});
