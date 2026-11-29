const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('function _parseJsonResponse');
const end = html.indexOf('// ===== 状态栏格式化 =====', start);
const context = { console, window: { _lastAIErr: '' } };
vm.createContext(context);
vm.runInContext(html.slice(start, end), context);

test('JSON parser accepts prose, markdown fences, and balanced nested JSON', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(context._parseJsonResponse('先分析一下：{"draft":true}\n最终：{"messages":["查岗一下"]}'))), {
    messages: ['查岗一下'],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(context._parseJsonResponse('<think>先想想</think>```json\n{"messages":["你在做什么"]}\n```'))), {
    messages: ['你在做什么'],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(context._parseJsonResponse('结果如下：{"items":[{"text":"括号 } 和 [ 保留"}]}'))), {
    items: [{ text: '括号 } 和 [ 保留' }],
  });
});

test('JSON parser tolerates trailing commas and rejects incomplete output', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(context._parseJsonResponse('{"messages":["好",],}'))), { messages: ['好'] });
  assert.equal(context._parseJsonResponse('{"messages":["未完成"]'), null);
});

test('checkup and phone generation pass the selected API into JSON requests', () => {
  assert.match(html, /askAIJson\('只返回JSON',prompt,400,api,undefined,request\?\.signal\)/);
  assert.match(html, /genPhoneContent\(charId,api\)/);
  assert.match(html, /\]}`,3000,api\)/);
});
