const assert = require('node:assert/strict');
const test = require('node:test');
const { parse, merge, suggest, stem, validUrl } = require('../sticker-import');

test('restore native backups and aliases without dropping group/category', () => {
  const input = JSON.stringify({stickers:[
    {meaning:'开心',url:'https://cdn.test/a.png',group:'小猫'},
    {name:'惊讶',src:'https://cdn.test/b.gif',category:'小狗'},
    null, {meaning:'坏图片',url:'javascript:alert(1)'}
  ],emptyGroups:['收藏']});
  const result = parse(input,{jsonOnly:true});
  assert.deepEqual(result.items,[
    {meaning:'开心',url:'https://cdn.test/a.png',group:'小猫'},
    {meaning:'惊讶',url:'https://cdn.test/b.gif',group:'小狗'}
  ]);
  assert.equal(result.invalid,2);
});

test('parse group dictionaries, grouped arrays, and old export wrappers', () => {
  const result=parse(JSON.stringify({stickers:[
    {meaning:'微笑',url:'https://cdn.test/01.gif',group:'默认'},
    {meaning:'点赞',link:'https://cdn.test/02.gif',name:'好耶'}
  ],emojis:[{alt:'在吗',image:'https://cdn.test/03.gif'}]}));
  assert.deepEqual(result.items.map(s=>s.meaning),['微笑','点赞','在吗']);
  assert.deepEqual(parse(JSON.stringify({'兔兔':['https://cdn.test/1.png',{name:'抱抱',url:'https://cdn.test/2.png'}]})).items,
    [{meaning:'1',url:'https://cdn.test/1.png',group:'兔兔'},{meaning:'抱抱',url:'https://cdn.test/2.png',group:'兔兔'}]);
});

test('pair same-line and multiline stickers without moving titles to the next URL', () => {
  const result=parse('(早安:https://cdn.test/a.png) (晚安:https://cdn.test/b.png)\n惊讶 https://cdn.test/c.png\n![你好](https://cdn.test/d.png)');
  assert.deepEqual(result.items.map(s=>s.meaning),['早安','晚安','惊讶','你好']);
  assert.equal(result.invalid,0);
});

test('CSV and percent encoded filenames retain readable Chinese titles', () => {
  const result=parse('含义,链接\n开心,https://cdn.test/猫猫01.gif\n![晚安](https://cdn.test/%E5%9B%A2%E5%AD%9002.webp)');
  assert.deepEqual(result.items.map(s=>s.meaning),['开心','晚安']);
  assert.equal(stem(result.items[1].url,''),'团子');
});

test('preserve signed query strings with commas while separating following records', () => {
  const result=parse('https://cdn.test/c.png?size=1,2&sig=a%2Cb,委屈 https://cdn.test/d.png');
  assert.deepEqual(result.items.map(s=>[s.meaning,s.url]),[
    ['c','https://cdn.test/c.png?size=1,2&sig=a%2Cb'],
    ['委屈','https://cdn.test/d.png']
  ]);
});

test('report malformed JSON and skip malformed rows atomically', () => {
  assert.throws(()=>parse('{broken', {jsonOnly:true}),/JSON/);
  const result=parse('[{"meaning":"好","url":"https://cdn.test/a"},null,{"meaning":"坏","url":"javascript:x"}]');
  assert.equal(result.items.length,1);
  assert.equal(result.invalid,2);
});

test('validate image URL schemes and reject executable or broken values', () => {
  assert.equal(validUrl('https://cdn.test/a.webp?x=1'),true);
  assert.equal(validUrl('blob:https://cdn.test/abc'),true);
  assert.equal(validUrl('data:image/png;base64,aGVsbG8='),true);
  for(const value of ['javascript:alert(1)','data:text/html;base64,AAAA','https://','https://cdn.test/a.png\n<img>','not a URL'])
    assert.equal(validUrl(value),false,value);
  assert.equal(stem('data:image/webp;base64,UklGRnZcWjlkY2Vh9Q==',''),'');
});

test('group older numbered album entries and unassigned items without overwriting named groups', () => {
  const old=[1,2,3].map(i=>({meaning:'团子',url:`https://cdn.test/团子0${i}.png`,group:`团子0${i}`}));
  const rows=[...old,
    {meaning:'开心',url:'https://cdn.test/猫01.png',group:'猫咪',manualGroup:true},
    {meaning:'委屈',url:'https://cdn.test/猫02.png',group:'猫咪',manualGroup:true},
    {meaning:'另一张',url:'https://cdn.test/x.png',group:''}
  ];
  const plan=suggest(rows);
  assert.deepEqual(plan,[
    {index:0,group:'团子'}, {index:1,group:'团子'}, {index:2,group:'团子'},
    {index:5,group:'默认表情'}
  ]);
  assert.equal(rows[0].group,'团子01','preview must not mutate the save');
});

test('merge respects explicit target, existing category, and source backup groups', () => {
  const existing=[{meaning:'旧猫',url:'https://cdn.test/old.png',group:'原组'}];
  const input=[
    {meaning:'新猫',url:'https://cdn.test/new.png',group:'备份组'},
    {meaning:'旧猫副本',url:'https://cdn.test/old.png',group:'移动组'},
    null
  ];
  const json=merge(existing,input,{kind:'json'});
  assert.equal(json.list[0].group,'原组');
  assert.equal(json.list[1].group,'备份组');
  assert.deepEqual([json.added,json.duplicates,json.invalid],[1,1,1]);
  const moved=merge(existing,[input[0]],{target:'新分组',kind:'json'});
  assert.equal(moved.list[1].group,'新分组');
  const text=merge(existing,[{meaning:'新猫',url:'https://cdn.test/new.png'}],{fallback:'猫猫',kind:'txt'});
  assert.equal(text.list[1].group,'猫猫');
  assert.equal(existing.length,1,'merge must not mutate the current save');
});

test('infer same-series grouping only when the whole import has evidence', () => {
  const pair=parse('开心 https://cdn.test/pack01.gif\n委屈 https://cdn.test/pack02.gif');
  const grouped=merge([],pair.items,{kind:'paste'});
  assert.deepEqual(grouped.list.map(s=>s.group),['pack','pack']);
  const single=merge([],[{meaning:'单张',url:'https://cdn.test/lone.gif'}],{kind:'paste'});
  assert.equal(single.list[0].group,'');
  const cleared=merge([],[{meaning:'单张',url:'https://cdn.test/lone.gif'}],{kind:'json'});
  assert.equal(cleared.list[0].group,'');
});
