/**
 * Auto-pull of a newer COMPUTER backup from Drive (Node): the rules and the runner in frontend/src/lib/pcPull.ts,
 * driven with fakes for Drive, the private cache, the backup list and the replace step. Proves the edges that matter on
 * a real phone: no computer backups at all, the newest already downloaded, a download that dies midway (no file left
 * behind), the switch turned off while a pull is in flight, the owner already working (pull but never replace), a wrong
 * computer password (nothing replaced), and an apply that fails after the safety copy (undo still possible).
 * The one promise checked everywhere: the live rows only change through apply, and apply takes the safety copy first.
 * Run from the repo root: npx tsx tests-android/pc-pull-proof.ts
 */
import { canApplyNow, decidePull, PULL_GAP_MS, pullDue, pullSetupError, runPull, type PullEvent, type PullFile, type PullPorts, type PulledFile } from '../frontend/src/lib/pcPull';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };

const iso = (hour: number) => new Date(Date.UTC(2026, 11, 13, hour, 0, 0)).toISOString();
const driveFile = (platform: 'pc' | 'android', hour: number, name = `backup-2026-12-13T${String(hour).padStart(2, '0')}-00-00.msbak`): PullFile =>
  ({ id: `${platform}-${hour}`, localName: name, platform, createdTime: iso(hour), size: 4096 + hour });

const LIVE_BEFORE = 'repairs=3;items=12;ledger=40';
interface RigOptions { files: PullFile[]; local?: string[]; enabled?: boolean; canApply?: boolean; failDownload?: boolean; failRead?: boolean; wrongPassword?: boolean; failReplace?: boolean; headerName?: string; sameData?: boolean }
interface Rig {
  calls: string[]; cache: Map<string, number>; imported: { name: string; bytes: number }[]; local: { name: string }[];
  ports: PullPorts; setEnabled: (v: boolean) => void; setCanApply: (v: boolean) => void; live: () => string; safetyCopies: string[];
}
const CACHE = 'drive-restore.msbak';

/** A phone stand-in: a private cache, a backup list, live shop rows, and an apply that copies before it replaces. */
function rig(o: RigOptions): Rig {
  const cache = new Map<string, number>();
  const local = (o.local ?? []).map((name) => ({ name }));
  const calls: string[] = [];
  const imported: { name: string; bytes: number }[] = [];
  const safetyCopies: string[] = [];
  let live = LIVE_BEFORE;
  let enabled = o.enabled ?? true;
  let canApply = o.canApply ?? true;
  const ports: PullPorts = {
    isEnabled: () => enabled,
    listDrive: async () => { calls.push('list'); return o.files; },
    listLocal: async () => { calls.push('local'); return local; },
    download: async (f) => {
      calls.push(`download:${f.id}`);
      cache.set(CACHE, o.failDownload ? Math.floor(f.size / 2) : f.size);   // a dead download leaves half a file behind
      if (o.failDownload) throw new Error('لم يكتمل تنزيل النسخة. أعد المحاولة.');
      return { cachePath: CACHE };
    },
    readAndDelete: async (path) => {
      calls.push('read');
      if (o.failRead || !cache.has(path)) { cache.delete(path); throw new Error('تعذّر قراءة الملف'); }
      const size = cache.get(path)!; cache.delete(path);
      return new Uint8Array(size);
    },
    discard: async (path) => { calls.push('discard'); cache.delete(path ?? CACHE); },
    importFile: async (name, bytes) => {
      calls.push(`import:${name}`);
      // the app stores an imported file under the name in the backup's own header, which can differ from the Drive name
      const stored = o.headerName ?? name;
      if (local.some((l) => l.name === stored)) throw new Error('هذه النسخة موجودة بالفعل');
      local.push({ name: stored }); imported.push({ name: stored, bytes: bytes.length });
      return { name: stored };
    },
    canApply: () => canApply,
    apply: async (name) => {
      calls.push(`apply:${name}`);
      if (o.wrongPassword) throw new Error('كلمة مرور النسخة غير صحيحة');
      if (o.sameData) { calls.push('same'); return { same: true }; }   // the backup holds exactly the live data
      const safetyCopy = `backup-safety-${safetyCopies.length + 1}.msbak`;
      safetyCopies.push(live); calls.push('safety'); local.push({ name: safetyCopy });   // the undo copy is in the same list
      if (o.failReplace) throw new Error('تعذر استرجاع النسخة: فك مفتاح النسخة. بياناتك الحالية لم تتغير.');
      live = `pulled:${name}`; calls.push('replace');
      return { same: false, safetyCopy };
    },
  };
  return { calls, cache, imported, local, ports, setEnabled: (v) => { enabled = v; }, setCanApply: (v) => { canApply = v; }, live: () => live, safetyCopies };
}
const order = (calls: string[], a: string, b: string) => calls.indexOf(a) >= 0 && calls.indexOf(b) > calls.indexOf(a);

// 1. the switch is off: Drive is never even asked
{
  const r = rig({ files: [driveFile('pc', 12)], enabled: false });
  const e = await runPull(r.ports);
  check('switch off does nothing', e.kind === 'skip' && e.reason === 'off' && r.calls.length === 0, r.calls.join(','));
  check('switch off leaves the live rows alone', r.live() === LIVE_BEFORE);
}

// 2. no computer backups at all (the phone only ever uploaded android copies)
{
  const r = rig({ files: [driveFile('android', 12), driveFile('android', 9)] });
  const e = await runPull(r.ports);
  check('no computer backups: nothing downloaded or applied', e.kind === 'skip' && e.reason === 'no-pc' && !r.calls.some((c) => c.startsWith('download')) && r.local.length === 0, r.calls.join(','));
  check('no computer backups: live rows alone', r.live() === LIVE_BEFORE);
}

// 3. a newer computer backup, clean session: downloaded, listed, safety copy taken, then applied
{
  const pc = driveFile('pc', 14);
  const r = rig({ files: [pc, driveFile('android', 12)], local: ['backup-2026-12-13T08-00-00.msbak'] });
  const e = await runPull(r.ports);
  check('newer computer backup is applied', e.kind === 'applied' && e.name === pc.localName, JSON.stringify(e));
  check('downloaded copy removed from the private cache', r.cache.size === 0);
  check('applied only after the safety copy', order(r.calls, 'safety', 'replace'), r.calls.join(','));
  check('safety copy holds the data that was live before the pull', r.safetyCopies.length === 1 && r.safetyCopies[0] === LIVE_BEFORE);
  check('safety copy is in the same list (undo from the same screen)', r.local.some((l) => l.name === 'backup-safety-1.msbak'));
  check('live rows now hold the pulled backup', r.live() === `pulled:${pc.localName}`);
  check('the pulled file is in the list too', r.local.some((l) => l.name === pc.localName));
}

// 4. the newest computer backup is already downloaded AND applied: nothing left to do
{
  const newest = driveFile('pc', 14);
  const done: PulledFile = { id: newest.id, name: newest.localName, createdTime: newest.createdTime, applied: true };
  const r = rig({ files: [newest, driveFile('pc', 6)], local: [newest.localName] });
  const e = await runPull(r.ports, 0, [done]);
  check('already-applied newest: nothing pulled or applied', e.kind === 'skip' && e.reason === 'have-newest' && !r.calls.some((c) => c.startsWith('download')), r.calls.join(','));
  check('already-applied newest: live rows alone', r.live() === LIVE_BEFORE);
}

// 4b. THE STUCK STATE: the file is in the list from an earlier attempt, but its data was never applied.
// Being in the list is not proof of anything, so it is applied next, with no download.
{
  const newest = driveFile('pc', 14);
  const r = rig({ files: [newest], local: [newest.localName] });
  const e = await runPull(r.ports);
  check('held but never applied is applied, not skipped', e.kind === 'applied' && e.name === newest.localName, JSON.stringify(e));
  check('held but never applied: no second download', !r.calls.some((c) => c.startsWith('download')), r.calls.join(','));
  check('held but never applied: the data is replaced and the safety copy kept', r.live() === `pulled:${newest.localName}` && r.safetyCopies[0] === LIVE_BEFORE);
}

// 5. the owner is already working (something was written this session): the file is pulled into the list, never applied
{
  const pc = driveFile('pc', 14);
  const r = rig({ files: [pc], canApply: false });
  const e = await runPull(r.ports);
  check('mid-session pull adds the file but does not replace data', e.kind === 'added' && r.local.some((l) => l.name === pc.localName), JSON.stringify(e));
  check('mid-session: live rows untouched', r.live() === LIVE_BEFORE && r.safetyCopies.length === 0);
  check('mid-session: nothing left in the cache', r.cache.size === 0);
}

// 6. a wrong computer password: nothing is replaced and no junk safety copy is made
{
  const r = rig({ files: [driveFile('pc', 14)], wrongPassword: true });
  const e = await runPull(r.ports);
  check('wrong password keeps the data and says why', e.kind === 'kept' && r.live() === LIVE_BEFORE && r.safetyCopies.length === 0, JSON.stringify(e));
  check('wrong password: the file stays in the list for a manual restore', r.local.some((l) => l.name === driveFile('pc', 14).localName));
}

// 7. the replace fails after the safety copy: data unchanged, undo copy still there
{
  const r = rig({ files: [driveFile('pc', 14)], failReplace: true });
  const e = await runPull(r.ports);
  check('failed replace keeps the live data', e.kind === 'kept' && r.live() === LIVE_BEFORE, JSON.stringify(e));
  check('failed replace still leaves the safety copy to undo with', r.safetyCopies.length === 1 && r.local.some((l) => l.name === 'backup-safety-1.msbak'));
}

// 8. the download dies midway: no partial file, nothing added, nothing replaced
{
  const r = rig({ files: [driveFile('pc', 14)], failDownload: true });
  const e = await runPull(r.ports);
  check('failed download leaves no file behind', e.kind === 'failed' && r.cache.size === 0, JSON.stringify(e));
  check('failed download adds and replaces nothing', r.local.length === 0 && r.live() === LIVE_BEFORE);
  check('failure message is the native Arabic one', e.kind === 'failed' && /[\u0600-\u06FF]/.test(e.message));
}

// 9. the switch is turned off while the download is in flight: the copy is thrown away, nothing is added or applied
{
  const r = rig({ files: [driveFile('pc', 14)] });
  const ports: PullPorts = { ...r.ports, download: async (f) => { r.setEnabled(false); return r.ports.download(f); } };
  const e = await runPull(ports);
  check('switch off mid-pull cancels', e.kind === 'cancelled', JSON.stringify(e));
  check('cancelled pull leaves no file, no entry, no replacement', r.cache.size === 0 && r.local.length === 0 && r.live() === LIVE_BEFORE);
}

// 10. the same backup is already in the list under that name (import refuses it): reported, nothing applied
{
  const pc = driveFile('pc', 14);
  const r = rig({ files: [pc] });
  const ports: PullPorts = { ...r.ports, importFile: async () => { throw new Error('هذه النسخة موجودة بالفعل'); } };
  const e = await runPull(ports);
  check('duplicate import reported as already there', e.kind === 'exists' && r.cache.size === 0 && r.live() === LIVE_BEFORE, JSON.stringify(e));
}

// 11. the download reports success but the private copy cannot be read
{
  const r = rig({ files: [driveFile('pc', 14)], failRead: true });
  const e = await runPull(r.ports);
  check('unreadable download fails cleanly', e.kind === 'failed' && r.cache.size === 0 && r.local.length === 0 && r.live() === LIVE_BEFORE, JSON.stringify(e));
}

// 12. the app-open check does not ask Drive on every glance
{
  const t = Date.UTC(2026, 11, 13, 20, 0, 0);
  check('off is never due', !pullDue({ on: false, lastTryAt: 0, newestPcAt: 0 }, t));
  check('5h later not due', !pullDue({ on: true, lastTryAt: t - 5 * 3_600_000, newestPcAt: 0 }, t));
  check('6h later due', pullDue({ on: true, lastTryAt: t - PULL_GAP_MS, newestPcAt: 0 }, t));
  check('clock moved backwards is due again', pullDue({ on: true, lastTryAt: t + 3_600_000, newestPcAt: 0 }, t));
}

// 13. the Drive name is not the stored name: the app renames an imported file from its own header (upload time ≠ made time)
{
  const pc = driveFile('pc', 14);                              // Drive names it after the upload: 14:00
  const header = 'backup-2026-12-13T13-58-00.msbak';           // the backup itself was made at 13:58
  const r = rig({ files: [pc], headerName: header });
  const e = await runPull(r.ports);
  check('applies the name the import returned, not the Drive name', e.kind === 'applied' && e.name === header, JSON.stringify(e));
  check('verify and restore look for the file that exists', r.calls.includes(`apply:${header}`) && !r.calls.includes(`apply:${pc.localName}`), r.calls.join(','));
  check('the list holds the imported name and the data was replaced', r.local.some((l) => l.name === header) && r.live() === `pulled:${header}`);
}

// 14. a file that could not be applied right away is applied on the next check, not skipped forever
{
  const pc = driveFile('pc', 14);
  const r = rig({ files: [pc], canApply: false });
  const first = await runPull(r.ports);
  check('a pull that cannot apply right now parks the file', first.kind === 'added', JSON.stringify(first));
  const parked: PulledFile = { id: first.id, name: first.name, createdTime: first.createdTime, applied: false };
  const again = await runPull(r.ports, 0, [parked]);
  check('a parked file still does not replace data while applying is impossible', again.kind === 'added' && r.live() === LIVE_BEFORE);
  const downloads = r.calls.filter((c) => c.startsWith('download')).length;
  r.setCanApply(true);
  const done = await runPull(r.ports, 0, [parked]);
  check('the parked file is applied on the next check', done.kind === 'applied' && r.live() === `pulled:${parked.name}`, JSON.stringify(done));
  check('applied without downloading it a second time', r.calls.filter((c) => c.startsWith('download')).length === downloads, r.calls.join(','));
  check('the safety copy is still taken first', order(r.calls, 'safety', 'replace'));
}

// 14b. identical contents: nothing is replaced and no safety copy is made
{
  const pc = driveFile('pc', 14);
  const r = rig({ files: [pc], sameData: true });
  const e = await runPull(r.ports);
  check('identical data is reported as same, not applied', e.kind === 'same', JSON.stringify(e));
  check('identical data: live rows untouched and no safety copy', r.live() === LIVE_BEFORE && r.safetyCopies.length === 0, r.calls.join(','));
  check('identical data: the file stays in the list', r.local.some((l) => l.name === pc.localName));
}

// 15. what may hold a replacement back: a backup already running, or the screen being off. Nothing else.
{
  check('a running backup holds the replacement back', !canApplyNow({ driveJobBusy: true, visible: true }));
  check('an off-screen app holds it back', !canApplyNow({ driveJobBusy: false, visible: false }));
  check('an idle visible app lets it through, even after earlier writes this session', canApplyNow({ driveJobBusy: false, visible: true }));
}

// 16. the setup accepts exactly what the computer backup itself accepts
{
  check('a 4-digit computer password is accepted', pullSetupError('1234') === null);
  check('a leading-zero 4-digit password is accepted', pullSetupError('0123') === null);
  check('a long password is accepted', pullSetupError('shop-2026') === null);
  check('only an empty field is refused, in the app\'s own words', pullSetupError('') === 'كلمة المرور مطلوبة' && pullSetupError('   ') === 'كلمة المرور مطلوبة');
}

// 17. the rules themselves
{
  const old = driveFile('pc', 6), mid = driveFile('pc', 10), fresh = driveFile('pc', 14);
  check('picks the newest missing computer backup', decidePull([old, mid, fresh], [mid.localName], true).target?.id === fresh.id);
  check('ignores phone backups as pull candidates', decidePull([driveFile('android', 20)], [], true).reason === 'no-pc');
  check('never picks one older than the newest held', decidePull([old], [mid.localName], true, Date.parse(mid.createdTime)).reason === 'have-newest');
  check('a deleted copy is remembered, not pulled back', decidePull([old], [], true, Date.parse(mid.createdTime)).reason === 'have-newest');
  check('unparsable date does not win over a real one', decidePull([{ ...fresh, createdTime: 'x' }, mid], [], true).target?.id === mid.id);
  check('held by local name counts as held, and held-but-unapplied means apply', decidePull([mid], [{ name: mid.localName }], true).mode === 'apply');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
