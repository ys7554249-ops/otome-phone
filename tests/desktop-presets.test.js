const test=require('node:test');
const assert=require('node:assert/strict');
const W=require('../desktop-widgets');

test('every builtin preset is discoverable with id, name and description',()=>{
  assert.ok(W.presets.length>=4);
  const ids=new Set();
  for(const preset of W.presets){
    assert.match(preset.id,/^[a-z][a-z0-9-]*$/);
    assert.ok(preset.name&&preset.desc);
    assert.ok(!ids.has(preset.id),'duplicate preset id '+preset.id);
    ids.add(preset.id);
  }
  assert.deepEqual([...ids],['default','clock','hero','card']);
});

test('applying a preset only moves known nodes and leaves card content untouched',()=>{
  const items=[W.create('photo'),W.create('note')];
  const before=JSON.stringify(items);
  const base=W.layout(null,items);
  for(const preset of W.presets){
    const model=W.applyPreset(base,preset.id,items);
    assert.deepEqual(Object.keys(model.nodes).sort(),Object.keys(base.nodes).sort());
    assert.equal(model.version,2);
    assert.equal(JSON.stringify(items),before,'card content must not be mutated');
    for(const [id,box] of Object.entries(model.nodes)){
      assert.ok(['number','undefined'].includes(typeof box.x));
      assert.ok(box.x>=0&&box.x+box.w<=360,id+' x within canvas');
      assert.ok(box.page>=0&&box.page<=2,id+' page within range');
      assert.equal(box.kind,base.nodes[id].kind,id+' keeps capability kind');
    }
  }
});

test('preset keeps user widget nodes and does not invent missing ones',()=>{
  const items=[W.create('note')];
  const base=W.layout({nodes:{w0:{x:12,y:34,w:200,h:240,z:9,page:0}}},items);
  const model=W.applyPreset(base,'focus',items);
  assert.equal(model.nodes.w0.x,12);
  assert.equal(model.nodes.w0.y,34);
  assert.equal(model.nodes.w0.page,0);
  assert.equal(model.nodes.unknown,undefined);
});

test('default preset restores the original three-page layout',()=>{
  const custom=W.layout({nodes:{clock:{x:10,y:900,w:100,h:100,z:5,page:2}}});
  const restored=W.applyPreset(custom,'default');
  assert.deepEqual(restored,W.layout(null));
});

test('unknown preset ids return the layout unchanged',()=>{
  const base=W.layout(null);
  assert.deepEqual(W.applyPreset(base,'does-not-exist'),base);
});

test('applying a preset twice is idempotent',()=>{
  const base=W.layout(null);
  const once=W.applyPreset(base,'clock');
  const twice=W.applyPreset(once,'clock');
  assert.deepEqual(twice,once);
});

test('no two placed nodes overlap on the same page in any preset',()=>{
  for(const preset of W.presets){
    const model=W.applyPreset(W.layout(null),preset.id);
    const nodes=Object.entries(model.nodes);
    for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){
      const [a,ba]=nodes[i],[b,bb]=nodes[j];
      if(ba.page!==bb.page)continue;
      const overlap=ba.x<bb.x+bb.w&&ba.x+ba.w>bb.x&&ba.y<bb.y+bb.h&&ba.y+ba.h>bb.y;
      assert.ok(!overlap,preset.id+': '+a+' overlaps '+b);
    }
  }
});
