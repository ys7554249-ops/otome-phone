const {readFileSync}=require('node:fs');
const path=require('node:path');

// Shared by full private-chat DOM tests. All network traffic stays offline.
let skip = false;
try {
  require.resolve('jsdom');
  require.resolve('fake-indexeddb');
} catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err;
  skip = 'Install with npm install --no-save jsdom@26 fake-indexeddb@6.2.9';
}

function loadPage(errors) {
  const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');
  const { IDBFactory } = require('fake-indexeddb');
  const read = name => readFileSync(path.join(__dirname, '..', name));
  const local = new Set([
    'desktop-css.js', 'desktop-widgets.js', 'desktop-studio.js', 'desktop-widgets.css',
    'builtin-art.js', 'builtin-ui.js', 'builtin-ui.css', 'sticker-import.js',
    'sticker-art.js', 'sticker-library.js', 'sticker-panel.js', 'sticker-panel.css',
  ]);
  class Local extends ResourceLoader {
    fetch(url) {
      const { origin, pathname } = new URL(url);
      const name = pathname.slice(1);
      return origin === 'https://test.invalid' && local.has(name) ? Promise.resolve(read(name)) : null;
    }
  }
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', err => {
    if (!/stylesheet|HTMLCanvasElement|navigation/.test(err.message)) errors.push(err.detail || err);
  });
  return new JSDOM(read('index.html'), {
    url: 'https://test.invalid/', runScripts: 'dangerously', resources: new Local(),
    pretendToBeVisual: true, virtualConsole,
    beforeParse(w) {
      Object.assign(w, {
        indexedDB: new IDBFactory(), structuredClone, TextEncoder, TextDecoder,
        fetch: async () => { throw new Error('offline'); },
      });
      w.HTMLElement.prototype.scrollIntoView = w.HTMLElement.prototype.scrollTo = () => {};
      w.File.prototype.text = function () {
        return new Promise((resolve, reject) => {
          const reader = new w.FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsText(this);
        });
      };
    },
  }).window;
}

module.exports={loadPage,skip};
