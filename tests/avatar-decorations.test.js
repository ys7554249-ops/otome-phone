const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const test=require('node:test');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
function setup(){
  const ctx=vm.createContext({Blob,URL,fetch,setTimeout:()=>{},isN:()=>false,uid:()=> 'test',I:{rose:()=>'<svg></svg>'}});
  vm.runInContext(html.slice(html.indexOf('const AVATAR_DECORATIONS='),html.indexOf('// ===== 通用LLM调用')),ctx);
  return code=>vm.runInContext(code,ctx);
}
test('legacy avatars retain identical markup; only explicit owners receive decoration',()=>{
  const run=setup();
  assert.equal(run('avatarEl({avatar:""},30)'),run('avatarEl("",30)'));
  assert.equal(run('Object.keys(AVATAR_DECORATIONS).length'),4);
  for(const source of ['cloud','moon','cat','bloom'])assert.match(run(`avatarEl({avatar:'',avatarDecoration:{kind:'builtin',source:'${source}'}},30)`),/avatar-decorated.*pointer-events:none/);
  assert.doesNotMatch(run('avatarEl({avatar:"",avatarDecoration:{kind:"builtin",source:"toString"}},30)'),/avatar-decorated/);
});
test('normalization clamps finite numbers, validates references, creates independent copies',()=>{
  const run=setup();
  assert.equal(run('normalizeAvatarDecoration(null)'),null);
  assert.equal(run('normalizeAvatarDecoration({kind:"upload",source:"https://example.com/image.png"})'),null);
  assert.equal(run('JSON.stringify(normalizeAvatarDecoration({kind:"builtin",source:"cat",scale:999,x:-100,y:100}))'),' {"kind":"builtin","source":"cat","scale":120,"x":-8,"y":8}'.trim());
  assert.equal(run('normalizeAvatarDecoration({kind:"builtin",source:"cat",scale:NaN}).scale'),100);
  assert.equal(run('const a={kind:"builtin",source:"cat"};const b=normalizeAvatarDecoration(a);b.x=8;a.x'),undefined);
});
test('real upload validator rejects invalid files before decoding',async()=>{
  const run=setup();
  await assert.rejects(run('decodeAvatarDecoration({type:"image/jpeg",size:1})'),/PNG/);
  await assert.rejects(run('decodeAvatarDecoration({type:"image/png",size:6000000})'),/5MB/);
  await assert.rejects(run('decodeAvatarDecoration({type:"image/png",size:0})'),/5MB/);
});
test('portable builtin roundtrip and missing uploaded image error',async()=>{
  const run=setup();
  assert.equal((await run('importAvatarDecoration({kind:"builtin",source:"moon",x:99})')).x,8);
  assert.equal((await run('exportAvatarDecoration({kind:"builtin",source:"moon"})')).source,'moon');
  run('globalThis.loadImage=async()=>""');
  await assert.rejects(run('exportAvatarDecoration({kind:"upload",source:"img_missing"})'),/缺失/);
});
test('all inline scripts parse',()=>{for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(match[1]);});
