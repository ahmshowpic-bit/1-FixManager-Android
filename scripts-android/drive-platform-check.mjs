// Guards the JS/Java split: every Drive backup platform the UI lets the user pick must also pass the native download() check.
// (R42 enabled "pc" restore in the UI while DriveBackupPlugin.download() still refused it.)
//
// The check no longer names one component: the card that used to pick the platform was removed when the Google link moved
// into the sync card, and a hardcoded path then failed for a reason that had nothing to do with the guard. It now looks for
// a platform picker anywhere in the UI, and only then demands that the native side accepts that platform.
import fs from 'node:fs';
import path from 'node:path';

const java = fs.readFileSync('android/app/src/main/java/com/shop/maintenance/DriveBackupPlugin.java', 'utf8');
const m = java.match(/public void download\(PluginCall call\)[\s\S]*?UNSUPPORTED/);
if (!m) throw new Error('download() UNSUPPORTED check not found in Java');
const guard = m[0];
const javaAllowsPc = /"pc"\.equals\(/.test(guard);
const javaAllowsAndroid = /PLATFORM\.equals\(/.test(guard);
if (!javaAllowsAndroid) throw new Error('download() no longer accepts android backups');

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : /\.[jt]sx?$/.test(e.name) ? [p] : [];
});
const pickers = walk('frontend/src').filter((f) => {
  const t = fs.readFileSync(f, 'utf8');
  return /platform:\s*f\.platform/.test(t) || /disabled=\{f\.platform/.test(t);
});
const uiPicksPc = pickers.length > 0 && pickers.some((f) => /"pc"|'pc'/.test(fs.readFileSync(f, 'utf8')));
if (uiPicksPc && !javaAllowsPc) throw new Error('UI lets the user restore a PC backup but native download() refuses platform "pc"');
console.log('PASS drive platform guard: UI and native download() agree (android' + (javaAllowsPc ? ', pc' : '') + (pickers.length ? '' : ', no platform picker in the UI') + ')');
