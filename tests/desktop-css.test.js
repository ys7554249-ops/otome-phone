const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const ctx={};vm.runInNewContext(fs.readFileSync(require.resolve('../desktop-css.js'),'utf8'),ctx);
const compile=ctx.DesktopCSS.compile;
test('CSS AST handles scoped selectors, nested queries, strings and isolated animations',()=>{
 const css=compile('.widget::after{content:"{ }"}@media(max-width:600px){.widget{color:red}} @keyframes pulse{from{opacity:0}to{opacity:1}} .widget{animation:pulse 1s}', 'w0');
 assert.match(css,/@scope/);assert.match(css,/:scope::after/);assert.match(css,/dw_w0_pulse/);assert.match(css,/@media/);
 assert.notEqual(css,compile('.widget {color:red}','w1'));
});
test('invalid and resource-bearing CSS is rejected before insertion',()=>{
 for(const css of ['.widget{color:red','.widget{color:red}}','/* unclosed','.widget{content:"unclosed}', '@import "a.css";', '.widget{background:url(https://example.invalid/a)}','.widget{background:image-set("a.png" 1x)}','.widget{background:var(--remote)}','</style><script>1</script>','@font-face{font-family:x;src:url(x)}'])assert.throws(()=>compile(css,'w0'),undefined,css);
});
