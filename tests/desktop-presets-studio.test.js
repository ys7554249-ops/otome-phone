const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');
let JSDOM;
try{({JSDOM}=require('jsdom'));}catch{({JSDOM}=require(path.join(execFileSync('npm',['root','-g'],{encoding:'utf8'}).trim(),'jsdom')));}

const W=require('../desktop-widgets');
const source=fs.readFileSync(path.join(__dirname,'..','desktop-studio.js'),'utf8');
const originalDocument=global.document,originalWindow=global.window;
test.after(()=>{global.document=originalDocument;global.window=originalWindow;});

function fakeHome(document){
  const home=document.createElement('div');const slider=document.createElement('div');slider.id='_homeslider';
  for(let i=0;i<3;i++){const screen=document.createElement('div');const scroll=document.createElement('div');scroll.className='dw-page-scroll';const canvas=document.createElement('div');canvas.className='dw-canvas';screen.append(scroll,canvas);slider.appendChild(screen);}
  home.appendChild(slider);return home;
}

function harness(){
  const dom=new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>',{url:'https://studio.invalid/'});
  const {window}=dom,{document}=window;global.document=document;global.window=window;
  const storeData={desktopWidgets:[],desktopLayout:null},writes=new Map();let applied=0;
  const store={cache:{},get:(k,d)=>storeData[k]!==undefined?storeData[k]:d,set:(k,v)=>{storeData[k]=v;},_realKey:k=>k};
  const dataDB={_db:{transaction(){const tx={objectStore:()=>({put:row=>writes.set(row.key,row.value)})};queueMicrotask(()=>tx.oncomplete?.());return tx;}}};
  const ctx={app:document.querySelector('#app'),store,dataDB,home:()=>fakeHome(document),getRoles:()=>[],loadImage:async()=>'',uid:()=> 'x123',imgDB:{save:async()=>{}},onApplied:()=>{applied++;}};
  const context={...ctx,window,document,DesktopWidgets:W,DesktopCSS:{compile:css=>css},queueMicrotask,setTimeout,clearTimeout,confirm:()=>true};
  vm.createContext(context);vm.runInContext(source,context);return {document,ctx,writes,applied:()=>applied,open:()=>context.openDesktopStudio(ctx)};
}

test('studio has no built-in layout preset controls',()=>{
  const h=harness();h.open();
  assert.equal(h.document.querySelector('.dw-presets'),null);
  assert.equal(h.document.querySelectorAll('[data-preset-id]').length,0);
});

test('studio exposes all independent widget types',()=>{
  const h=harness();h.open();
  for(const type of ['weather','quote','plan','music'])assert.ok(h.document.querySelector('.dw-sample .dw-'+type));
});
