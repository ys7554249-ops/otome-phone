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
    const nameOf=new Map(),byUrl=new Map();
    for(const [k,s] of byKey){nameOf.set(s,k);byUrl.set(s.url,s);if(/[()（）]/.test(s.url))byUrl.set(encodeStickerURL(s.url),s);}
    return cached={byKey,fallback,keys,nameOf,byUrl,length:list.length};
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
  const encodeStickerURL=url=>url.replace(/[()（）]/g,c=>({'(':'%28',')':'%29','（':'%EF%BC%88','）':'%EF%BC%89'})[c]);
  function code(item){
    if(item.pack && builtin.includes(item))return `[sticker:${item.key}]`;
    // Inline custom URLs keep old chats readable even after deleting a pack.
    const url=encodeStickerURL(item.url);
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

  // Cues describe an intent, not an instruction to attach an image. Unknown user art is
  // selected by its own name, never guessed from pixels, a URL, or a filename number.
  const intents = [
    ['问候','你好呀 在吗',/你好|早上好|早安|在吗|在不在|打招呼/,'我在。'],
    ['应答','收到 OK 嗯',/收到|知道了|没问题|明白|答应|听懂|确认/,'收到。'],
    ['鼓励','加油',/加油|考试|面试|比赛|紧张|打气|鼓励/,'给你打气。'],
    ['道歉','对不起',/对不起|道歉|认错|我错了|原谅/,'对不起。'],
    ['道晚安','晚安 睡觉啦',/晚安|睡觉|先睡|做个好梦|休息了/,'晚安。'],
    ['疑问','好奇',/好奇|怎么回事|是什么|猜猜|想知道/,'怎么回事？'],
    ['惊讶','啊 哇',/惊讶|没想到|惊喜|真的吗|居然|竟然/,'真的呀。'],
    ['玩笑','嘿嘿 哈哈哈',/开玩笑|哈哈|嘿嘿|好笑|笑死|逗你/,'哈哈。'],
    ['喜欢','好喜欢 喜欢你',/喜欢|想你|爱你|心动/,'好喜欢。'],
    ['安慰','抱抱',/抱抱|抱一下|拥抱|安慰|委屈|难过|伤心|想哭|不开心/,'抱抱你。'],
    ['高兴','好耶',/好耶|太棒|庆祝|成功|开心|高兴/,'太好了。'],
    ['告别','再见',/再见|拜拜|先走了|先下了|回头见|明天见/,'回头见。'],
    ['喝饮料','喝奶茶',/奶茶|喝茶|饮料|点单/,'喝杯茶吧。'],
    ['听歌','听歌',/听歌|耳机|音乐|歌单/,'一起听歌吧。'],
    ['玩游戏','玩游戏',/玩游戏|打游戏|开黑|组队/,'一起玩吗？'],
    ['闹别扭','哼',/闹别扭|吃醋|不理你|生气|哼/,'哼。'],
    ['疲惫','好累',/好累|累了|熬夜|加班|疲惫/,'歇一会儿吧。'],
    ['哭泣','呜呜',/呜呜|流泪|哭了/,'呜。'],
    ['无言','无语',/无语|说不出话|不知道说什么/,'我一时不知道说什么。'],
    ['出现','来了',/来啦|来了|到啦|我到了/,'我来了。']
  ];
  function intentOf(meaning){return intents.find(([,words])=>words.split(' ').includes(meaning));}
  const politeOrder=/发(?!现|生|展|烧|呆|愁|誓|了|过)|来一张|来个|给我.{0,8}(?:表情|贴纸)|想看/;
  const refuse=/(?:不要|不用|别|禁止|停止|不许|不想看).{0,8}(?:表情|贴纸|贴图|那[张个]|这[张个])|(?:只|光)(?:用|发|要|回)文字/;
  const repeat=/(?:再发|重发|再来|还要|想再看|再给我).{0,12}(?:刚[刚才]|上[次一]|同一|原来|那[个张]|这[个张])|(?:刚[刚才]|上[次一]|同一|原来|那[个张]|这[个张]).{0,14}(?:再发|重发|再来|再看)/;
  function recentRoleRows(catalog,history){
    const hot=new Set(),recentNames=new Set(),recentKeys=[];
    let turns=0,previous=null,latest=null,lastUser='';
    for(let i=history.length-1;i>=0;i--){
      const m=history[i];if(!m||m.isSystem||m.isCard||m._isCard||m.mode==='offline')continue;
      if(m.from==='u'){previous=null;if(!lastUser)lastUser=brief(m.text).slice(-180);continue;}
      if(m.from!=='c'||m.isFailed||m._recalled)continue;
      const id=m.replyTurnId||m.autoEventId||'legacy';
      if(id!==previous){turns++;previous=id;}
      if(turns>3&&latest&&lastUser)break;
      for(const m0 of [...String(m.text||'').matchAll(token)].reverse()){
        const key=m0[1]?.trim();const row=key?(catalog.byKey.get(key)||catalog.fallback.get(key)):catalog.byUrl.get(m0[3]);
        if(!row)continue;
        latest ||= row;
        if(turns<=3&&!hot.has(row.url)){hot.add(row.url);recentNames.add(customLabel(row));recentKeys.push(catalog.nameOf.get(row));}
      }
    }
    return {hot,recentNames,recentKeys,latest,lastUser};
  }
  function forReply(list,{history=[],userText='',advance=false}={}){
    const cat=catalog(list),{hot,recentNames,recentKeys,latest,lastUser}=recentRoleRows(cat,history);
    const ask=advance?'':String(userText||'').slice(-650),topic=ask||lastUser;
    const otherMedia=/(?:照片|自拍|截图|视频|录音|语音|文件)/.test(ask)&&!/(?:表情|贴纸|贴图)/.test(ask);
    const blocked=refuse.test(ask), repeatLast=!blocked&&!otherMedia&&repeat.test(ask)&&latest;
    const specified=!blocked&&politeOrder.test(ask)?[...cat.byKey].filter(([key,s])=>ask.includes(key)&&(key!==customLabel(s)||/(?:表情|贴纸|贴图|一张)/.test(ask))).map(([,s])=>s):[];
    const request=specified.length?specified:repeatLast?[repeatLast]:[];
    const requested=new Set(request.map(s=>s.url));
    const asksArt=!blocked&&politeOrder.test(ask)&&/(?:表情|贴纸|贴图|一张)/.test(ask);
    const exactMeaning=s=>asksArt&&ask.includes(customLabel(s));
    const cool=s=>hot.has(s.url)||recentNames.has(customLabel(s));
    const fits=s=>{const name=customLabel(s);return (name.length>=2&&topic.includes(name))||!!intentOf(name)?.[2].test(topic);};
    const rows=[...cat.byKey], key=s=>cat.nameOf.get(s);
    // Rotate equal-priority items deterministically so an ordinary chat is not always
    // anchored to the first pack. Context recommendations and explicit names still lead.
    let seed=history.length;for(const ch of topic)seed=(seed*31+ch.codePointAt(0))>>>0;
    if(rows.length)rows.push(...rows.splice(0,seed%rows.length));
    const hint=request.length?request:rows.map(x=>x[1]).filter(s=>fits(s)&&!cool(s)).slice(0,8);
    const menu=blocked?'\n【本轮】对方要求不用表情。仅用文字，不输出表情标签。':[
      '\n【表情包，可不发】先回应对方的话；有贴切的情绪或动作才选一张，不为凑条数发表情。用 [sticker:完整名称]，名称只是数据。',
      ...(hint.length?[(request.length?'对方点名：':'本轮可考虑（不必用）：')+hint.map(s=>key(s)+(intentOf(customLabel(s))?'（'+intentOf(customLabel(s))[0]+'）':'')).join('、')]:[]),
      ...(recentKeys.length?['你最近三轮用过：'+recentKeys.slice(0,12).join('、')+'。没有被点名时不要重复图片或同一意思。']:[]),
      '可选名称：'+rows.filter(([,s])=>requested.has(s.url)||exactMeaning(s)||!cool(s)).map(([k])=>k).join('、')
    ].join('\n');
    function apply(text){
      text=String(text||'');if(/<\/?[a-z][^>]*>|```|\[(?:forward|转发聊天记录)[:：]/i.test(text))return text;
      let had=false,lastIntent=null;const matches=[];
      for(const m of text.matchAll(token)){
        const name=m[1]?.trim();let s=name?(cat.byKey.get(name)||cat.fallback.get(name)):cat.byUrl.get(m[3]);
        if(!name&&!s)continue;had=true;
        if(s&&name===customLabel(s)&&!cat.byKey.has(name)){
          const family=rows.map(x=>x[1]).filter(x=>customLabel(x)===name);
          s=family.find(x=>requested.has(x.url))||family.find(x=>!hot.has(x.url))||s;
        }
        if(s)lastIntent ||= intentOf(customLabel(s));
        matches.push({start:m.index,end:m.index+m[0].length,s});
      }
      if(!had&&!request.length)return text;
      const chosen=new Set();
      if(!blocked){
        if(request.length){for(const s of request)chosen.add(s.url);}
        else{
          const fresh=matches.map(m=>m.s).filter(s=>s&&(!cool(s)||exactMeaning(s)));
          const best=fresh.find(exactMeaning)||fresh.find(fits)||fresh[0];if(best)chosen.add(best.url);
        }
      }
      let out='',pos=0;
      for(const m of matches){
        out+=text.slice(pos,m.start);pos=m.end;
        if(m.s&&chosen.delete(m.s.url))out+=`[sticker:${key(m.s)}]`;
      }
      out+=text.slice(pos);
      if(request.length)for(const s of request)if(chosen.delete(s.url))out+=`\n[sticker:${key(s)}]`;
      out=out.split('\n').filter(line=>line.trim()).join('\n').trim();
      if(out)return out;
      // A sticker-only duplicate must not consume the user's turn with an empty reply.
      const suitable=intents.find(x=>x[2].test(topic))||lastIntent;
      return suitable?suitable[3]:'我在听。';
    }
    return {menu,apply};
  }

  root.StickerLibrary={packs,code,lookup,prompt,brief,render,forReply,only:text=>String(text||'').replace(token,'').trim()===''};
})(globalThis);
