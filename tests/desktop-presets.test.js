const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
let JSDOM;
try{({JSDOM}=require('jsdom'));}catch{({JSDOM}=require(path.join(execFileSync('npm',['root','-g'],{encoding:'utf8'}).trim(),'jsdom')));}
const W=require('../desktop-widgets');

test('desktop no longer exposes incompatible built-in layout presets',()=>{
  assert.equal('presets' in W,false);
  assert.equal('applyPreset' in W,false);
});

test('layout preserves the three semantic pages without preset rewriting',()=>{
  const model=W.layout(null,[]);
  assert.equal(model.nodes.clock.page,0);
  assert.equal(model.nodes.profile.page,1);
  assert.equal(model.nodes.calendar.page,2);
  assert.equal(model.version,2);
});

test('layout preserves saved user positions and custom widget page placement',()=>{
  const item={...W.create('weather'),id:'w-weather'};
  const model=W.layout({nodes:{'w-weather':{x:12,y:34,w:174,h:180,z:4,page:2}}},[item]);
  assert.deepEqual(model.nodes['w-weather'],{x:12,y:34,w:174,h:180,z:4,page:2,kind:'widget',hidden:false,css:''});
});

test('layout has no overlaps between application hit areas',()=>{
  const model=W.layout(null);
  for(const id of W.applicationIds){
    const b=model.nodes[id];
    for(const otherId of W.applicationIds){
      if(id===otherId)continue;
      const a=model.nodes[otherId];
      assert.ok(a.page!==b.page||a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y,id+' overlaps '+otherId);
    }
  }
});

test('new widgets have independent types, defaults and renderable cards',()=>{
  const dom=new JSDOM('<!doctype html><html><body></body></html>');
  const previous=global.document;global.document=dom.window.document;
  for(const type of ['weather','quote','plan','music']){
    const item=W.create(type);
    assert.equal(item.type,type);
    assert.ok(item.title);
    assert.ok(W.card(item).classList.contains('dw-'+type));
  }
  global.document=previous;
});
