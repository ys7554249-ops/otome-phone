import * as tree from '/usr/local/lib/node_modules/css-tree/lib/index.js';

// Parse before insertion. No user stylesheet is attached during validation.
export function compile(source, id) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('组件标识无效');
  if (typeof source !== 'string' || source.length > 20000) throw new Error('CSS 最多 20000 字符');
  if (/[\\<>]/.test(source)) throw new Error('CSS 不支持转义字符或 HTML 标记');
  const stack=[];
  tree.tokenize(source,(type,start,end)=>{
    const token=source.slice(start,end),T=tree.tokenTypes;
    if(type===T.Function)stack.push(')');
    else if([T.LeftCurlyBracket,T.LeftSquareBracket,T.LeftParenthesis].includes(type))stack.push({'{':'}','[':']','(':')'}[token]);
    else if([T.RightCurlyBracket,T.RightSquareBracket,T.RightParenthesis].includes(type)&&stack.pop()!==token)throw new Error('括号不匹配，位置 '+start);
    if(type===T.BadString||type===T.BadUrl||type===T.Comment&&!token.endsWith('*/')||type===T.String&&token.at(-1)!==token[0])throw new Error('字符串或注释未闭合，位置 '+start);
  });
  if(stack.length)throw new Error('CSS 括号未闭合');
  const ast = tree.parse(source, {positions:true, onParseError(error) { throw error; }});
  const names = new Map();
  tree.walk(ast, node => {
    if (node.type === 'Raw') throw new Error('无法解析的 CSS，请检查属性和括号');
    if (node.type === 'Url' || node.type === 'Function' && /^(url|image|image-set|-webkit-image-set|expression|paint)$/i.test(node.name)) throw new Error('组件 CSS 禁用外部资源和可执行表达式');
    if (node.type === 'Atrule') {
      if (!['media','supports','keyframes'].includes(node.name.toLowerCase())) throw new Error('仅支持 @media、@supports 和 @keyframes');
      if (node.name.toLowerCase() === 'keyframes') {
        const name = tree.generate(node.prelude);
        if (!/^[a-zA-Z_][\w-]*$/.test(name)) throw new Error('动画名称请使用英文、数字或下划线');
        names.set(name, 'dw_' + id + '_' + name);
      }
    }
    if (node.type === 'Declaration' && /^(behavior|-moz-binding)$/i.test(node.property)) throw new Error('不支持的属性');
    if (node.type === 'Function' && /^(var|attr)$/i.test(node.name)) throw new Error('组件 CSS 暂不支持 var() 或 attr()，请直接填写属性值');
  });
  tree.walk(ast, node => {
    if (node.type === 'Atrule' && node.name.toLowerCase()==='keyframes')tree.walk(node.prelude,part=>{if(part.type==='Identifier'&&names.has(part.name))part.name=names.get(part.name);});
    if (node.type === 'Declaration' && /^(animation|animation-name)$/i.test(node.property))tree.walk(node.value,part=>{if(part.type==='Identifier'&&names.has(part.name))part.name=names.get(part.name);});
    if (node.type === 'ClassSelector' && node.name === 'widget') {node.type = 'PseudoClassSelector';node.name = 'scope';node.children = null;}
  });
  return '@scope ([data-css-id="' + id + '"] > .dw-content){' + tree.generate(ast) + '}';
}
