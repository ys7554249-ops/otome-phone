import { cp, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'www');
const androidDir = path.join(root, 'android');
const files = [
  'index.html',
  'manifest.json',
  'sw.js',
  'skin-plum.css',
  'skin-plum-preview.html',
  'builtin-art.js',
  'builtin-ui.css',
  'builtin-ui.js',
  'desktop-css-source.js',
  'desktop-css.js',
  'desktop-studio.js',
  'desktop-widgets.css',
  'desktop-widgets.js',
  'sticker-art.js',
  'sticker-import.js',
  'sticker-library.js',
  'sticker-panel.css',
  'sticker-panel.js',
  'bridge-client.js',
  'external-turn.js',
  'mcp-tools.js',
  'native-capabilities.js',
  'icon.png',
  'icon-192.png',
  'icon-512.png'
];

await mkdir(outDir, { recursive: true });

const androidPublicDir = path.join(androidDir, 'app', 'src', 'main', 'assets', 'public');
if (existsSync(path.join(androidDir, 'app', 'src', 'main', 'assets'))) {
  await mkdir(androidPublicDir, { recursive: true });
}

for (const dir of [outDir, androidPublicDir]) {
  try {
    await unlink(path.join(dir, 'icon.svg'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

for (const file of files) {
  const source = path.join(root, file);
  try {
    await cp(source, path.join(outDir, file), { force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!['icon.png', 'icon-192.png', 'icon-512.png'].includes(file)) throw error;
  }
}

const indexPath = path.join(outDir, 'index.html');
let index = await readFile(indexPath, 'utf8');
if (!index.includes('./native-capabilities.js')) {
  index = index.replace("if('serviceWorker' in navigator){", "if(!(window.Capacitor&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform())&&'serviceWorker' in navigator){");
  index = index.replace(/<\/body>\s*<\/html>\s*$/, '<script src="./native-capabilities.js"></script>\n</body>\n</html>\n');
  await writeFile(indexPath, index);
}

console.log(`Prepared ${files.length} web files in ${path.relative(root, outDir)}`);
