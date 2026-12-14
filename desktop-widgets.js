(function(root){
  'use strict';
  const types={photo:'拍立得',anniversary:'与你的日子',note:'方格便签',shortcut:'快捷卡'};
  const routes={msglist:'聊天',encounter:'角色',beauty:'主题',music:'音乐',memories:'羁绊'};
  const text=(v,n)=>typeof v==='string'?v.slice(0,n):'';
  function image(v){
    return typeof v==='string'&&v.length<4000000&&(/^(img_[\w-]+)$/.test(v)||/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)||/^https?:\/\/[^\s<>"']+$/.test(v))?v:'';
  }
  function dateValue(v){
    if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return null;
    const d=new Date(v+'T00:00:00Z');
    return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v?+d:null;
  }
  function days(v,today=new Date()){
    const start=dateValue(v);
    if(start===null)return null;
    return Math.floor((Date.UTC(today.getFullYear(),today.getMonth(),today.getDate())-start)/86400000);
  }
  function normalize(value){
    if(!Array.isArray(value))return [];
    const used=new Set();
    return value.filter(v=>v&&Object.hasOwn(types,v.type)).slice(0,12).map((v,i)=>({
      id:(()=>{let id=/^w[\w-]{0,70}$/.test(v.id)&&!used.has(v.id)?v.id:'w'+i;while(used.has(id))id+='x';used.add(id);return id;})(),type:v.type,title:text(v.title,60),body:text(v.body,500),date:dateValue(v.date)===null?'':v.date,
      color:/^#[0-9a-f]{6}$/i.test(v.color)?v.color:'#f4dce4',width:v.width===2?2:1,height:v.height===240?240:180,
      textColor:/^#[0-9a-f]{6}$/i.test(v.textColor)?v.textColor:'#594650',accentColor:/^#[0-9a-f]{6}$/i.test(v.accentColor)?v.accentColor:'#b77991',
      role:text(v.role,100),role2:text(v.role2,100),image:image(v.image),image2:image(v.image2),route:Object.hasOwn(routes,v.route)?v.route:'msglist'
    }));
  }
  function create(type){return normalize([{type,title:{photo:'日常一帧',anniversary:'与你的日子',note:'今日小记',shortcut:'随时见面'}[type],body:{photo:'收藏此刻',anniversary:'相伴的每一天',note:'留一点时间\n给喜欢的事',shortcut:''}[type],color:{photo:'#f7f3f1',anniversary:'#f8eef1',note:'#faf7ef',shortcut:'#edf3f8'}[type],date:new Date().toLocaleDateString('sv-SE')}])[0];}
  function move(items,from,to){
    const next=normalize(items);
    if(!Number.isInteger(from)||from<0||from>=next.length)return next;
    to=Math.max(0,Math.min(next.length-1,Number.isFinite(to)?Math.trunc(to):from));
    next.splice(to,0,next.splice(from,1)[0]);return normalize(next);
  }
  function card(raw,context={}){
    const w=normalize([raw])[0];
    const el=document.createElement('article');el.className='dw-card dw-'+w.type;
    el.style.setProperty('--dw-tint',w.color);el.style.setProperty('--dw-text',w.textColor);el.style.setProperty('--dw-accent',w.accentColor);el.style.height=w.height+'px';
    const add=(tag,cls,value,parent=el)=>{const e=document.createElement(tag);e.className=cls;if(value)e.textContent=value;parent.appendChild(e);return e;};
    const flower=()=>{const d=add('span','dw-flower');d.setAttribute('aria-hidden','true');d.innerHTML='<svg viewBox="0 0 60 60" fill="none"><path d="M30 25C3 0 0 40 25 30C0 57 40 60 30 35C57 60 60 20 35 30C60 3 20 0 30 25Z" fill="currentColor"/><circle cx="30" cy="30" r="6" fill="#fff9db"/></svg>';};
    const roles=context.roles||[];
    const picture=(source,role,cls,parent=el)=>{
      const box=add('div','dw-picture '+cls,'',parent);
      box.innerHTML='<svg aria-hidden="true" viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">'+(cls.includes('avatar')?'<circle cx="50" cy="38" r="12"/><path d="M29 72c0-25 42-25 42 0"/>':'<rect x="23" y="32" width="54" height="39" rx="7"/><path d="m36 32 5-8h18l5 8"/><circle cx="50" cy="51" r="11"/>')+'</svg>';
      const ref=image(source)||image(roles.find(r=>r.id===role)?.avatar);
      if(ref&&context.load){
        Promise.resolve(context.load(ref)).then(url=>{
          if(!url||(!url.startsWith('blob:')&&!image(url)))return;
          const img=document.createElement('img');img.alt='组件照片';img.onload=()=>box.classList.add('dw-loaded');img.onerror=()=>img.remove();img.src=url;box.appendChild(img);
        }).catch(()=>{});
      }
      return box;
    };
    add('div','dw-eyebrow',{photo:'生活切片',anniversary:'相伴',note:'随手记录',shortcut:'快捷入口'}[w.type]);
    if(w.type==='photo'){
      const collage=add('div','dw-collage');picture(w.image,w.role,'dw-print dw-print-a',collage);picture(w.image2,w.role2,'dw-print dw-print-b',collage);flower();
      add('h3','dw-title',w.title);add('p','dw-caption',w.body);
    }else if(w.type==='anniversary'){
      const pair=add('div','dw-pair');picture(w.image,w.role,'dw-avatar',pair);add('span','dw-link','&',pair);picture(w.image2,w.role2,'dw-avatar',pair);
      const count=days(w.date);add('div','dw-days',count===null?'--':String(Math.abs(count)));add('div','dw-caption',count===null?'选择纪念日期':count<0?'天后相见':'天的陪伴');add('h3','dw-title',w.title);flower();
    }else if(w.type==='note'){
      add('span','dw-tape');add('h3','dw-title',w.title);add('p','dw-note-text',w.body);flower();
    }else{
      add('div','dw-chain');const pendant=add('div','dw-pendant');picture(w.image,w.role,'dw-avatar',pendant);add('h3','dw-title',w.title);flower();
      const btn=add('button','dw-route',routes[w.route]+'  →');btn.type='button';btn.setAttribute('aria-label','打开'+routes[w.route]);btn.disabled=!context.navigate;btn.onclick=()=>context.navigate?.(w.route);
    }
    return el;
  }
  function grid(items,context={}){
    const el=document.createElement('div');el.className='dw-grid';
    normalize(items).forEach(w=>{const c=card(w,context);c.style.gridColumn='span '+w.width;el.appendChild(c);});return el;
  }
  const appIds=['encounter','worldbooks','dates','gallery','personas','map','memories','forum','stylebooks','settings','wallet','assistant','nurture','snoop','music'];
  const applicationIds=['msg','beauty','live','dungeon',...appIds,'fanfic','games','modelusage'];
  const capability=id=>applicationIds.includes(id)?{kind:'application',removable:false,customCSS:false}:{kind:'widget',removable:true,customCSS:true};
  const originals=[
    ['motto','装饰短句',0,0,0,360,48],['clock','时钟',0,0,48,360,90],['dayProgress','今日进度',0,0,148,360,70],
    ['msg','微信',0,0,234,72,74],['beauty','主题',0,82,234,72,74],['yearDays','年度倒计时',0,0,320,154,74],
    ['character','角色大图',0,168,234,192,160],['record','唱片',0,0,410,180,150],['battery','电量',0,190,410,70,150],
    ['live','直播',0,278,410,74,68],['dungeon','副本',0,278,490,74,68],['message','角色消息卡',0,0,580,360,74],
    ['profile','角色资料',1,0,0,360,180],...appIds.map((id,i)=>[id,['邂逅','世界书','约会','生图','马甲','地图','羁绊','论坛','预设','设置','钱包','助手','养成','查岗','音乐'][i],1,(i%5)*74,188+Math.floor(i/5)*82,64,74]),
    ['photos','照片墙',1,0,446,360,240],['calendar','日期与月历',2,0,20,360,350],['appsCaption','应用标题',2,0,380,360,48],
    ['fanfic','同人',2,0,440,64,74],['games','游戏',2,74,440,64,74],['modelusage','用量统计',2,148,440,64,74]
  ];
  const clamp=(v,min,max,fallback)=>Math.max(min,Math.min(max,Number.isFinite(v)?Math.round(v):fallback));
  // 内置布局预设：只调整页面归属与位置，条目内容、图片、CSS 均保持原样
  // 每项 nodes 形如 [id, page, x, y, w, h]，缺省字段沿用该节点默认值
  // 预设只重排第一屏（锁屏小组件），应用页与日历页维持默认，避免图标互相遮挡
  const presets=[
    {
      id:'default', name:'默认三页', desc:'锁屏、应用、日历，原样不动',
      nodes:null
    },
    {
      id:'clock', name:'时钟优先', desc:'大号时钟与整幅角色，信息块下沉',
      nodes:{
        motto:[0,0,0,360,48],clock:[0,0,56,360,140],dayProgress:[0,0,204,360,64],
        character:[0,0,276,360,220],
        msg:[0,0,504,72,74],beauty:[0,82,504,72,74],yearDays:[0,164,504,196,74],
        record:[0,0,586,176,150],battery:[0,184,586,84,150],
        live:[0,276,586,84,68],dungeon:[0,276,662,84,68],
        message:[0,0,738,360,74]
      }
    },
    {
      id:'hero', name:'角色大图', desc:'角色铺满上半屏，时钟与信息顺次排下',
      nodes:{
        motto:[0,0,0,360,48],character:[0,0,56,360,300],clock:[0,0,364,360,110],
        dayProgress:[0,0,482,360,60],
        msg:[0,0,550,72,74],beauty:[0,82,550,72,74],yearDays:[0,164,550,196,74],
        record:[0,0,632,176,150],battery:[0,184,632,84,150],
        live:[0,276,632,84,68],dungeon:[0,276,708,84,68],
        message:[0,0,784,360,74]
      }
    },
    {
      id:'card', name:'卡片聚焦', desc:'时间与消息卡上移，角色与信息块下排',
      nodes:{
        motto:[0,0,0,360,48],clock:[0,0,56,360,96],dayProgress:[0,0,160,360,64],
        message:[0,0,232,360,74],character:[0,0,314,360,180],
        msg:[0,0,502,72,74],beauty:[0,82,502,72,74],yearDays:[0,164,502,196,74],
        record:[0,0,584,176,150],battery:[0,184,584,84,150],
        live:[0,276,584,84,68],dungeon:[0,276,660,84,68]
      }
    }
  ];
  function box(value={},fallback={x:0,y:0,w:172,h:180,z:1}){
    value=value&&typeof value==='object'?value:{};
    const w=clamp(value.w,48,360,fallback.w),h=clamp(value.h,48,1200,fallback.h);
    return {x:clamp(value.x,0,360-w,fallback.x),y:clamp(value.y,0,3000-h,fallback.y),w,h,z:clamp(value.z,0,100,fallback.z)};
  }
  function layout(raw,items=[]){
    const nodes={};let y=0,x=0,row=0;
    normalize(items).forEach((w,i)=>{
      const width=w.width===2?360:174;
      if(x+width>360){y+=row+12;x=0;row=0;}
      nodes[w.id]=box(raw?.nodes?.[w.id],{x,y,w:width,h:w.height,z:1});
      x+=width+12;row=Math.max(row,w.height);
    });
    const top=items.length?y+row+12:0;
    nodes.profile=box(raw?.nodes?.profile,{x:0,y:top,w:360,h:180,z:0});
    appIds.forEach((id,i)=>nodes[id]=box(raw?.nodes?.[id],{x:(i%5)*74,y:top+188+Math.floor(i/5)*82,w:64,h:74,z:2}));
    nodes.photos=box(raw?.nodes?.photos,{x:0,y:top+446,w:360,h:240,z:0});
    originals.forEach(([id,label,page,x,y,w,h])=>{if(!nodes[id])nodes[id]=box(raw?.nodes?.[id],{x,y,w,h,z:1});});
    for(const [id,b] of Object.entries(nodes)){
      const saved=raw?.nodes?.[id],page=originals.find(v=>v[0]===id)?.[2]??1;
      const caps=capability(id);
      b.page=clamp(saved?.page,0,2,page);b.kind=caps.kind;b.hidden=caps.removable&&saved?.hidden===true;b.css=caps.customCSS?text(saved?.css,20000):'';
    }
    resolveApps(nodes);
    return {version:2,nodes};
  }
  // Keep application hit areas clear of other icons; decorations stay below them.
  function resolveApps(nodes){
    const placed=[];
    for(const id of applicationIds){
      const b=nodes[id];
      if(!b) continue;
      const overlaps=other=>other.page===b.page&&b.x<other.x+other.w&&b.x+b.w>other.x&&b.y<other.y+other.h&&b.y+b.h>other.y;
      while(placed.some(overlaps))b.y=Math.max(...placed.filter(overlaps).map(other=>other.y+other.h))+8;
      placed.push(b);
    }
  }
  // 把预设的页面/位置覆盖到已布局模型上，仅接受已知节点与合法值
  function applyPreset(layoutModel,presetId,items=[]){
    const preset=presets.find(p=>p.id===presetId);
    if(!preset) return layout(layoutModel,items);
    // 从规范基础布局出发，保证同一预设每次都得到相同结果（可重复套用）
    const model=layout(null,items);
    // 保留用户卡片当前的位置，预设只重排系统内置区块
    normalize(items).forEach(w=>{
      const saved=layoutModel?.nodes?.[w.id];
      if(saved&&model.nodes[w.id]) model.nodes[w.id]={...saved};
    });
    if(preset.nodes){
      for(const [id,spec] of Object.entries(preset.nodes)){
        const b=model.nodes[id];
        if(!b) continue;
        const page=clamp(spec[0],0,2,b.page);
        const next=box({x:spec[1],y:spec[2],w:spec[3],h:spec[4]},b);
        next.page=page;next.kind=b.kind;next.hidden=b.hidden;next.css=b.css;
        model.nodes[id]=next;
      }
      resolveApps(model.nodes);
    }
    return model;
  }
  function position(el,b){
    if(!el)return;
    Object.assign(el.style,{left:b.x/3.6+'%',top:b.y+'px',width:b.w/3.6+'%',height:b.h+'px',zIndex:b.z});
    el.style.setProperty('--dw-icon-size',Math.min(72,b.w*.65,b.h*.65)+'px');
  }
  function style(item,css,id){
    if(!item)return;
    if(!capability(id).customCSS)css='';
    item.dataset.cssId=id;
    item.querySelector(':scope > style')?.remove();
    if(!css)return;
    try{const sheet=document.createElement('style');sheet.textContent=root.DesktopCSS.compile(css,id);item.appendChild(sheet);}
    catch(error){item.dataset.cssError=error.message;}
  }
  function pages(containers,raw,items,entries,context){
    const model=layout(raw,items);
    normalize(items).forEach(w=>entries.push([w.id,card(w,context),w.title]));
    containers.forEach((container,i)=>{container.replaceChildren();container.classList.add('dw-canvas');container.id=i===1?'_desktopCanvas':'_desktopCanvas'+i;container.dataset.page=i;});
    for(const [id,node,label] of entries){
      const b=model.nodes[id];if(!b||b.hidden)continue;
      const item=document.createElement('div');item.className='dw-placed'+(applicationIds.includes(id)?' dw-app':'');item.dataset.layoutId=id;item.dataset.label=label;item.dataset.kind=capability(id).kind;
      node.classList.add('dw-content');node.style.margin='0';item.appendChild(node);position(item,b);style(item,b.css,id);containers[b.page].appendChild(item);
    }
    containers.forEach((container,i)=>container.style.height=Math.max(720,...Object.values(model.nodes).filter(b=>b.page===i&&!b.hidden).map(b=>b.y+b.h+24))+'px');
    return model;
  }
  function canvas(container,raw,items,entries,context){
    const model=layout(raw,items),doc=container.ownerDocument;
    container.classList.add('dw-canvas');container.id='_desktopCanvas';container.replaceChildren();
    normalize(items).forEach(w=>entries.push([w.id,card(w,context),w.title]));
    for(const [id,node,label] of entries){
      const item=doc.createElement('div');item.className='dw-placed'+(applicationIds.includes(id)?' dw-app':'');item.dataset.layoutId=id;item.dataset.label=label;item.dataset.kind=capability(id).kind;
      node.classList.add('dw-content');item.appendChild(node);position(item,model.nodes[id]);container.appendChild(item);
    }
    container.style.height=Math.max(720,...Object.values(model.nodes).map(b=>b.y+b.h+24))+'px';
    return model;
  }
  const api={types,routes,image,dateValue,days,normalize,create,move,card,grid,appIds,applicationIds,capability,originals,presets,box,layout,applyPreset,position,canvas,pages,style};
  if(typeof module!=='undefined')module.exports=api;else root.DesktopWidgets=api;
})(typeof window==='undefined'?globalThis:window);
