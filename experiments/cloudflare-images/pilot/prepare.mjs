import { mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const base = new URL('./', import.meta.url);
const folder = new URL('site/vendor/', base);
await mkdir(folder, { recursive: true });
for (const [from,to] of [
  ['../node_modules/leaflet/dist/leaflet.js','leaflet.js'],
  ['../node_modules/leaflet/dist/leaflet.css','leaflet.css'],
  ['../node_modules/leaflet/LICENSE','leaflet-license.txt'],
  ['../node_modules/@zip.js/zip.js/dist/zip-native.min.js','zip.js'],
  ['../node_modules/@zip.js/zip.js/LICENSE','zip-license.txt'],
  ['web/mark.svg','mark.svg'], ['web/landscape.svg','landscape.svg'],
]) {
  await copyFile(fileURLToPath(new URL(from, base)),fileURLToPath(new URL(to,folder)));
}
