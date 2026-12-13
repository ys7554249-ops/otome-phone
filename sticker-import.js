(function (root) {
  'use strict';

  const text = v => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  const names = ['meaning', 'name', 'title', 'desc', 'alt', 'label', 'text'];
  const links = ['url', 'src', 'image', 'img', 'link'];
  const containers = ['stickers', 'emojis', 'emoticons'];
  const groupOf = item => text(item.group) || text(item.category);
  const first = (item, keys) => keys.map(k => text(item[k])).find(Boolean) || '';
  const defaults = new Set(['', '未分组', '新表情', '默认表情', '未命名', '表情']);

  function validUrl(url) {
    if (typeof url !== 'string' || /[\s\x00-\x1f\x7f<>"'`\\]/.test(url)) return false;
    if (/^data:image\/[\w.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(url)) return true;
    if (/^blob:(?:https?:\/\/[^/]+\/|null\/)?[\w.-]+$/i.test(url)) return true;
    if (!/^https?:\/\/[^/?#]/i.test(url)) return false;
    try { return !!new URL(url).hostname; } catch { return false; }
  }

  // 只解码用于显示的文件名；签名、查询参数和原链接不参与改写。
  function filename(url) {
    if (!/^https?:\/\//i.test(url)) return '';
    const path = url.split(/[?#]/, 1)[0];
    const pos = path.lastIndexOf('/');
    if (pos < path.indexOf('://') + 3) return '';
    let name = path.slice(pos + 1);
    try { name = decodeURIComponent(name); } catch { /* 保留不完整的转义 */ }
    return name.replace(/\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp|heic|apng)$/i, '').trim();
  }

  function series(value) {
    if (!value || value.length > 100 || /^(?:blob:|data:|https?:)|base64,|^[a-f0-9-]{24,}$|^[\w+/=-]{32,}$/i.test(value)) return '';
    const name = value.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, '').replace(/[\d０-９@_.\s-]+$/, '').trim();
    return defaults.has(name) || /^(?:img|image|sticker|emoji|base64)$/i.test(name) ? '' : name;
  }

  function stem(url, meaning) {
    return series(filename(text(url))) || series(text(meaning));
  }

  function normalize(value, group = '', label = '') {
    const item = typeof value === 'string' ? {url: value} : value;
    if (!item || typeof item !== 'object') return null;
    const url = first(item, links);
    if (!validUrl(url)) return null;
    const meaning = first(item, names) || label || filename(url) || '未命名';
    const row = {meaning, url, group: groupOf(item) || group};
    if (typeof item.manualGroup === 'boolean') row.manualGroup = item.manualGroup;
    return row;
  }

  function readJson(data, add, group = '') {
    if (Array.isArray(data)) {
      for (const item of data) add(item, group);
      return;
    }
    if (!data || typeof data !== 'object' || links.some(k => k in data)) {
      add(data, group);
      return;
    }
    const wrappers = containers.filter(k => k in data);
    if (wrappers.length) {
      for (const key of wrappers) readJson(data[key], add, groupOf(data) || group);
      return;
    }
    // {含义: 链接}、{含义: {url, ...}}、{组名: [...]}。
    const entries = Object.entries(data);
    if (!entries.length) add(null);
    for (const [key, value] of entries) {
      if (Array.isArray(value)) readJson(value, add, key.trim());
      else add(value, group, key.trim());
    }
  }

  // 仅在下一个链接或「标签+链接」前分隔，保留 data: 头和图片处理参数中的逗号。
  const separator = /[,;](?=(?:[^,;\s?=&:：/]+[,;:：\s]\s*)?(?:https?:\/\/|blob:|data:image\/))/gi;
  const token = /(?:data:image\/[\w.+-]+;base64,|https?:\/\/|blob:)[^\s<>"'`()（）【】\[\]，；、。|｜]*/gi;
  const edge = /[\s<>"'`()（）【】\[\]，；、。|｜,;:：=!*+-]/;
  function labelOf(part) {
    let start = 0, end = part.length;
    while (start < end && edge.test(part[start])) start++;
    while (end > start && edge.test(part[end - 1]) && !/[)）]/.test(part[end - 1])) end--;
    return part.slice(start, end);
  }

  function readLine(line, add) {
    if (!line || /^(?:[|\s:-]+|```\w*|\|?\s*(?:含义|名称|meaning|name)\s*[,，|\t]\s*(?:链接|图片链接|url|link)\s*\|?)$/i.test(line)) return;
    // 括号之间的坏项单独计数，不把它的文字带给下一个链接。
    for (const part of line.replace(separator, ' ').split(/[)）]\s*(?:[,，;；、]\s*)?[(（]/)) {
      let end = 0, pending;
      for (const m of part.matchAll(token)) {
        if (pending) add(pending);
        const meaning = labelOf(part.slice(end, m.index));
        pending = {meaning, url: m[0].replace(/[,;]$/, '')};
        end = m.index + m[0].length;
      }
      if (pending && !pending.meaning) pending.meaning = labelOf(part.slice(end));
      add(pending);
    }
  }

  function parse(input, {jsonOnly = false} = {}) {
    const source = text(input);
    const result = {items: [], invalid: 0};
    function add(value, group, label) {
      const item = normalize(value, group, label);
      if (item) result.items.push(item);
      else result.invalid++;
    }
    if (jsonOnly || /^[\[{\"]/.test(source)) {
      let data;
      try { data = JSON.parse(source); }
      catch {
        if (jsonOnly) throw new SyntaxError('JSON 解析失败，请检查文件内容、引号和括号。');
      }
      if (data !== undefined) {
        readJson(data, add);
        return result;
      }
    }
    for (const line of source.split(/[\r\n]+/)) readLine(line.trim(), add);
    return result;
  }

  const count = (map, key) => map.set(key, (map.get(key) || 0) + 1);

  // 同一条记录的文件名、含义可能同源，每个候选系列只投一票。
  function plan(list, fallback) {
    const sizes = new Map(), votes = new Map(), rows = [];
    for (const item of list) if (item) count(sizes, groupOf(item));
    list.forEach((item, index) => {
      if (!item || typeof item !== 'object' || item.manualGroup === true) return;
      const group = groupOf(item);
      const loose = defaults.has(group) || /^[\d０-９_. -]+$/.test(group);
      // 旧图片导入把编号文件名作为组名。只考虑单图、有编号且能找到同系列的组。
      const old = !loose && sizes.get(group) === 1 && /[\d０-９][)）】\]]?$/.test(group) && series(group);
      if (!loose && !old) return;
      const keys = [...new Set([old, series(filename(text(item.url))), series(text(item.meaning))].filter(Boolean))];
      for (const key of keys) count(votes, key);
      rows.push({index, group, old, keys});
    });
    const changes = [];
    for (const {index, group, old, keys} of rows) {
      if (old && votes.get(old) < 2) continue;
      const next = keys.find(key => votes.get(key) >= 2) || fallback;
      if (next && next !== group) changes.push({index, group: next});
    }
    return changes;
  }

  function suggest(existing) {
    return plan(existing, '默认表情');
  }

  function merge(existing, items, {target = '', fallback = '', kind = 'paste'} = {}) {
    const list = existing.map(item => item && typeof item === 'object' ? {...item} : item);
    const seen = new Set(existing.map(item => item && first(item, links)));
    const fresh = [];
    let duplicates = 0, invalid = 0;
    for (const value of items) {
      const item = normalize(value);
      if (!item) { invalid++; continue; }
      if (seen.has(item.url)) { duplicates++; continue; }
      seen.add(item.url);
      if (text(target) || (item.group ? item.manualGroup !== false : text(fallback))) item.manualGroup = true;
      item.group = text(target) || item.group || text(fallback);
      fresh.push(item);
    }
    if (kind !== 'json') {
      for (const {index, group} of plan(fresh, '')) fresh[index].group = group;
    }
    return {list: list.concat(fresh), added: fresh.length, duplicates, invalid};
  }

  const api = {parse, merge, suggest, stem, validUrl};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.StickerImport = api;
})(typeof window === 'undefined' ? globalThis : window);
