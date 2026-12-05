const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const marker = `function ${name}(`;
  const start = html.indexOf(marker);
  assert.notEqual(start, -1, `${name} exists`);
  const open = html.indexOf('{', start + marker.length);
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === '{') depth++;
    if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`Could not extract ${name}`);
}

const context = vm.createContext({});
vm.runInContext([
  extractFunction('_renderUnassignedWorldBookGroup'),
  extractFunction('_syncWorldBookBindingSelection'),
  extractFunction('_toggleWorldBookGroup')
].join('\n'), context);

const books = [
  { id: 'imported-1', title: 'Imported setting' },
  { id: 'independent-1', title: 'Multimodal interaction' },
  { id: 'independent-2', title: 'Dynamic time and space' }
];
const selected = ['imported-1'];
const renderItem = book => `<label><input type="checkbox" value="${book.id}">${book.title}</label>`;

test('unassigned books render inside a separately collapsible group without title inference', () => {
  for (const surface of ['menu', 'modal']) {
    const markup = context._renderUnassignedWorldBookGroup(books.slice(1), selected, renderItem, surface);
    assert.match(markup, /独立世界书（未分组）/);
    assert.match(markup, /0\/2/);
    assert.match(markup, /_mwgb|_wbgb/);
    assert.doesNotMatch(markup, /Imported setting/);
    for (const book of books.slice(1)) {
      assert.match(markup, new RegExp(`value="${book.id}"`));
    }
    assert.equal((markup.match(/<div class="_mwgb|<div class="_wbgb/g) || []).length, 1);
  }

  assert.match(html, /_renderUnassignedWorldBookGroup\(noG,c\.worldBookIds\|\|\[\],itm,'menu'\)/);
  assert.match(html, /_renderUnassignedWorldBookGroup\(_wbNo,c\.worldBookIds\|\|\[\],_wbItem,'modal'\)/);
  assert.doesNotMatch(html, /_wbNo\.forEach\(w=>\{html\+=_wbItem\(w\)\}\)/);
});

function makeContainer(groups, summary, checkboxSelector, bodySelector) {
  const counts = groups.map(group => ({
    dataset: { gid: group.id, suffix: group.suffix || '' },
    textContent: '',
    group
  }));
  return {
    summary: { textContent: summary },
    counts,
    querySelectorAll(selector) {
      if (selector === '[data-wb-count]') return counts;
      const checked = selector.endsWith(':checked');
      const base = selector.replace(':checked', '');
      const checkboxes = groups.flatMap(group => group.items.map(item => ({
        value: item.id,
        checked: item.checked,
        group: group.id
      })));
      return checkboxes.filter(item => item.group && (!checked || item.checked) && base === checkboxSelector);
    },
    querySelector(selector) {
      if (selector === '[data-worldbook-selected-count]') return this.summary;
      const match = selector.match(new RegExp(`^${bodySelector.replace('.', '\\.')}\\[data-gid="([^"]+)"\\]$`));
      if (!match) return null;
      const group = groups.find(item => item.id === match[1]);
      if (!group) return null;
      return {
        querySelectorAll(query) {
          const checked = query.endsWith(':checked');
          return group.items.filter(item => !checked || item.checked);
        }
      };
    }
  };
}

test('binding selection includes grouped and unassigned books and refreshes all counts', () => {
  for (const [checkboxSelector, bodySelector, menu] of [['._wbck', '._wbgb', false], ['._mwck', '._mwgb', true]]) {
    const character = { worldBookIds: ['old-selection'] };
    const saved = [];
    const container = makeContainer([
      { id: menu ? 'group' : 'imported', suffix: menu ? '' : ' 已选', items: [{ id: 'imported-1', checked: true }, { id: 'imported-2', checked: false }] },
      { id: menu ? '_mw_unassigned' : '_wb_unassigned', suffix: menu ? '' : ' 已选', items: [{ id: 'independent-1', checked: true }, { id: 'independent-2', checked: false }] }
    ], '已挂载 1 条', checkboxSelector, bodySelector);
    container.querySelectorAll = selector => {
      if (selector === `${checkboxSelector}:checked`) return [
        { value: 'imported-1' },
        { value: 'independent-1' }
      ];
      if (selector === '[data-wb-count]') return container.counts;
      return [];
    };

    context._syncWorldBookBindingSelection(container, character, checkboxSelector, bodySelector, () => saved.push(true));

    assert.deepEqual(Array.from(character.worldBookIds), ['imported-1', 'independent-1']);
    assert.equal(container.summary.textContent, '已挂载 2 条');
    assert.equal(container.counts[0].textContent, menu ? '1/2' : '1/2 已选');
    assert.equal(container.counts[1].textContent, menu ? '1/2' : '1/2 已选');
    assert.deepEqual(saved, [true]);
  }
});

test('group headers toggle only their own hidden item container', () => {
  const bodies = new Map([
    ['_wb_unassigned', { style: { display: 'none' } }],
    ['existing-group', { style: { display: 'none' } }]
  ]);
  const arrows = new Map([
    ['_wb_unassigned', { style: {} }],
    ['existing-group', { style: {} }]
  ]);
  const container = {
    querySelector(selector) {
      const match = selector.match(/^\._wbgb\[data-gid="([^"]+)"\]$|^\._wbga\[data-gid="([^"]+)"\]$/);
      if (!match) return null;
      const [, bodyId, arrowId] = match;
      return bodyId ? bodies.get(bodyId) : arrows.get(arrowId) || null;
    }
  };

  context._toggleWorldBookGroup(container, '_wb_unassigned', '._wbgb', '._wbga');
  assert.equal(bodies.get('_wb_unassigned').style.display, 'block');
  assert.equal(arrows.get('_wb_unassigned').style.transform, 'rotate(90deg)');
  assert.equal(bodies.get('existing-group').style.display, 'none');
  context._toggleWorldBookGroup(container, '_wb_unassigned', '._wbgb', '._wbga');
  assert.equal(bodies.get('_wb_unassigned').style.display, 'none');
});
