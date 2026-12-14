/* Draft images remain in memory until explicit application. */
async function desktopWidgetExport(items,imgDB){
  const result=DesktopWidgets.normalize(items);
  for(const w of result)for(const key of ['image','image2']){
    if(!w[key].startsWith('img_'))continue;
    const blob=await imgDB.getBlob(w[key]);
    w[key]=blob?await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(DesktopWidgets.image(r.result));r.onerror=reject;r.readAsDataURL(blob);}):'';
  }
  return result;
}

function openDesktopStudio(ctx){
  const W=DesktopWidgets;
  const scope=ctx.store._realKey('desktopWidgets');
  let draft=W.normalize(ctx.store.get('desktopWidgets',[])),selected=-1,busy=false,revision=0;
  let layout=W.layout(ctx.store.get('desktopLayout',null),draft),active='',resetDefault=false,page=1;
  const cssErrors=new Map();
  const snapshot=()=>JSON.stringify({draft:W.normalize(draft),layout,resetDefault,cssErrors:[...cssErrors]});
  const initial=snapshot();
  const host=document.createElement('section');host.className='dw-studio';host.setAttribute('aria-label','桌面组件工作室');
  host.innerHTML='<header class="dw-toolbar"><button data-action="cancel">取消</button><strong>桌面组件</strong><button data-action="preview">桌面预览</button><button data-action="apply" class="dw-primary">应用到首页</button></header><div class="dw-status" role="status">草稿模式 · 应用后保存到当前存档</div><div class="dw-scroll"><div class="dw-wrap"><div class="dw-kicker">MAKE ROOM FOR LITTLE JOYS</div><h1 class="dw-heading">Little things, lovely days.</h1><p class="dw-help">收藏一片日常。选一款组件，写下属于你的故事。<br>当前存档独立保存，马甲共享布局；角色照片随当前马甲可见范围显示。</p><div class="dw-library"></div><h2 style="font-size:17px">我的桌面草稿</h2><p class="dw-help">拖动专用手柄排序，或使用前移 / 后移。双列网格自动吸附，宽卡占满一行。</p><div class="dw-draft dw-grid"></div><div class="dw-editor" hidden></div><div class="dw-toolbar"><button data-action="restore">恢复已应用</button><button data-action="reset">恢复默认空桌面</button></div><div class="dw-preview-panel" hidden></div></div></div>';
  ctx.app.appendChild(host);
   host.querySelector('header strong').textContent='桌面工作室';
   host.querySelector('.dw-heading').textContent='布置你的日常';
   host.querySelector('.dw-kicker').remove();
   host.querySelector('.dw-help').textContent='照片、纪念与随手记录，留在桌面上。';
   host.querySelectorAll('.dw-help')[1].textContent='点击选中，拖动手柄调整位置。';
   const footer=document.createElement('footer');footer.className='dw-toolbar dw-footer';
   footer.append(host.querySelector('.dw-status'),host.querySelector('[data-action="apply"]'));host.appendChild(footer);
  host.querySelector('[data-action="reset"]').textContent='恢复默认布局';
  host.querySelector('.dw-draft').classList.remove('dw-grid');
  const placement=document.createElement('div');placement.className='dw-placement dw-editor';host.querySelector('.dw-draft').after(placement);
  const query=s=>host.querySelector(s),status=message=>query('.dw-status').textContent=message;
  const context=()=>({roles:ctx.getRoles(),load:ctx.loadImage});
  const btn=(label,handler)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=handler;return b;};
  const pagePicker=document.createElement('select');pagePicker.setAttribute('aria-label','桌面页面');
  ['第 1 页 · 日常','第 2 页 · 应用','第 3 页 · 日历'].forEach((label,i)=>{const o=document.createElement('option');o.value=i;o.textContent=label;pagePicker.appendChild(o);});
   pagePicker.value=page;query('.dw-draft').before(pagePicker);pagePicker.onchange=()=>{page=+pagePicker.value;active='';selected=-1;paint();};
  const catalog=document.createElement('div');catalog.className='dw-catalog';query('.dw-library').before(catalog);
   catalog.before(pagePicker);
   query('.dw-heading').nextElementSibling.after(query('.dw-library'));
   const inspector=document.createElement('div');inspector.className='dw-inspector';placement.before(inspector);inspector.append(placement,query('.dw-editor:not(.dw-placement)'));
  const changed=()=>{revision++;resetDefault=false;query('.dw-preview-panel').hidden=true;status('草稿有修改 · 点击应用到首页后保存');};
  const fresh=()=>host.isConnected&&scope===ctx.store._realKey('desktopWidgets');
  const originalTeardown=window._pageTeardown;
  window._pageTeardown=()=>{host.remove();originalTeardown?.();};
  // 布局预设：一键套用内置排布，仍可继续微调后再应用
  const presetBar=document.createElement('div');presetBar.className='dw-presets';
  const presetTitle=document.createElement('div');presetTitle.className='dw-presets-title';
  presetTitle.textContent='布局预设';presetBar.appendChild(presetTitle);
  const presetHint=document.createElement('p');presetHint.className='dw-help';presetHint.textContent='套用后仍可拖动微调，点“应用到首页”才保存。';presetBar.appendChild(presetHint);
  const presetRow=document.createElement('div');presetRow.className='dw-presets-row';presetBar.appendChild(presetRow);
  query('.dw-draft').before(presetBar);
  for(const preset of W.presets){
    const chip=btn(preset.name,()=>{
      if(busy)return;
      cssErrors.clear();query('[data-action="apply"]').disabled=false;
      layout=W.applyPreset(layout,preset.id,W.normalize(draft));
      resetDefault=false;
      active='';selected=-1;changed();paint();
      status('已套用「'+preset.name+'」· '+preset.desc+'；可继续微调后应用');
    });
    chip.className='dw-preset'+(preset.id==='default'?' dw-preset-reset':'');
    chip.dataset.presetId=preset.id;
    chip.setAttribute('aria-label','套用预设 '+preset.name);
    chip.title=preset.desc;
    presetRow.appendChild(chip);
  }
  function removeOriginal(id){
    if(busy||!W.capability(id).removable)return;
    layout.nodes[id].hidden=true;cssErrors.delete(id);query('[data-action="apply"]').disabled=cssErrors.size>0;
    active='';selected=-1;changed();paint();
    status('已移除「'+W.originals.find(v=>v[0]===id)[1]+'」· 下方预览已更新，应用到首页后保存；原数据保留');
  }
  function paint(){
    const list=query('.dw-draft');list.replaceChildren();
    const home=ctx.home(draft,layout),screen=home.querySelector('#_homeslider').children[page];
    screen.classList.add('dw-edit-screen');screen.style.width='100%';screen.style.background=home.style.background;list.appendChild(screen);
    // Preview content is inert; the overlay exclusively owns editing events.
    screen.querySelectorAll('.dw-content').forEach(node=>node.inert=true);
    screen.querySelectorAll('[onclick]').forEach(node=>node.removeAttribute('onclick'));
    const canvas=screen.querySelector('.dw-canvas');
    canvas.querySelectorAll('.dw-placed').forEach(item=>{
      const id=item.dataset.layoutId;
      item.tabIndex=0;item.setAttribute('role','button');item.setAttribute('aria-label','选择 '+item.dataset.label);
      const handle=btn('拖动',()=>{});handle.className='dw-handle';handle.setAttribute('aria-label','拖动 '+item.dataset.label);item.appendChild(handle);
      const choose=()=>{active=id;selected=draft.findIndex(w=>w.id===id);selection();edit();};
      item.onclick=choose;
      item.onkeydown=e=>{if(e.target!==item)return;const delta={ArrowLeft:[-4,0],ArrowRight:[4,0],ArrowUp:[0,-4],ArrowDown:[0,4]}[e.key];if(delta){e.preventDefault();choose();update({...layout.nodes[id],x:layout.nodes[id].x+delta[0],y:layout.nodes[id].y+delta[1]});}else if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}};
      let drag=null;
      handle.onpointerdown=e=>{if(busy)return;e.preventDefault();e.stopPropagation();choose();drag={pointer:e.pointerId,x:e.clientX,y:e.clientY,box:{...layout.nodes[id]},scroll:screen.querySelector('.dw-page-scroll').scrollTop};handle.setPointerCapture(e.pointerId);};
      handle.onpointermove=e=>{
        if(!drag||e.pointerId!==drag.pointer)return;
        const scroll=screen.querySelector('.dw-page-scroll').scrollTop;
        update({...drag.box,x:Math.round((drag.box.x+(e.clientX-drag.x)*360/canvas.clientWidth)/4)*4,y:Math.round((drag.box.y+e.clientY-drag.y+scroll-drag.scroll)/4)*4},false);
      };
      const finish=e=>{if(!drag)return;if(e.type==='pointercancel')update(drag.box,false);drag=null;if(handle.hasPointerCapture(e.pointerId))handle.releasePointerCapture(e.pointerId);selection();};
      handle.onpointerup=finish;handle.onpointercancel=finish;handle.onlostpointercapture=()=>{drag=null;};
    });
    catalog.replaceChildren();
    const title=document.createElement('h2');title.textContent='桌面组件';catalog.appendChild(title);
    const apps=document.createElement('div');apps.className='dw-app-list';apps.innerHTML='<p>应用入口始终保留，可调整位置</p>';catalog.appendChild(apps);
    for(const [id,label] of W.originals){
      const b=layout.nodes[id];if(b.page!==page)continue;
      if(!W.capability(id).removable){const entry=btn(label,()=>{active=id;selected=-1;selection();edit();placement.scrollIntoView({block:'nearest'});});entry.setAttribute('aria-label','选择 '+label);apps.appendChild(entry);continue;}
      const row=document.createElement('div');row.className='dw-original-row';row.dataset.originalId=id;
      const name=document.createElement('span');name.textContent=label+' · '+(b.hidden?'已移除':'显示中');row.appendChild(name);
      const choose=btn('选择 / 定位',()=>{active=id;selected=-1;selection();edit();placement.scrollIntoView({block:'start'});});choose.disabled=b.hidden;choose.setAttribute('aria-label','选择 '+label);row.appendChild(choose);
      const button=btn(b.hidden?'重新添加':'移除',()=>{
        if(!b.hidden){removeOriginal(id);return;}
        if(busy)return;b.hidden=false;active=id;selected=-1;changed();paint();status('已重新添加「'+label+'」· 下方预览已更新，应用到首页后保存');
      });button.dataset.restoreId=id;button.setAttribute('aria-label',(b.hidden?'重新添加 ':'移除 ')+label);row.appendChild(button);catalog.appendChild(row);
    }
    selection();edit();
  }
   function update(value,refresh=true){
    if(!active)return;layout.nodes[active]={...layout.nodes[active],...W.box(value,layout.nodes[active])};changed();
    const canvas=query('.dw-canvas'),item=canvas.querySelector('[data-layout-id="'+active+'"]');W.position(item,layout.nodes[active]);
    canvas.style.height=Math.max(720,...Object.values(layout.nodes).map(b=>b.y+b.h+24))+'px';
    if(refresh)selection();
  }
  function selection(){
    query('.dw-draft').querySelectorAll('.dw-placed').forEach(n=>{n.classList.toggle('dw-selected',n.dataset.layoutId===active);n.setAttribute('aria-pressed',String(n.dataset.layoutId===active));});
    placement.replaceChildren();
    const picker=document.createElement('select');picker.setAttribute('aria-label','选择桌面项目');
    const empty=document.createElement('option');empty.value='';empty.textContent='选择图标、角色区、照片墙或组件';picker.appendChild(empty);
    query('.dw-draft').querySelectorAll('.dw-placed').forEach(n=>{const opt=document.createElement('option');opt.value=n.dataset.layoutId;opt.textContent=n.dataset.label;picker.appendChild(opt);});
    picker.value=active;picker.onchange=()=>{active=picker.value;selected=draft.findIndex(w=>w.id===active);selection();edit();};placement.appendChild(picker);
    if(!layout.nodes[active])return;
    const fields=document.createElement('div');fields.className='dw-fields';placement.appendChild(fields);
    for(const [key,label] of [['x','横坐标'],['y','纵坐标'],['w','布局宽度'],['h','布局高度'],['z','层级']]){
      const wrap=document.createElement('label');wrap.textContent=label;const input=document.createElement('input');input.type='number';input.setAttribute('aria-label',label);input.value=layout.nodes[active][key];input.step=1;input.min=['w','h'].includes(key)?48:0;input.max={x:360,y:3000,w:360,h:1200,z:100}[key];
      input.onchange=()=>update({...layout.nodes[active],[key]:Number(input.value)});wrap.appendChild(input);fields.appendChild(wrap);
    }
    for(const [label,dx,dy] of [['向左',-4,0],['向右',4,0],['向上',0,-4],['向下',0,4]])placement.appendChild(btn(label,()=>update({...layout.nodes[active],x:layout.nodes[active].x+dx,y:layout.nodes[active].y+dy})));
    placement.appendChild(btn('恢复选中项位置',()=>update(W.layout(null,draft).nodes[active])));
    const target=document.createElement('select');target.setAttribute('aria-label','放置到页面');target.innerHTML=pagePicker.innerHTML;target.value=layout.nodes[active].page;
    target.onchange=()=>{layout.nodes[active].page=+target.value;page=+target.value;pagePicker.value=page;changed();paint();};placement.appendChild(target);
    if(!W.capability(active).removable){const help=document.createElement('p');help.className='dw-help';help.textContent='应用入口始终保留；外观沿用主题设置。';placement.appendChild(help);return;}
    if(selected<0)placement.appendChild(btn('移除组件',()=>removeOriginal(active)));
    const cssBox=document.createElement('details');cssBox.className='dw-css-editor';cssBox.open=true;
    const label=document.createElement('summary');label.textContent='CSS 样式';cssBox.appendChild(label);
    const help=document.createElement('p');help.className='dw-help';help.textContent='使用 .widget 设置当前组件。需浏览器支持 @scope；样式仅在组件内生效。';cssBox.appendChild(help);
    const structure=document.createElement('details'),summary=document.createElement('summary'),code=document.createElement('pre');summary.textContent='查看当前组件内部结构（只读）';
    const rootNode=query('.dw-draft [data-layout-id="'+active+'"] .dw-content');
    code.textContent=rootNode?[rootNode,...rootNode.querySelectorAll('*')].slice(0,100).map(n=>n.tagName.toLowerCase()+(n.id?'#'+n.id:'')+(n.classList.length?'.'+[...n.classList].join('.'):'')).join('\n'):'';code.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px';structure.append(summary,code);cssBox.appendChild(structure);
    const input=document.createElement('textarea');input.setAttribute('aria-label','组件 CSS');input.value=cssErrors.get(active)??layout.nodes[active].css;input.spellcheck=false;cssBox.appendChild(input);
    const error=document.createElement('p');error.setAttribute('role','status');cssBox.appendChild(error);
    const id=active;
    if(cssErrors.has(id))error.textContent='CSS 有错误；请修正或还原默认样式';
    input.oninput=()=>{try{if(input.value.trim()&&!('CSSScopeRule' in window))throw new Error('当前浏览器尚未支持 @scope，请升级浏览器');DesktopCSS.compile(input.value,id);layout.nodes[id].css=input.value;cssErrors.delete(id);error.textContent='CSS 有效 · 当前组件实时预览';changed();W.style(query('.dw-draft [data-layout-id="'+id+'"]'),input.value,id);const cardPreview=query('.dw-editor-preview');if(cardPreview)W.style(cardPreview,input.value,id);}catch(e){cssErrors.set(id,input.value);error.textContent='CSS 错误：'+e.message+'；保留上次有效预览';}query('[data-action="apply"]').disabled=cssErrors.size>0;};
    cssBox.appendChild(btn('还原默认样式',()=>{input.value='';input.oninput();}));placement.appendChild(cssBox);
    if(selected>=0)placement.appendChild(btn('删除组件',()=>{if(!confirm('从草稿移除组件？应用后保存。'))return;cssErrors.delete(active);query('[data-action="apply"]').disabled=cssErrors.size>0;const old=draft,oldNodes=layout.nodes;draft=W.normalize(draft.filter((_,i)=>i!==selected));draft.forEach((w,i)=>{const source=old.filter((_,j)=>j!==selected)[i];layout.nodes[w.id]=oldNodes[source.id];});layout=W.layout(layout,draft);active='';selected=-1;changed();paint();}));
  }
  function edit(){
    const editor=query('.dw-editor:not(.dw-placement)');editor.replaceChildren();editor.hidden=!draft[selected];if(editor.hidden)return;
    const w=draft[selected],uploads=[],preview=document.createElement('div');preview.className='dw-editor-preview';editor.appendChild(preview);
    const heading=document.createElement('h3');heading.textContent='内容与外观';editor.appendChild(heading);
    const fields=document.createElement('div');fields.className='dw-fields';editor.appendChild(fields);
    const redraw=()=>{
      const previewCard=W.card(w,context());previewCard.classList.add('dw-content');preview.replaceChildren(previewCard);W.style(preview,layout.nodes[w.id].css,w.id);
      const luminance=hex=>{const c=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
      const a=luminance(w.color),b=luminance(w.textColor);contrast.textContent=(Math.max(a,b)+.05)/(Math.min(a,b)+.05)<4.5?'文字与背景对比偏低，建议选择深色文字或柔和预设。':'配色对比清晰；自定义 CSS 优先。';
      preview.querySelectorAll('.dw-picture').forEach((picture,i)=>{const upload=uploads[i];if(!upload)return;picture.tabIndex=0;picture.setAttribute('role','button');picture.setAttribute('aria-label',upload.getAttribute('aria-label'));const hint=document.createElement('span');hint.className='dw-upload-hint';hint.textContent=upload.getAttribute('aria-label');picture.appendChild(hint);picture.onclick=()=>{if(!busy)upload.click();};picture.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();if(!busy)upload.click();}};});
      const item=query('.dw-draft [data-layout-id="'+w.id+'"]');
      if(item){const card=W.card(w,context());card.classList.add('dw-content');card.inert=true;item.querySelector('.dw-card').replaceWith(card);}
    };
    function field(label,key,kind,options){
      const wrap=document.createElement('label');wrap.textContent=label;
      if(kind==='textarea')wrap.className='dw-wide';
      const input=document.createElement(options?'select':kind==='textarea'?'textarea':'input');input.setAttribute('aria-label',label);
      if(options)for(const [value,title] of Object.entries(options)){const opt=document.createElement('option');opt.value=value;opt.textContent=title;input.appendChild(opt);}
      else if(kind!=='textarea')input.type=kind;
      input.value=w[key];input.maxLength=key==='body'?500:60;
      input.oninput=()=>{w[key]=['width','height'].includes(key)?+input.value:input.value;if(key==='role'||key==='role2')w[key==='role'?'image':'image2']='';changed();redraw();};
      wrap.appendChild(input);fields.appendChild(wrap);
    }
    field('标题','title','text');field('背景色','color','color');field('文字色','textColor','color');field('强调色','accentColor','color');
    const palettes=document.createElement('div');palettes.className='dw-palettes';editor.appendChild(palettes);
    for(const [name,color,textColor,accentColor] of [['柔雾粉','#f8e8ee','#594650','#b77991'],['晴空蓝','#eaf2f8','#435568','#799cb8'],['奶油白','#fff6eb','#655448','#b09173']])palettes.appendChild(btn(name,()=>{Object.assign(w,{color,textColor,accentColor});changed();edit();}));
    const contrast=document.createElement('p');contrast.className='dw-help';contrast.textContent='文字请与背景保持明显明暗差异；柔和预设已搭配深色文字。自定义 CSS 优先。';editor.appendChild(contrast);
    if(w.type==='photo'||w.type==='note')field('文字','body','textarea');
    if(w.type==='anniversary')field('纪念日期','date','date');
    if(w.type==='shortcut')field('快捷入口','route','select',W.routes);
    if(w.type!=='note'){
      const roles={'':'不绑定角色'};ctx.getRoles().forEach(r=>roles[r.id]=r.name||'角色');
      field(w.type==='anniversary'?'左侧角色头像':'角色照片一','role','select',roles);
      if(w.type==='photo'||w.type==='anniversary')field(w.type==='anniversary'?'右侧角色头像':'角色照片二','role2','select',roles);
      for(const key of (w.type==='photo'||w.type==='anniversary'?['image','image2']:['image'])){
        const label=document.createElement('label');label.textContent=w.type==='anniversary'?(key==='image'?'上传左侧头像':'上传右侧头像'):(key==='image'?'上传照片一':'上传照片二');
        const upload=document.createElement('input');upload.type='file';upload.accept='image/png,image/jpeg,image/webp';upload.setAttribute('aria-label',label.textContent);
        uploads.push(upload);
        upload.onchange=async()=>{
          if(busy){upload.value='';return;}
          const file=upload.files?.[0];if(!file)return;
          if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>8*1024*1024){status('请选择 8MB 以内的 PNG、JPEG 或 WebP 图片');upload.value='';return;}
          busy=true;query('[data-action="apply"]').disabled=true;
          let bitmap;
          try{
            if(typeof createImageBitmap==='function')bitmap=await createImageBitmap(file);
            else{const url=URL.createObjectURL(file);try{bitmap=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=reject;img.src=url;});}finally{URL.revokeObjectURL(url);}}
            const canvas=document.createElement('canvas'),scale=Math.min(1,900/Math.max(bitmap.width,bitmap.height));
            canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
            const encoded=canvas.toDataURL('image/png');if(!W.image(encoded))throw new Error('image too large');
            if(fresh()&&draft.includes(w)){w[key]=encoded;w[key==='image'?'role':'role2']='';changed();edit();}
          }catch(e){if(fresh())status('图片无法解码，请换一张图片');}
          finally{bitmap?.close?.();upload.value='';busy=false;if(fresh())query('[data-action="apply"]').disabled=cssErrors.size>0;}
        };
        label.appendChild(upload);fields.appendChild(label);
        fields.appendChild(btn('移除'+label.textContent.slice(2),()=>{if(busy)return;w[key]='';w[key==='image'?'role':'role2']='';changed();edit();}));
      }
    }
    editor.appendChild(btn('完成编辑',()=>{selected=-1;edit();}));redraw();
  }
  for(const type of Object.keys(W.types)){
    const sample=document.createElement('div');sample.className='dw-sample';const w=W.create(type);if(type==='photo'||type==='note')w.height=240;
    sample.append(W.card(w,context()),btn('+ '+W.types[type],()=>{if(busy)return;if(draft.length>=12){status('最多放置 12 个组件');return;}const added=W.create(type);added.id='w'+ctx.uid().replace(/[^\w-]/g,'');draft=W.normalize([...draft,added]);selected=draft.length-1;active=draft[selected].id;layout.nodes[active]={...W.box({x:0,y:40,w:174,h:180,z:3}),page,hidden:false,css:''};changed();paint();query('.dw-draft [data-layout-id="'+active+'"]').scrollIntoView({block:'center'});}));query('.dw-library').appendChild(sample);
  }
  query('[data-action="cancel"]').onclick=()=>{if(busy)return;if(snapshot()!==initial&&!confirm('放弃当前草稿并退出？已应用的桌面保持原样。'))return;host.remove();window._pageTeardown=originalTeardown;};
  query('[data-action="restore"]').onclick=()=>{if(busy||!confirm('恢复已应用的桌面？当前草稿修改会丢弃。'))return;cssErrors.clear();query('[data-action="apply"]').disabled=false;draft=W.normalize(ctx.store.get('desktopWidgets',[]));layout=W.layout(ctx.store.get('desktopLayout',null),draft);active='';selected=-1;changed();paint();};
  query('[data-action="reset"]').onclick=()=>{if(busy||!confirm('恢复三页默认布局和样式并移除新增卡片？原应用图标和照片内容保留，应用后保存。'))return;cssErrors.clear();query('[data-action="apply"]').disabled=false;draft=[];layout=W.layout(null,[]);active='';selected=-1;changed();resetDefault=true;paint();};
  query('[data-action="apply"]').onclick=async()=>{
    if(busy||!fresh()||cssErrors.size)return;busy=true;host.inert=true;
    try{
      const items=W.normalize(draft);
      for(const w of items)for(const key of ['image','image2'])if(w[key].startsWith('data:')){
        const blob=await (await fetch(w[key])).blob(),id='img_'+ctx.uid();await ctx.imgDB.save(id,blob);w[key]=id;
      }
      if(!fresh())return;
      const layoutScope=ctx.store._realKey('desktopLayout'),savedLayout=resetDefault?null:W.layout(layout,items);
      await new Promise((resolve,reject)=>{const tx=ctx.dataDB._db.transaction('data','readwrite'),table=tx.objectStore('data');table.put({key:scope,value:items});table.put({key:layoutScope,value:savedLayout});tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});
      if(!fresh())return;ctx.store.cache[scope]=items;ctx.store.cache[layoutScope]=savedLayout;
       host.remove();window._pageTeardown=originalTeardown;ctx.onApplied(page);
    }catch(e){status('保存失败，草稿仍保留，请重试');}finally{busy=false;host.inert=false;}
  };
  query('[data-action="preview"]').onclick=async()=>{
    if(busy)return;
    const generation=revision,home=ctx.home(W.normalize(draft),resetDefault?null:layout);
    // Wait for local image references to resolve before serializing the inert tree.
    await Promise.all([...new Set(draft.flatMap(w=>[w.image,w.image2,ctx.getRoles().find(r=>r.id===w.role)?.avatar,ctx.getRoles().find(r=>r.id===w.role2)?.avatar]).filter(Boolean))].map(ref=>ctx.loadImage(ref).catch(()=>'')));
    if(!fresh()||generation!==revision)return;
    const doc=document.implementation.createHTMLDocument('桌面组件预览');
    const meta=doc.createElement('meta');meta.httpEquiv='Content-Security-Policy';meta.content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline' http: https:; img-src blob: data: http: https:; font-src data: http: https:; base-uri 'none'; form-action 'none'";doc.head.appendChild(meta);
    const vp=doc.createElement('meta');vp.name='viewport';vp.content='width=device-width,initial-scale=1';doc.head.appendChild(vp);
    for(const node of document.head.querySelectorAll('style,link[rel="stylesheet"]')){const copy=node.cloneNode(true);if(copy.tagName==='LINK')copy.href=node.href;doc.head.appendChild(copy);}
    doc.documentElement.style.cssText=document.documentElement.style.cssText;
    for(const attr of ['data-ui','data-ui-page'])if(document.documentElement.hasAttribute(attr))doc.documentElement.setAttribute(attr,document.documentElement.getAttribute(attr));
    const shell=ctx.app.cloneNode(false);shell.appendChild(home);doc.body.appendChild(shell);
    const slider=home.querySelector('#_homeslider');slider.style.transform='translateX(-'+page*100/3+'%)';
    shell.querySelectorAll('script,iframe,object,embed,link,meta,base').forEach(n=>n.remove());
    shell.querySelectorAll('*').forEach(n=>{for(const a of [...n.attributes])if(a.name.startsWith('on')||['href','xlink:href','action','formaction','srcdoc'].includes(a.name))n.removeAttribute(a.name);});
    doc.querySelectorAll('style').forEach(s=>s.textContent=s.textContent.replace(/</g,'\\3c '));
    const panel=query('.dw-preview-panel');panel.replaceChildren();panel.hidden=false;
    panel.appendChild(btn('收起预览',()=>panel.hidden=true));const help=document.createElement('p');help.className='dw-help';help.textContent='真实首页第 '+(page+1)+' 页 · 预览禁用交互与脚本，应用后快捷入口可用';panel.appendChild(help);
    const frame=document.createElement('iframe');frame.className='dw-preview';frame.title='桌面草稿预览';frame.setAttribute('sandbox','');frame.srcdoc='<!DOCTYPE html>'+doc.documentElement.outerHTML;panel.appendChild(frame);panel.scrollIntoView({block:'start',behavior:'smooth'});
  };
  paint();
}
