const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const source = html.slice(html.indexOf('function getContactGroups()'), html.indexOf('function openContactGroups('));
function setup() {
  const ctx = vm.createContext({});
  vm.runInContext(`let activePersonaId='p1', slot='one', next=0;
    const cache={}; const store={get:(k,d)=>cache[slot+k]??d,set:(k,v)=>cache[slot+k]=JSON.parse(JSON.stringify(v))};
    let charList=[{id:'a',bindPersonaId:'p1'},{id:'b',bindPersonaId:'p2'}];
    const getMyChars=()=>charList.filter(c=>c.bindPersonaId===activePersonaId&&!c.isHidden);
    const saveCharList=()=>store.set('charList',charList); const uid=()=>String(++next);
    ${source}`, ctx);
  return code => vm.runInContext(code, ctx);
}
test('group CRUD validates names, protects default and preserves unrelated data', () => {
  const run = setup();
  assert.equal(run('getContactGroups().groups.length'), 1);
  for (const name of ['', ' ', 'x'.repeat(21), '默认分组']) assert.throws(() => run(`changeContactGroup('create',null,${JSON.stringify(name)})`));
  run("changeContactGroup('create',null,'  Friends  ')");
  assert.equal(run('getContactGroups().groups[1].name'), 'Friends');
  assert.throws(() => run("changeContactGroup('create',null,'Friends')"));
  run("changeContactGroup('rename','1','<b>safe</b>');changeContactGroup('move','a','1');store.set('messages',['keep']);store.set('memory',['keep']);");
  assert.equal(run('contactGroupId(charList[0])'), '1');
  for (const action of ['delete','rename']) assert.throws(() => run(`changeContactGroup('${action}','','valid')`));
  run("charList.push({id:'hidden',bindPersonaId:'p1',contactGroupId:'1',isHidden:true},{id:'deleted',bindPersonaId:'p1',contactGroupId:'1',isDeleted:true});charList[1].contactGroupId='1';changeContactGroup('delete','1')");
  assert.equal(run('charList.length'), 4);
  assert.equal(run('charList.filter(c=>c.bindPersonaId==="p1").every(c=>!c.contactGroupId)'), true);
  assert.equal(run('charList[1].contactGroupId'), '1');
  assert.equal(run('store.get("messages")[0]+store.get("memory")[0]'), 'keepkeep');
});
test('orphan and legacy membership are read-only; persona, slot, collapse and JSON roundtrip', () => {
  const run = setup();
  run("charList[0].contactGroupId='orphan'");
  assert.equal(run('contactGroupId(charList[0])'), '');
  assert.equal(run('charList[0].contactGroupId'), 'orphan');
  run("changeContactGroup('create',null,'Friends');changeContactGroup('move','a','1');changeContactGroup('toggle','1');changeContactGroup('toggle','');");
  assert.equal(run('getContactGroups().collapsed.length'), 2);
  run("const backup=JSON.stringify(cache);for(const key of Object.keys(cache))delete cache[key];Object.assign(cache,JSON.parse(backup));charList=store.get('charList');");
  assert.equal(run('contactGroupId(charList[0])'), '1');
  assert.equal(run('getContactGroups().collapsed.length'), 2);
  run("activePersonaId='p2'");
  assert.equal(run('getContactGroups().groups.length'), 1);
  assert.throws(() => run("changeContactGroup('move','a','')"));
  run("activePersonaId='p1';slot='two'");
  assert.equal(run('getContactGroups().groups.length'), 1);
  assert.equal(run('contactGroupId(charList[0])'), '');
  run("slot='one';charList.push({...charList[0],id:'copy'})");
  assert.equal(run('contactGroupId(charList[2])'), '1');
});
test('all inline scripts parse', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
});
