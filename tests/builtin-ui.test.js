const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const appHTML = read('index.html');
const ctx = vm.createContext({document:{documentElement:{dataset:{},style:{setProperty(){}}}}});
for(const file of ['builtin-art.js','builtin-ui.js'])vm.runInContext(read(file),ctx);
const {OtomeUI:ui,OtomeArt:art}=ctx;

test('the four icon sheets give 77 embedded tiles and 22 distinct launchers each',()=>{
  assert.equal(ui.labels.length,22);
  assert.equal(new Set(ui.iconIds).size,77);
  for(const id of ui.iconIds) assert.match(art[id],/^data:image\/webp;base64,UklGR/);
  for(const pack of Object.keys(ui.packs)){
    const ids=ui.labels.map(label=>ui.iconId(pack,label));
    assert.equal(new Set(ids).size,22);
    assert.ok(ids.every(id=>ui.iconIds.includes(id)));
  }
  assert.ok(appHTML.includes(ui.labels.map(label=>`'${label}'`).join(',')));
});

test('theme defaults, manual picks and upload priority are independent and reversible',()=>{
  const t=ui.catalog[0],look=ui.normalize(null);
  assert.equal(ui.resolve(t,look,'主题'),art.petal2);
  assert.equal(ui.resolve(t,look,'直播'),art.petal3);
  assert.equal(ui.resolve(t,look,'副本'),art.petal4);
  const raw={pack:'kitty',picks:{微信:'lace1'}};
  const draft=ui.normalize(raw);
  assert.equal(ui.resolve(t,draft,'微信','user-image'),'user-image');
  draft.uploads=false;
  assert.equal(ui.resolve(t,draft,'微信','user-image'),art.lace1);
  assert.equal(ui.resolve(ui.catalog[1],draft,'主题'),art.kitty16);
  delete draft.picks['微信'];
  assert.equal(ui.resolve(t,draft,'微信'),art.kitty1);
  assert.equal(raw.picks['微信'],'lace1');
  assert.equal(ui.resolve(t,ui.normalize({pack:'classic'}),'微信'),'');
  assert.equal(ui.resolve(null,ui.normalize(null),'微信'),'');
});

test('only known pack names and matching app and tile IDs survive import',()=>{
  const clean=ui.normalize({pack:'constructor',picks:{陌生:'lace1',微信:'<tag>',主题:'petal25'}});
  assert.equal(clean.pack,'auto');
  assert.deepEqual({...clean.picks},{主题:'petal25'});
  assert.equal(ui.get('__proto__'),undefined);
  assert.equal(ui.normalize('unknown').uploads,true);
});

test('six themes have separate day and night surfaces and safe mode restores classic rendering',()=>{
  const themes={sakura:{name:'樱花'}};ui.register(themes);
  assert.equal(ui.catalog.length,6);
  assert.equal(Object.keys(themes).length,7);
  for(const t of ui.catalog){
    assert.match(art[t.id+0],/^data:image\/webp/);
    assert.match(art[t.id+1],/^data:image\/webp/);
    assert.notEqual(themes[t.key].home[1],themes[t.key].home[3]);
    for(const night of [false,true]){
      ui.sync(t.key,night,false);
      assert.equal(ctx.document.documentElement.dataset.ui,t.id);
      assert.notEqual(ui.bubble(true,night,t.key).bg,ui.bubble(false,night,t.key).bg);
      assert.ok(ui.avatar(34,''));assert.equal(ui.avatar(34,'custom'),'');
    }
    ui.sync(t.key,true,true);
    assert.equal(ui.avatar(34,''),'');assert.equal(ui.bubble(true,true,t.key),null);
    assert.equal(ctx.document.documentElement.dataset.ui,undefined);
  }
  ui.sync('sakura',false,false);assert.equal(ui.bubble(true,false,'sakura'),null);
});

test('legacy bubble overrides win over a built-in theme',()=>{
  const values={theme:'ui-soda'};ctx.store={get:(k,d)=>values[k]??d};
  vm.runInContext(appHTML.slice(appHTML.indexOf('const DEFAULT_BUBBLE_STYLE='),appHTML.indexOf('// ===== 自由气泡 CSS 系统')),ctx);
  ui.sync('ui-soda',false,false);
  assert.equal(ctx.getBubbleStyle(true,false).bg,ui.get('ui-soda').light.tint);
  values.chatBubbleStyle={self:{bg:'#345678',color:'#ffffff'}};
  assert.equal(ctx.getBubbleStyle(true,false).bg,'#345678');
  assert.equal(ctx.getBubbleStyle(true,true).color,'#ffffff');
});
