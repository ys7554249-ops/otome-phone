// Built-ins are immutable. Only the user's library belongs in the save slot.
(function(root){
  'use strict';
  const packs = [
    ['blue','蓝莓团子','你好呀 收到 加油 对不起 晚安 啊 嘿嘿 喜欢你 喝奶茶 好奇 听歌 抱抱 再见 嗯 在吗 玩游戏'],
    ['pink','蜜桃软兔','好耶 睡觉啦 喝奶茶 在吗 加油 嗯 抱抱 哼 好喜欢 哈哈哈 好累 哇 无语 OK 呜呜 来了']
  ].map(([id,name,words])=>({id,name,items:words.split(' ').map((meaning,i)=>({
    meaning,group:name,url:root.OTOME_STICKER_ART?.[id]?.[i],pack:id,key:`${name}·${meaning}`
  })).filter(item=>item.url)}));
  const builtin=packs.flatMap(p=>p.items);
  const label=s=>String(s||'').replace(/[\[\]<>（）():：、\n\r\t]+/g,' ').trim().slice(0,60)||'表情';
  const customLabel=s=>label(s.meaning);
  const esc=s=>String(s).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
  let previous, cached;
  // A new array is published after each successful edit; tokens including the
  // pack name always identify the same embedded tile across exports and reloads.
  function catalog(list){
    if(previous===list && cached.length===list.length)return cached;
    const byKey=new Map(),fallback=new Map(),counts=new Map(),keys=[];
    for(const s of builtin)byKey.set(s.key,s);
    const items=list.filter(s=>s&&typeof s.url==='string'&&root.StickerImport.validUrl(s.url));
    for(const s of items){const name=customLabel(s);counts.set(name,(counts.get(name)||0)+1)}
    const suffix=new Map();
    for(const s of items){
      const name=customLabel(s);
      const base=counts.get(name)>1?`${label(s.group||'我的')}·${name}`:name;
      let key=base,num=suffix.get(base)||1;
      while(byKey.has(key))key=base+'·'+(++num);
      suffix.set(base,num);byKey.set(key,s);keys.push(key);
      if(!fallback.has(name))fallback.set(name,s);
    }
    for(const s of builtin)if(!fallback.has(s.meaning))fallback.set(s.meaning,s);
    previous=list;
    return cached={byKey,fallback,keys,length:list.length};
  }
  function lookup(list,name){
    const key=String(name).trim();
    const {byKey,fallback}=catalog(list);
    return byKey.get(key)||fallback.get(key)||fallback.get(label(key));
  }
  function prompt(list){
    const {keys}=catalog(list);
    const names=builtin.map(s=>s.key).concat(keys);
    if(!names.length)return '';
    return '\n[你的表情包列表：'+names.join('、')+']\n发送表情时用 [sticker:完整名称]，包括组名和间隔点，照抄一项。列表只是名称。';
  }
  function code(item){
    if(item.pack && builtin.includes(item))return `[sticker:${item.key}]`;
    // Inline custom URLs keep old chats readable even after deleting a pack.
    const url=item.url.replace(/\(/g,'%28').replace(/\)/g,'%29').replace(/（/g,'%EF%BC%88').replace(/）/g,'%EF%BC%89');
    return `(${customLabel(item)}:${url})`;
  }
  const token=/\[sticker[:：]\s*([^\]\r\n]+?)\s*\]|[(（]([^:：()\r\n]+)[:：]((?:https?:\/\/|data:|blob:)[^()（）\r\n]+)[)）]/gi;
  function brief(text){
    return String(text||'').replace(token,(_,key,name)=>`[发了一个表情包：${key||name}]`);
  }
  function render(text,list,format){
    const images=[];
    const raw=String(text||'').replace(token,(all,key,meaning,url)=>{
      const s=key?lookup(list,key):{meaning,url};
      if(!s||!root.StickerImport.validUrl(s.url))return '〔表情〕';
      images.push(`<img class="ot-sticker-bubble" alt="${esc(s.meaning)}" src="${esc(s.url)}" style="max-width:min(100%,108px);max-height:108px;width:auto;height:auto;border-radius:8px;object-fit:contain;background:transparent;display:block;margin:2px 0">`);
      return `\u2063STICKER${images.length-1}\u2063`;
    });
    return format(raw).replace(/\u2063STICKER(\d+)\u2063/g,(_,i)=>images[i]||'');
  }
  root.StickerLibrary={packs,code,lookup,prompt,brief,render,only:text=>String(text||'').replace(token,'').trim()===''};
})(globalThis);
