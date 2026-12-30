// The bundle must keep its chunks. A single inlined entry is the difference between the build that opens on his phone and
// the four that did not.
//
// What happened, measured from the shipped APKs rather than from source:
//   1.0.150  index.html: 7 modulepreloads, 19 js chunks, entry 2,612,412 bytes  — opens on his phone
//   1.0.154  index.html: 0 modulepreloads,  9 js chunks, entry 2,794,038 bytes  — hangs at the splash
// The 1.0.150 build had no `target`; the next release set `target: 'es2019'` to keep an old WebView happy, and ES2019 has no
// dynamic import, so the bundler inlined every lazy chunk into one file that the WebView parses and runs before the first
// paint. The fix is es2020 (dynamic import exists, and WebView 83 parses it). This guard keeps it that way: if a future
// target or config inlines the bundle again, the build fails here instead of on the owner's phone.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = path.join(root, 'frontend/dist-android');
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const assets = fs.readdirSync(path.join(dist, 'assets'));
const js = assets.filter((f) => f.endsWith('.js'));
const preloads = (html.match(/rel="modulepreload"/g) ?? []).length;
const entry = /src="\.\/(assets\/[^"]+\.js)"/.exec(html)?.[1];
const entryBytes = entry ? fs.statSync(path.join(dist, entry)).size : 0;

console.log(`bundle shape: ${js.length} js chunks, ${preloads} modulepreloads, entry ${entry ?? '?'} ${entryBytes} bytes`);

const problems = [];
if (js.length < 8) problems.push(`only ${js.length} js chunks: the bundle was inlined into one file`);
if (preloads < 3) problems.push(`only ${preloads} modulepreloads: the lazy chunks are gone`);
if (entryBytes > 2_700_000) problems.push(`the entry is ${entryBytes} bytes: 1.0.150's was 2,612,412 and 1.0.154's inlined one was 2,794,038`);

if (problems.length) {
  console.error('The Android bundle lost its chunks — this is the build shape that hangs on the owner\'s phone:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('the bundle keeps its chunks, like the 1.0.150 build that opens on his phone');
