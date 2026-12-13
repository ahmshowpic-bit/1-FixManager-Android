// Runs tests-android/pc-pull-same-proof.ts with the Capacitor Filesystem plugin mapped to local files (the service reads
// and writes real files, so the proof needs a filesystem, not the plugin). Same shim as lock-backup-proof.mjs.
import { build } from 'esbuild'; import { spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
const out = path.resolve('.pc-pull-same-proof.mjs');
const filesystem = `const fs=require('node:fs/promises'),path=require('node:path');exports.Directory={Data:'data',Cache:'cache'};const target=o=>path.join(globalThis.testFsRoot,o.directory,o.path);exports.Filesystem={mkdir:async o=>fs.mkdir(target(o),{recursive:true}),readdir:async o=>({files:(await fs.readdir(target(o))).map(name=>({name}))}),stat:async o=>{const s=await fs.stat(target(o));return{size:s.size,mtime:s.mtimeMs}},writeFile:async o=>{const p=target(o);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,Buffer.from(o.data,'base64'));},readFile:async o=>{const b=await fs.readFile(target(o));return{data:b.toString('base64')}},deleteFile:async o=>fs.unlink(target(o))};`;
try {
  await build({ entryPoints: ['tests-android/pc-pull-same-proof.ts'], outfile: out, bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins: [{ name: 'test-platform', setup(b) { b.onResolve({ filter: /@capacitor\/filesystem/ }, () => ({ path: 'filesystem', namespace: 'test' })); b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: filesystem, loader: 'js' })); } }], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" } });
  const r = spawnSync(process.execPath, [out], { stdio: 'inherit' });
  if (r.status !== 0) throw Error('same-content proof failed');
} finally { fs.rmSync(out, { force: true }); }
