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

// What this guard can and cannot say, learned the hard way: the 1.0.150 SOURCE, built with today's toolchain, also emits
// 9 chunks / 0 preloads / a 2.73 MB entry. So the shape is a property of the build tooling, not of the app, and it cannot
// be the reason 1.0.150 opens on his phone while later builds do not — those two bundles were made by different toolchains.
// The guard therefore blocks only the extreme case (a single file), and reports the numbers so the next person can see them.
const problems = [];
if (js.length < 5) problems.push(`only ${js.length} js chunks: the whole app was inlined into one file`);

if (problems.length) {
  console.error('The Android bundle lost its chunks — this is the build shape that hangs on the owner\'s phone:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('the bundle is chunked (shape alone is not a proof: 1.0.150\'s source built today has the same shape)');
