const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('/usr/local/lib/node_modules/playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const context=await browser.newContext({serviceWorkers:'block',viewport:{width:320,height:700}});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin==='http://decorations.test'&&['/','/skin-plum.css','/desktop-css.js','/desktop-widgets.css','/desktop-widgets.js','/desktop-studio.js','/icon-192.png','/manifest.json'].includes(url.pathname))return route.fulfill({body:fs.readFileSync(path.join(__dirname,'..',url.pathname==='/'?'index.html':url.pathname)),contentType:url.pathname==='/'?'text/html':url.pathname.endsWith('.css')?'text/css':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.png')?'image/png':'text/plain'});
      return route.abort();
    });
    const page=await context.newPage();
    await page.goto('http://decorations.test/');await page.locator('#_homeslider').waitFor();
    await page.evaluate(()=>{
      charList=[{id:'decor',name:'Cloud',avatar:'',bindPersonaId:activePersonaId,autoPlayVoice:true,contactGroupId:'keep'}];activeCharId='decor';P().name='Me';saveCharList();savePersonaList();saveMsgs('decor',[{from:'c',text:'hello',time:'12:00'},{from:'u',text:'hi',time:'12:01'}]);render('charedit');
    });
    const open=()=>page.getByRole('button',{name:'头像装扮',exact:true}).click();
    const save=async()=>{await page.getByRole('button',{name:'保存装扮',exact:true}).click();await page.getByRole('dialog',{name:'头像装扮',exact:true}).waitFor({state:'detached'});};
    const cancel=()=>page.getByRole('button',{name:'取消',exact:true}).click();
    await open();await page.getByRole('button',{name:'云朵蝴蝶结',exact:true}).click();
    assert.equal(await page.locator('[data-decoration-preview] .avatar-decorated').count(),1);
    await cancel();assert.equal(await page.evaluate(()=>C().avatarDecoration),undefined);
    await open();await page.getByRole('button',{name:'云朵蝴蝶结',exact:true}).click();
    await page.getByLabel('大小',{exact:true}).focus();await page.keyboard.press('End');
    await page.getByLabel('水平位移',{exact:true}).focus();await page.keyboard.press('Home');await save();
    assert.deepEqual(await page.evaluate(()=>C().avatarDecoration),{kind:'builtin',source:'cloud',scale:120,x:-8,y:0});
    assert.equal(await page.evaluate(()=>C().autoPlayVoice&&C().contactGroupId==='keep'),true);
    await page.evaluate(()=>render('personaedit'));await open();await page.getByRole('button',{name:'星月晚安',exact:true}).click();await save();
    assert.equal(await page.evaluate(()=>C().avatarDecoration.source), 'cloud');
    assert.equal(await page.evaluate(()=>P().avatarDecoration.source), 'moon');
    // Generate actual transparent PNG/WebP locally, with no service calls.
    const images=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=100;c.height=100;const x=c.getContext('2d');x.fillStyle='#efcadb';x.fillRect(5,5,20,20);
      const png=c.toDataURL('image/png'),webp=c.toDataURL('image/webp');x.fillRect(0,0,100,100);return {png,webp,opaque:c.toDataURL('image/png')};
    });
    const upload=async(data,type='image/png')=>page.getByLabel('上传透明挂件',{exact:true}).setInputFiles({name:type==='image/png'?'frame.png':'frame.webp',mimeType:type,buffer:Buffer.from(data.split(',')[1],'base64')});
    await open();await upload(images.png);await page.waitForFunction(()=>!document.querySelector('[data-save]').disabled);
    assert.equal(await page.locator('[data-decoration-preview] img').evaluate(el=>el.complete&&el.naturalWidth>0),true);
    const count=await page.evaluate(async()=>(await imgDB.getAll()).length);await cancel();
    assert.equal(await page.evaluate(async()=>(await imgDB.getAll()).length),count);
    assert.equal(await page.evaluate(()=>P().avatarDecoration.source),'moon');
    await open();await upload(images.webp,'image/webp');await page.waitForFunction(()=>!document.querySelector('[data-save]').disabled);await save();
    const ref=await page.evaluate(()=>P().avatarDecoration.source);assert.match(ref,/^img_/);
    await open();await upload(images.opaque);await page.getByRole('alert').filter({hasText:'透明背景'}).waitFor();
    await page.getByLabel('上传透明挂件',{exact:true}).setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('broken')});
    await page.getByRole('alert').filter({hasText:'无法解码'}).waitFor();await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>P().avatarDecoration.source),ref);
    await page.evaluate(()=>render('msglist'));assert.equal(await page.locator('._msgenter .avatar-decorated').count(),1);
    await page.locator('._msgenter').click();assert.ok(await page.locator('.avatar-decorated').count()>=2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.reload();await page.locator('#_homeslider').waitFor();assert.equal(await page.evaluate(()=>P().avatarDecoration.source),ref);
    // Real portable image functions, alpha preservation, slot copy, and full backup/import.
    assert.equal(await page.evaluate(async()=>{
      const portable=await exportAvatarDecoration(P().avatarDecoration);const imported=await importAvatarDecoration(portable);
      const image=new Image();image.src=await loadImage(imported.source);await image.decode();const canvas=document.createElement('canvas');canvas.width=100;canvas.height=100;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return ctx.getImageData(50,50,1,1).data[3]===0&&portable.source.startsWith('data:image/png');
    }),true);
    const backup=await page.evaluate(async()=>{
      const original=URL.createObjectURL;let file;URL.createObjectURL=blob=>{file=blob;return original(blob)};await exportAllData();URL.createObjectURL=original;document.querySelectorAll('.modal-mask').forEach(el=>el.remove());return file.text();
    });
    assert.ok(JSON.parse(backup)._exported_images[ref]);
    await page.evaluate(()=>{P().avatarDecoration=null;savePersonaList();importAllData()});await page.locator('#_im_text').fill(backup);page.once('dialog',d=>d.accept());await Promise.all([page.waitForEvent('load'),page.locator('#_im_btn').click()]);await page.locator('#_homeslider').waitFor();assert.equal(await page.evaluate(()=>P().avatarDecoration.source),ref);
    assert.equal(await page.evaluate(async()=>{const id=await copySlot(_currentSlot,'Decoration copy');const copied=store.cache['slot_'+id+'::personaList'];return copied.some(p=>p.avatarDecoration?.source===P().avatarDecoration?.source)}),true);
    await page.evaluate(()=>render('personaedit'));await open();await page.getByRole('button',{name:'无挂件',exact:true}).click();await save();assert.equal(await page.evaluate(()=>P().avatarDecoration),null);
    // Every hand-drawn SVG keeps the portrait center completely transparent.
    assert.equal(await page.evaluate(async()=>{
      for(const item of Object.values(AVATAR_DECORATIONS)){
        const url=URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">${item.art}</svg>`],{type:'image/svg+xml'}));
        const image=new Image();image.src=url;await image.decode();const canvas=document.createElement('canvas');canvas.width=100;canvas.height=100;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);URL.revokeObjectURL(url);
        if(ctx.getImageData(40,40,20,20).data.some((value,index)=>index%4===3&&value>0))return false;
      }return true;
    }),true);
    await open();await upload(images.png);await page.waitForFunction(()=>!document.querySelector('[data-save]').disabled);
    await page.evaluate(()=>{window.originalDecorationSave=imgDB.save;imgDB.save=async()=>{throw new Error('mock quota')}});
    await page.getByRole('button',{name:'保存装扮',exact:true}).click();await page.getByRole('alert').filter({hasText:'保存失败'}).waitFor();assert.equal(await page.evaluate(()=>P().avatarDecoration),null);
    await page.evaluate(()=>{imgDB.save=window.originalDecorationSave});await cancel();
    await page.setViewportSize({width:1280,height:900});await open();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await cancel();
    console.log('PASS avatar decorations: builtin/upload save/cancel, independent owners, keyboard limits, alpha, decode errors, refresh, backup/import, contacts/chat, mobile/desktop; network isolated');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
