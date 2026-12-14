const test=require('node:test'),assert=require('node:assert/strict');
const {loadPage,skip}=require('./chat-page-fixture');

test('场景生图支持上传本地参考图、预览与移除',{skip,timeout:80000},async t=>{
  const errors=[],w=loadPage(errors),ev=x=>w.eval(x),d=w.document,$=s=>d.querySelector(s);t.after(()=>w.close());
  const until=async f=>{const end=Date.now()+35000;while(!f()){if(errors.length)throw errors[0];if(Date.now()>end)throw new Error('timeout');await new Promise(r=>setTimeout(r,15));}};
  await until(()=>ev('typeof _appBootstrapReady!=="undefined"&&_appBootstrapReady'));
  // jsdom 没有实现 createObjectURL，imgDB.load 依赖它
  ev("URL.createObjectURL=()=>'blob:test-'+Math.random().toString(36).slice(2);URL.revokeObjectURL=()=>{};");
  ev("imgApi={id:'i',provider:'openai',key:'k',baseUrl:'https://x.invalid/v1',model:'gpt-image-1',size:'1024x1024'};activeCharId=(charList[0]||{}).id;store.set('galleryRefId','');render('gallery');");

  // 参考图提供四个选项：不用 / 角色 / 我 / 上传图片
  const modes=[...d.querySelectorAll('._grefopt')].map(el=>el.dataset.m);
  assert.deepEqual(modes,['none','char','persona','upload']);
  assert.ok($('#_greffile'),'file input exists');
  assert.ok($('#_grefpreview'),'preview exists');
  assert.equal($('#_grefpreview').style.display,'none');

  // 用假的上传函数避免 jsdom 的 canvas 解码限制
  ev("saveRefImageFile=async()=>{await imgDB.save('img_galleryref',new Blob(['x'],{type:'image/png'}));return 'img_galleryref'};");
  await ev(`(async()=>{
    const inp=document.querySelector('#_greffile');
    const f=new File([new Blob(['hello'],{type:'image/png'})],'ref.png',{type:'image/png'});
    Object.defineProperty(inp,'files',{value:[f],configurable:true});
    inp.dispatchEvent(new Event('change'));
  })()`);
  await until(()=>ev("store.get('galleryRefId','')")==='img_galleryref');

  assert.equal(ev("store.get('galleryRefId','')"),'img_galleryref','stored in save slot');
  assert.equal(ev("[...document.querySelectorAll('._grefopt')].find(e=>e.style.border.includes('1.5px'))?.dataset.m"),'upload','upload option selected');
  await until(()=>$('#_grefpreview').style.display==='flex');
  assert.match($('#_grefimg').getAttribute('src')||'',/^blob:test-/);

  // 切换角色后重新渲染仍保留上传的参考图
  ev("render('gallery')");
  await new Promise(r=>setTimeout(r,200));
  assert.equal(ev("[...document.querySelectorAll('._grefopt')].find(e=>e.style.border.includes('1.5px'))?.dataset.m"),'upload');

  // 移除后清空存储并回退到无参考图
  $('#_grefclear').click();
  await until(()=>ev("store.get('galleryRefId','')")==='');
  assert.equal($('#_grefpreview').style.display,'none','preview hidden after removal');
  assert.notEqual(ev("[...document.querySelectorAll('._grefopt')].find(e=>e.style.border.includes('1.5px'))?.dataset.m"),'upload');
  assert.deepEqual(errors,[]);
});
