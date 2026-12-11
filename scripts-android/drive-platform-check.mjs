// Guards the JS/Java split: every Drive backup platform the UI lets the user pick must also pass the native download() check.
// (R42 enabled "pc" restore in the UI while DriveBackupPlugin.download() still refused it.)
import fs from 'node:fs';
const java = fs.readFileSync('android/app/src/main/java/com/shop/maintenance/DriveBackupPlugin.java', 'utf8');
const card = fs.readFileSync('frontend/src/modules/settings/components/DriveBackupCard.tsx', 'utf8');
const m = java.match(/public void download\(PluginCall call\)[\s\S]*?UNSUPPORTED/);
if (!m) throw new Error('download() UNSUPPORTED check not found in Java');
const guard = m[0];
const uiPicksPc = !/disabled=\{f\.platform/.test(card) && /platform:\s*f\.platform/.test(card);
const javaAllowsPc = /"pc"\.equals\(/.test(guard);
const javaAllowsAndroid = /PLATFORM\.equals\(/.test(guard);
if (!javaAllowsAndroid) throw new Error('download() no longer accepts android backups');
if (uiPicksPc && !javaAllowsPc) throw new Error('UI lets the user restore a PC backup but native download() refuses platform "pc"');
console.log('PASS drive platform guard: UI and native download() agree (android' + (javaAllowsPc ? ', pc' : '') + ')');
