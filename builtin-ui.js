/* Theme and icon selections are independent. Images are shipped with the app. */
(function(root){
'use strict';
const labels='微信 主题 直播 副本 邂逅 世界书 约会 生图 马甲 地图 羁绊 论坛 预设 设置 钱包 助手 养成 查岗 音乐 同人 游戏 用量统计'.split(' ');
// Map the supplied artwork to the 22 existing launchers, once per pack.
// Smaller sheets borrow a few related objects so every launcher is distinct.
const packs={
 petal:['樱糖小屋',25,[1,2,3,4,12,25,16,13,10,9,19,23,11,22,21,5,8,7,18,14,20,17]],
 lace:['缎带手记',20,[2,9,7,16,1,13,11,8,3,17,18,15,5,20,14,6,10,12,19,'petal25',4,'petal22']],
 pals:['软糖动物园',16,[5,16,15,14,1,'petal25',10,3,7,'lace17',6,13,12,8,11,2,'petal6',9,4,'petal11','petal9','lace11']],
 kitty:['蝴蝶结猫咪',16,[1,16,2,15,4,'petal14',10,7,3,'lace17',9,5,8,'lace20',14,13,12,11,6,'petal25','petal10','lace11']]
};
const iconIds=Object.entries(packs).flatMap(([name,[,count]])=>Array.from({length:count},(_,i)=>name+(i+1)));
const schemes=[
 // id, title, inscription, pack, highlight, paper, tint, ink, secondary, night background, night paper, night tint, corners
 ['strawberry','草莓信笺','Dear, my love','petal','#985870','#fff9f6','#f5dce4','#573e48','#806271','#30252d','#40323c','#614052',21],
 ['soda','海盐苏打','A little sea breeze','lace','#406d84','#f8fcfe','#d3e9f6','#324b5d','#546f82','#1c2c3b','#283d4d','#35586d',18],
 ['butter','奶油布丁','A sweet little day','pals','#885e39','#fffaf2','#f4dfc4','#564233','#7a634e','#322923','#42362d','#65503c',24],
 ['matcha','抹茶庭院','A garden for two','pals','#506f51','#fbfcf5','#d9e9ce','#394d38','#60735b','#202e28','#2e4035','#435f4e',15],
 ['lilac','丁香梦境','Sweet dreams','kitty','#755991','#fcfaff','#e8def6','#4b405d','#746287','#292538','#393148','#55456a',26],
 ['moon','晚安电台','Midnight radio','lace','#525d90','#f7f7ff','#dce2f7','#343953','#646884','#171c31','#272e49','#394572',19]
];
const catalog=schemes.map(([id,name,line,pack,accent,paper,tint,ink,muted,bg,nightPaper,nightTint,radius])=>({id,key:'ui-'+id,name,line,pack,radius,
 light:{bg:paper,accent,paper,tint,ink,muted,button:accent,on:'#fff'},
 dark:{bg,paper:nightPaper,tint:nightTint,ink:'#f8f5fa',muted:'#d3cddc',accent:tint,button:tint,on:bg}}));
const get=key=>catalog.find(t=>t.key===key);
const art=id=>root.OtomeArt?.[id]||'';
const photo=(t,i=0)=>art(t.id+i);
const band=p=>`linear-gradient(162deg,${p.tint} 0%,${p.bg} 47%,${p.paper} 80%,${p.tint}83)`;
function register(themes){
 for(const t of catalog){
  const p=t.light;
  themes[t.key]={name:t.name,builtin:true,home:[band(p),band(p),band(p),band(t.dark)],petal:p.tint,rose:p.accent,roseL:p.tint,roseD:p.accent,lav:p.muted};
 }
}
function normalize(value){
 const pack=value?.pack,picks={};
 for(const label of labels){const id=value?.picks?.[label];if(iconIds.includes(id))picks[label]=id;}
 return {pack:typeof pack==='string'&&['auto','classic',...Object.keys(packs)].includes(pack)?pack:'auto',uploads:value?.uploads!==false,picks};
}
function iconId(pack,label){
 const n=packs[pack]?.[2][labels.indexOf(label)];return typeof n==='number'?pack+n:n;
}
function effective(t,look){return look.pack==='auto'?(t?.pack||'classic'):look.pack;}
function resolve(t,look,label,custom){
 const id=look.picks[label]||iconId(effective(t,look),label);
 return (look.uploads&&custom)||art(id)||custom||'';
}
let active=null,blocked=false;
function sync(key,night,safe){
 blocked=!!safe; active=blocked?null:get(key);
 const html=document.documentElement;
 if(!active){delete html.dataset.ui;return;}
 html.dataset.ui=active.id;
 const p=night?active.dark:active.light;
 for(const [prop,value] of Object.entries(p))html.style.setProperty('--ui-'+prop,value);
 html.style.setProperty('--ui-radius',active.radius+'px');
 html.style.setProperty('--ui-wash',band(p));
}
function page(name){document.documentElement.dataset.uiPage=name;}
function bubble(isUser,night,key){
 const t=get(key);if(!t||blocked||root.__SAFE_MODE__)return null;
 const p=night?t.dark:t.light;
 return {bg:isUser?p.tint:p.paper,color:p.ink,borderColor:'transparent',borderWidth:0,radius:t.radius-4,
  shape:t.id==='butter'?'round':t.id==='matcha'?'cut':'tail',shadow:'none'};
}
function avatar(size,icon){
 if(!active||icon)return '';
 const image=art(({strawberry:'lace1',soda:'petal12',butter:'petal21',matcha:'pals5',lilac:'petal7',moon:'petal20'})[active.id]);
 if(!image)return '';
 return `<div class="ui-animal-avatar" aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:50%;background:url('${image}') center/cover;margin:0 auto;flex-shrink:0"></div>`;
}
function decorateHome({p,s1body,av,grid,polaroidSection,_calCard,_s3grid,c,hasPhoto,desktopLayout,desktopItems,iconLook}){
 if(blocked)return;
 const look=normalize(iconLook),t=active;
 if(!t&&effective(t,look)==='classic'&&!Object.keys(look.picks).length)return;
 const launchers=['msg','beauty','live','dungeon'].map(id=>s1body.querySelector('#_app_'+id)).concat([...grid.children,..._s3grid.children]);
 launchers.forEach((node,i)=>{
  const label=labels[i],old=node.firstElementChild;
  const custom=old.tagName==='IMG'?old.getAttribute('src'):'';
  const url=resolve(t,look,label,custom);
  if(!url)return;
  // Keep the original click target, badge and text. Only the artwork occupies a square.
  const img=custom?old:document.createElement('img');
  if(!custom)old.replaceWith(img);
  img.alt='';img.draggable=false;img.classList.add('oui-tile');
  if(custom!==url)img.src=url;
  node.classList.add('oui-app');node.dataset.appLabel=label;
 });
 p.classList.add('oui-launcher');grid.classList.add('oui-grid');_s3grid.classList.add('oui-grid');
 const first=s1body.children;
 s1body.classList.add('oui-body');first[1].classList.add('oui-row');first[2].classList.add('oui-audio');
 p.classList.toggle('oui-stock',!desktopLayout&&!desktopItems.length);
 if(!t)return;
 p.classList.add('oui-home');p.classList.toggle('oui-photo',!!hasPhoto);
 av.classList.add('oui-profile');_calCard.classList.add('oui-calendar');
 const [motto,clock,day]=first[0].children;
 motto.classList.add('oui-motto');motto.textContent=t.line;
 clock.classList.add('oui-clock');day.classList.add('oui-day','oui-paper');
 first[1].children[0].children[1].classList.add('oui-year','oui-paper');
 first[3].children[0].classList.add('oui-message','oui-paper');
 first[3].children[1].classList.add('oui-hint');
 const portrait=s1body.querySelector('#_widget_char');
 if(!c.avatar&&photo(t)){
  portrait.classList.add('oui-scene');portrait.firstElementChild.style.background=`url("${photo(t)}") center/cover`;
  portrait.firstElementChild.replaceChildren();
  portrait.children[1].className='oui-add-photo';portrait.children[1].textContent='＋';portrait.title='设置角色照片';
 }
 const label=s1body.querySelector('#_wvinyl>div:nth-child(5)');
 if(label&&photo(t,1)&&!label.querySelector('img,div')){label.replaceChildren();label.style.background=`url("${photo(t,1)}") center/cover`;}
 if(!polaroidSection.querySelector('._polaroiditem')){
  const slots=polaroidSection.querySelectorAll('._addpolaroidslot');
  [1,0].forEach((n,i)=>{const slot=slots[i];if(!slot||!photo(t,n))return;
   slot.classList.add('oui-film');slot.title='添加自己的照片';
   const pane=slot.firstElementChild.firstElementChild;pane.replaceChildren();pane.style.background=`url("${photo(t,n)}") center/cover`;
   slot.firstElementChild.lastElementChild.textContent=i?t.line:'memories';
  });
 }
}
const mini=(url,alt='')=>url?`<img alt="${alt}" src="${url}">`:'';
function sample(t,dark=false){
 const p=dark?t.dark:t.light;
 return `<span class="oui-sample" style="background:${band(p)};color:${p.ink}"><i>${t.line}</i><strong>12:08</strong><span class="oui-thumbrow"><span>${labels.slice(0,4).map(l=>mini(art(iconId(t.pack,l)))).join('')}</span>${mini(photo(t))}</span></span>`;
}
function gallery(key,raw){
 if(!root.OtomeArt)return '';
 const look=normalize(raw);
 return `<section class="card oui-library" id="_builtinLibrary">
 <header><h2 class="card-t">内置 UI</h2><button type="button" data-oui-icons>图标包 ›</button></header>
 <div class="oui-choices">${catalog.map(t=>`<button type="button" aria-pressed="${key===t.key}" data-ui-choice="${t.key}">${sample(t,t.id==='moon')}<span class="oui-caption">${t.name}<i aria-hidden="true">${key===t.key?'✓':'›'}</i></span></button>`).join('')}</div>
 <footer><button type="button" data-oui-classic>切回原有配色</button><button type="button" data-oui-icons>${look.pack==='auto'?'图标跟随主题':packs[look.pack]?.[0]||'原版图标'} ›</button></footer></section>`;
}
function editIcons(hooks){
 const draft=normalize(hooks.read());
 const t=get(hooks.theme());let label='微信';
 hooks.modal('桌面图标',(box,close)=>{
  box.innerHTML=`<div class="oui-picker"><div class="oui-packlist">${Object.entries(packs).map(([key,[name]])=>`<button type="button" data-pack="${key}"><span>${labels.slice(0,3).map(l=>mini(art(iconId(key,l)))).join('')}</span>${name}</button>`).join('')}
  <button type="button" data-pack="auto">跟随主题</button><button type="button" data-pack="classic">原版图标</button></div>
  <label class="oui-switch"><input type="checkbox" ${draft.uploads?'checked':''}>优先显示我上传的图标</label>
  <details><summary>单独搭配 · 77 枚可选</summary>
   <label>应用 <select aria-label="要换图标的应用">${labels.map(l=>`<option>${l}</option>`).join('')}</select></label><button type="button" data-clear-pick>跟随整套</button>
   <div class="oui-picks">${iconIds.map((id,i)=>`<button type="button" data-pick="${id}" aria-label="图标 ${i+1}">${mini(art(id))}</button>`).join('')}</div>
   <button type="button" data-clear-all>取消所有单独搭配</button></details>
  <p class="oui-info" role="status"></p><div class="oui-actions"><button type="button" class="btn-sub" data-ui-cancel>取消</button><button type="button" class="btn-main" data-save-icons>应用图标</button></div></div>`;
  const all=s=>[...box.querySelectorAll(s)],one=s=>box.querySelector(s);
  function paint(){
   all('[data-pack]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.pack===draft.pack));
   all('[data-pick]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.pick===draft.picks[label]));
   const count=Object.keys(draft.picks).length,pack=effective(t,draft);
   one('.oui-info').textContent=(packs[pack]?.[0]||'原版图标')+(count?` · 已单独搭配 ${count} 枚`:'')+(draft.uploads&&hooks.uploads()[label]?` · ${label}优先用上传图`:'')+'。上传的图片会保留。';
  }
  all('[data-pack]').forEach(el=>el.onclick=()=>{draft.pack=el.dataset.pack;paint();});
  all('[data-pick]').forEach(el=>el.onclick=()=>{draft.picks[label]=el.dataset.pick;paint();});
  one('input').onchange=e=>{draft.uploads=e.target.checked;paint();};
  one('select').onchange=e=>{label=e.target.value;paint();};
  one('[data-clear-pick]').onclick=()=>{delete draft.picks[label];paint();};
  one('[data-clear-all]').onclick=()=>{draft.picks={};paint();};
  one('[data-ui-cancel]').onclick=close;
  one('[data-save-icons]').onclick=()=>{hooks.save(draft);close();hooks.home();hooks.toast('已应用桌面图标');};paint();
 });
}
function bindGallery(body,hooks){
 body.querySelectorAll('[data-oui-icons]').forEach(el=>el.onclick=()=>editIcons(hooks));
 body.querySelectorAll('[data-ui-choice]').forEach(el=>el.onclick=()=>{
  const t=get(el.dataset.uiChoice),night=hooks.night(),look=normalize(hooks.read());
  hooks.modal(t.name,(box,close)=>{
   const renderPreview=dark=>{
    const p=dark?t.dark:t.light;
    box.innerHTML=`<div class="oui-preview" style="color:${p.ink};background:${band(p)};--preview-paper:${p.paper};--preview-tint:${p.tint}">
    <button type="button" data-swap>${dark?'浅色预览':'深色预览'}</button>
    ${sample(t,dark)}<div class="oui-talk"><span>今天的晚霞好漂亮。</span><span>拍给我看看呀 ♡</span></div></div>
    <p class="oui-info">应用后按当前的夜间设置显示。已上传的照片、图标和自定义气泡会保留。</p>
    <div class="oui-actions"><button type="button" class="btn-sub" data-ui-cancel>再看看</button><button type="button" class="btn-main" data-ui-apply>使用这套 UI</button></div>`;
    const launcher=box.querySelector('.oui-thumbrow span');
    labels.slice(0,4).forEach((label,i)=>{
     const url=resolve(t,look,label,hooks.uploads()[label]);
     if(url)launcher.children[i].src=url;
    });
    box.querySelector('[data-swap]').onclick=()=>renderPreview(!dark);
    box.querySelector('[data-ui-cancel]').onclick=close;
    box.querySelector('[data-ui-apply]').onclick=()=>{hooks.select(t.key);close();hooks.home();hooks.toast('已换上「'+t.name+'」');};
   };renderPreview(night);
  });
 });
 const original=body.querySelector('[data-oui-classic]');
 if(original)original.onclick=()=>body.querySelector('._themeopt')?.closest('.card')?.scrollIntoView({block:'center'});
}
root.OtomeUI={catalog,get,register,sync,page,bubble,avatar,decorateHome,gallery,bindGallery,normalize,labels,iconIds,packs,iconId,resolve};
})(globalThis);
