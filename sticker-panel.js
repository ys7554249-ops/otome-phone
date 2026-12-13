(function(root){
  'use strict';
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const groupOf=item=>String(item.group||'').trim();
  const display=name=>name||'未分组';
  const labelOf=file=>file.name.replace(/\.[a-z0-9]{1,8}$/i,'').trim();
  function dataUrl(file){
    return new Promise((resolve,reject)=>{
      const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=r.onabort=reject;r.readAsDataURL(file);
    });
  }
  async function picture(f){
    const raw=await dataUrl(f);
    if(!StickerImport.validUrl(raw))throw Error('图片格式不支持');
    // Never flatten GIFs or animated WebP. Preserve alpha when resizing large photos.
    if(f.size<=1.2*1024*1024||!/^image\/(?:jpeg|png)$/i.test(f.type))return raw;
    try{
      const im=new Image();im.src=raw;await im.decode();
      const canvas=document.createElement('canvas'),scale=Math.min(512/im.width,512/im.height,1);
      canvas.width=Math.max(1,Math.round(im.width*scale));canvas.height=Math.max(1,Math.round(im.height*scale));
      canvas.getContext('2d').drawImage(im,0,0,canvas.width,canvas.height);
      const resized=canvas.toDataURL('image/webp',.88);
      return resized.length<raw.length&&StickerImport.validUrl(resized)?resized:raw;
    }catch(e){return raw}
  }
  function mount(mb,close,api){
    const {packs}=StickerLibrary;
    const $=sel=>mb.querySelector(sel);
    let list=api.read(),empty=api.empty(),tab=list.length||empty.length?'mine':'blue';
    let filter=null,mode='browse',busy=false,draft='',target='',selection=new Set();
    const seenGroups=()=>[...new Set([...list.map(groupOf),...empty])];
    const valid=()=>mb.isConnected&&api.valid()&&api.read()===list;
    const msg=text=>{if(valid())api.notify(text)};
    const box=mb.closest('.modal-box');box.classList.add('ot-stickers');
    box.setAttribute('role','dialog');box.setAttribute('aria-label','表情包');
    const btn=(id,text,cl='')=>`<button type="button" id="_stk_${id}" class="${cl}">${text}</button>`;
    const on=(id,fn)=>{const el=$('#_stk_'+id);if(el)el.onclick=()=>{if(!busy&&valid())return fn()}};
    const change=(next,view='mine')=>{mode=next;tab=view;selection.clear();draw()};
    const pick=(id,title,options,extra='')=>`<select id="_stk_${id}" aria-label="${title}">${extra}${options.map(g=>`<option value="${esc(g)}">${esc(display(g))}</option>`).join('')}</select>`;
    const input=(id,hint,value='')=>`<input id="_stk_${id}" type="text" aria-label="${hint}" placeholder="${hint}" value="${esc(value)}" maxlength="40" autocomplete="off">`;
    const groupsForInput=(id,all)=>pick(id,'选择已有分组',all.filter(Boolean),'<option value="">选择已有组</option>');
    const title={import:'导入表情',groups:'分组管理',select:'批量管理',auto:'智能分组预览',move:'移动表情',rename:'修改含义'};
    const selectedRows=()=>list.map((s,i)=>({s,i})).filter(({s})=>filter===null||filter===groupOf(s));
    function draw(){
      const all=seenGroups();
      if(filter!==null&&!all.includes(filter))filter=null;
      const mine=tab==='mine',sel=mode==='select',browse=mode==='browse',pack=packs.find(p=>p.id===tab);
      const rows=mine?selectedRows():(pack?.items||[]).map((s,i)=>({s,i}));
      const counts=new Map();for(const s of list){const g=groupOf(s);counts.set(g,1+(counts.get(g)||0))}
      const previews=mode==='auto'?StickerImport.suggest(list):[];
      mb.innerHTML=`<div class="stk-head"><strong>${title[mode]||'表情包'}</strong>
       <span>${sel?`已选 ${selection.size} 张`:browse?(mine?`${list.length} 张 · ${all.length} 组`:`内置 · ${rows.length} 张`):''}</span>
       ${browse?btn('import','＋ 导入','stk-accent'):btn('back',sel?'完成':'返回','stk-muted')}
       <button class="stk-close" id="_stk_close" type="button" aria-label="关闭">×</button></div>
      ${browse?`<div class="stk-tabs">${packs.map(p=>`<button type="button" data-stk-pack="${p.id}" aria-pressed="${tab===p.id}">${p.items[0]?`<img src="${p.items[0].url}" alt="">`:''}${p.name}</button>`).join('')}<button type="button" id="_stk_mine" aria-pressed="${mine}">我的表情</button></div>`:''}
      ${mine&&(browse||sel)&&all.length?`<div class="stk-scroll"><button type="button" data-filter="-1" aria-pressed="${filter===null}">全部</button>${all.map((g,i)=>`<button type="button" data-filter="${i}" aria-pressed="${g===filter}">${esc(display(g))} <small>${counts.get(g)||0}</small></button>`).join('')}</div>`:''}
      <div id="_sticker_list" class="stk-grid" ${browse||sel?'':'hidden'}>${browse||sel?rows.map(({s,i})=>`<div class="stk-tile">
       <button type="button" class="_stk_send" data-i="${i}" aria-label="${esc(s.meaning)}" ${sel?`aria-pressed="${selection.has(i)}"`:''}>
        ${StickerImport.validUrl(s.url)?`<img loading="lazy" alt="${esc(s.meaning)}">`:'<span>图片无效</span>'}
        ${mine?`<span>${esc(s.meaning)}</span>`:''}</button>
        ${sel?`<input type="checkbox" aria-label="选中 ${esc(s.meaning)}" class="_stk_cb" data-i="${i}" ${selection.has(i)?'checked':''}>`:''}</div>`).join('')||`<div class="stk-empty">${mine?'这里还没有表情<br>点右上角「导入」添加图片或链接':'内置图片没有加载成功，请刷新页面'}</div>`:''}</div>
      <div class="stk-bar" ${browse&&mine?'':'hidden'}>${btn('selmode','批量管理')}${btn('groups','分组管理')}${btn('autogroup','智能分组')}</div>
      ${sel?`<div class="stk-bar">${btn('selectall','本页全选')}${btn('meaning','改含义')}${btn('move','移动到')}${btn('delbatch','删除','stk-danger')}</div>`:''}
      ${forms(all,previews)}<div class="stk-status" aria-live="polite"></div>`;
      bind(rows,all,previews);
    }
    function forms(all,previews){
      if(mode==='move')return `<div class="stk-form"><p>把选中的 ${selection.size} 张表情移到</p>${groupsForInput('destination',all)}${input('to','已有组名或新组名')}${btn('applymove','确认移动','stk-accent')}</div>`;
      if(mode==='rename')return `<div class="stk-form"><p>角色会根据含义选择这张表情</p>${input('newname','表情含义',list[[...selection][0]].meaning)}${btn('applyname','保存含义','stk-accent')}</div>`;
      if(mode==='groups')return `<div class="stk-form"><div class="stk-line">${input('newgroup','给新组起个名字')}${btn('create','新建分组','stk-accent')}</div>
        ${all.length?`<p>管理已有分组</p>${pick('source','待管理分组',all)}
        <div class="stk-line">${input('newtitle','新的组名')}${btn('retitle','改名')}</div>
        <div class="stk-line">${pick('mergeinto','合并到',all)}${btn('merge','合并到此组')}</div>
        <div class="stk-line">${btn('removegroup','解散组 · 保留图片')}${btn('deletegroup','删除整组','stk-danger')}</div>`:'<p>也可在导入时直接填写新组名。</p>'}
        <hr><div class="stk-line">${btn('backup','导出我的表情')}${btn('clearall','清空我的表情','stk-danger')}</div></div>`;
      if(mode==='auto')return `<div class="stk-form">${previews.length?`<p>建议移动 ${previews.length} 张，取消勾选可保留原组。</p><div class="stk-changes">${previews.map(({index,group},i)=>`<label><input class="stk-proposal" type="checkbox" checked value="${i}"><span>${esc(list[index].meaning)}<small>${esc(display(groupOf(list[index])))} → ${esc(group)}</small></span></label>`).join('')}</div>${btn('applyauto','应用勾选的调整','stk-accent')}`:'<p>没有可自动整理的表情。可以在「批量管理」中选择图片，移动到指定分组。</p>'}</div>`;
      if(mode!=='import')return '';
      return `<div class="stk-form"><b>放到哪个组？</b>
        <div class="stk-line">${input('grp','新组名或留空',target)}${groupsForInput('existing',all)}</div>
        <p>留空时，同批图片归一组，文本按文件名分组，JSON 保留原分组。</p>
        <div class="stk-line">${btn('import_img','导入图片')}${btn('import_txt','导入文本')}${btn('import_json','导入 JSON')}</div>
        <hr><b>粘贴链接或 JSON</b><textarea id="_stk_bulk" rows="4" aria-label="表情包内容" placeholder="开心 https://…/01.png&#10;(晚安:https://…/02.gif)">${esc(draft)}</textarea>
        ${btn('add','提取并添加','stk-accent')}${btn('export_json','导出我的表情 · JSON','stk-link')}</div>`;
    }
    function setBusy(value,text=''){
      busy=value;mb.setAttribute('aria-busy',String(value));
      mb.querySelectorAll('button,input,select,textarea').forEach(el=>el.disabled=value);
      $('.stk-status').textContent=text;
    }
    async function commit(next,message,focus=null,meta=[...empty,...list.filter(s=>s.manualGroup).map(groupOf)]){
      if(!valid())return;
      const used=new Set(next.map(groupOf));
      const unfilled=[...new Set(meta.filter(g=>g&&!used.has(g)))];
      setBusy(true,'正在保存…');
      try{
        if(!await api.save(list,next,unfilled))return;
        list=next;empty=unfilled;
        if(!valid())return;
        filter=focus;target='';draft='';setBusy(false);change('browse');msg(message);
      }catch(err){
        if(valid())msg('没有保存成功，请检查存储空间后重试。原有表情已保留。');
      }finally{if(mb.isConnected)setBusy(false)}
    }
    function confirm(text,run){api.confirm(text,()=>{if(valid()&&!busy)run()})}
    function backup(){
      if(!list.length&&!empty.length)return msg('还没有自定义表情');
      const url=URL.createObjectURL(new Blob([JSON.stringify({stickers:list.map(s=>({...s,manualGroup:s.manualGroup===true})),emptyGroups:empty},null,2)],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download=`stickers_${Date.now()}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    function nextAlbum(files){
      const g=StickerImport.stem('',labelOf(files[0]));
      const base=(g&&files.every(f=>StickerImport.stem('',labelOf(f))===g)?g:'相册表情').slice(0,36);
      const used=new Set(seenGroups());let group=base,i=1;
      while(used.has(group))group=base+' '+(++i);
      return group;
    }
    async function add(kind,files,content,group){
      if(!valid()||busy)return;
      let items=[],invalid=0,fallback='',extra=[];
      setBusy(true,'正在读取…');
      try{
        if(kind==='img'){
          fallback=nextAlbum(files);
          for(const [i,f] of files.entries()){
            if(!valid())return;
            $('.stk-status').textContent=`正在读取图片 ${i+1} / ${files.length}`;
            try{items.push({meaning:labelOf(f)||`表情${i+1}`,url:await picture(f)})}catch(e){invalid++}
          }
        }else{
          if(files)content=await files[0].text();
          if(!valid())return;
          const text=content.trim();
          if(!text)return msg('请粘贴链接或选择有内容的文件');
          const json=kind==='json'||/\.json$/i.test(files?.[0].name||'');
          ({items,invalid}=StickerImport.parse(text,{jsonOnly:json}));
          if(/^[\[{]/.test(text)){
            try{
              const obj=JSON.parse(text);kind='json';
              if(!group&&Array.isArray(obj?.emptyGroups))extra=obj.emptyGroups.filter(g=>typeof g==='string'&&g.trim()).map(g=>g.trim());
            }catch(e){/* Plain text may start with Markdown. */}
          }
          if(files&&kind==='txt')fallback=labelOf(files[0]);
        }
        if(!valid())return;
        // Object URLs expire on reload. Save a durable snapshot instead.
        for(const item of items){
          if(!/^blob:/i.test(item.url))continue;
          try{const response=await fetch(item.url);if(!response.ok)throw Error();item.url=await dataUrl(await response.blob())}
          catch(e){item.url=''}
          if(!valid())return;
        }
        const out=StickerImport.merge(list,items,{target:group,fallback,kind});
        const failed=invalid+out.invalid;
        const summary=[out.added?`已导入 ${out.added} 张`:'',out.duplicates?`${out.duplicates} 张已存在，未重复导入`:'',failed?`${failed} 项无效`:''].filter(Boolean).join(' · ');
        if(!out.added&&!extra.length)return msg(summary||'没有找到有效的图片链接');
        return await commit(out.list,summary||'已恢复空分组',group||null,[...empty,...extra]);
      }catch(e){msg('导入未完成，'+(e.message||'请检查文件格式'))}
      finally{if(mb.isConnected)setBusy(false)}
    }
    function bind(rows,all,previews){
      on('close',close);
      on('back',()=>{if(mode==='move'||mode==='rename'){mode='select';draw()}else change('browse',tab)});
      on('import',()=>{target=tab==='mine'&&filter||'';change('import',tab)});
      on('mine',()=>change('browse'));
      mb.querySelectorAll('[data-stk-pack]').forEach(el=>el.onclick=()=>{if(valid()&&!busy)change('browse',el.dataset.stkPack)});
      mb.querySelectorAll('[data-filter]').forEach(el=>el.onclick=()=>{filter=all[+el.dataset.filter]??null;draw()});
      $('.stk-scroll [aria-pressed=true]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
      mb.querySelectorAll('._stk_send').forEach((el,n)=>{
        const {s,i}=rows[n];const image=el.querySelector('img');
        if(image)image.src=s.url;
        const cb=el.parentElement.querySelector('input');
        if(cb)cb.onchange=()=>{
          if(cb.checked)selection.add(i);else selection.delete(i);
          el.setAttribute('aria-pressed',String(cb.checked));
          $('.stk-head span').textContent=`已选 ${selection.size} 张`;
        };
        el.onclick=()=>{
          if(!valid()||busy)return;
          if(mode==='select'){cb.click();return}
          if(mode!=='browse'||!image)return;
          api.send(StickerLibrary.code(s));close();
        };
      });
      on('groups',()=>change('groups'));
      on('selmode',()=>change('select'));
      on('autogroup',()=>change('auto'));
      on('applyauto',()=>{
        const moves=new Map();
        mb.querySelectorAll('.stk-proposal:checked').forEach(el=>{const p=previews[+el.value];moves.set(p.index,p.group)});
        if(!moves.size)return msg('请勾选要移动的表情');
        return commit(list.map((s,i)=>moves.has(i)?{...s,group:moves.get(i)}:s),`已调整 ${moves.size} 张`);
      });
      on('selectall',()=>{
        const clear=rows.every(({i})=>selection.has(i));
        for(const {i} of rows)clear?selection.delete(i):selection.add(i);
        draw();
      });
      on('delbatch',()=>{
        if(!selection.size)return msg('请先选择表情');
        confirm(`删除选中的 ${selection.size} 张表情？此操作不可撤销。`,()=>commit(list.filter((s,i)=>!selection.has(i)),'已删除',filter));
      });
      on('move',()=>{if(!selection.size)return msg('请先选择表情');mode='move';draw()});
      on('meaning',()=>{if(selection.size!==1)return msg('请选择一张表情修改含义');mode='rename';draw()});
      on('applyname',()=>{
        const name=$('#_stk_newname').value.trim();if(!name)return msg('请填写表情含义');
        return commit(list.map((s,i)=>selection.has(i)?{...s,meaning:name}:s),'已修改含义',filter);
      });
      if($('#_stk_destination'))$('#_stk_destination').onchange=e=>$('#_stk_to').value=e.target.value;
      on('applymove',()=>{
        const g=$('#_stk_to').value.trim();if(!g)return msg('请选择或填写组名');
        return commit(list.map((s,i)=>selection.has(i)?{...s,group:g,manualGroup:true}:s),`已移动 ${selection.size} 张`,g);
      });
      on('backup',backup);on('export_json',backup);
      on('clearall',()=>confirm('清空当前存档下的自定义表情与分组？内置表情和已发消息会保留。此操作不可撤销。',()=>commit([],'已清空我的表情',null,[])));
      on('create',()=>{
        const g=$('#_stk_newgroup').value.trim();if(!g||all.includes(g)||g==='未分组')return msg('请填写不重复的组名');
        return commit(list.slice(),`已新建「${g}」`,g,[...empty,g]);
      });
      const source=$('#_stk_source');
      if(source){
        if(filter!==null)source.value=filter;
        source.onchange=()=>{
          const to=$('#_stk_mergeinto');
          to.value=all.find(g=>g!==source.value)??source.value;
          $('#_stk_newtitle').value='';
        };source.onchange();
        const except=g=>empty.filter(name=>name!==g);
        const replace=(g,next,notice)=>commit(list.map(s=>groupOf(s)===g?{...s,group:next,manualGroup:!!next}:s),notice,next,[...except(g),next]);
        on('retitle',()=>{
          const to=$('#_stk_newtitle').value.trim();if(!to||all.includes(to)||to==='未分组')return msg('请填写不重复的新组名');
          return replace(source.value,to,'已修改组名');
        });
        on('merge',()=>{
          const g=source.value,to=$('#_stk_mergeinto').value;
          if(g===to)return msg('请选两个不同的组');
          confirm(`把「${display(g)}」合并到「${display(to)}」？所有图片都会保留。`,()=>replace(g,to,'已合并分组'));
        });
        on('removegroup',()=>{
          const g=source.value;if(!g)return msg('这些表情已经是未分组');
          confirm(`解散「${g}」？其中的图片会移到未分组。`,()=>replace(g,'','已解散分组'));
        });
        on('deletegroup',()=>{
          const g=source.value,count=list.filter(s=>groupOf(s)===g).length;
          confirm(`删除「${display(g)}」和组内 ${count} 张表情？此操作不可撤销。`,()=>commit(list.filter(s=>groupOf(s)!==g),'已删除分组',null,except(g)));
        });
      }
      const group=$('#_stk_grp'),paste=$('#_stk_bulk');
      if(!group)return;
      group.oninput=()=>{target=group.value;$('#_stk_existing').value=''};
      paste.oninput=()=>{draft=paste.value};
      $('#_stk_existing').onchange=e=>target=group.value=e.target.value;
      on('add',()=>add('paste',null,paste.value,group.value.trim()));
      const types={txt:'.txt,.md,.csv,.log,.json,text/plain,application/json',json:'.json,application/json',img:'image/*'};
      for(const [kind,accept] of Object.entries(types))on('import_'+kind,()=>{
        const picker=document.createElement('input');picker.type='file';picker.accept=accept;picker.multiple=kind==='img';
        const to=group.value.trim();
        picker.onchange=e=>{const files=Array.from(e.target.files||[]);if(files.length)return add(kind,files,'',to)};
        picker.click();
      });
    }
    draw();
  }
  root.StickerPanel={mount};
})(globalThis);
