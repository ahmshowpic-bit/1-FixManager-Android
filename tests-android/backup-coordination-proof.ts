// Run: node --import tsx ../tests-android/backup-coordination-proof.ts (from android/backend)
// Owner rules: one daily Drive backup per account coordinated between devices
// (computer primary, phone covers absence), old copy deleted after verified
// new one (one current total), and sync snapshot/changes deleted from the
// server once received+applied+verified — never before ack.
import { checker } from './protocol-harness';
import { backupDayOf, decideDailyBackup, emptyBackupCoordination } from '../shared/backupCoordination';
import { selectToDelete } from '../frontend/src/lib/backupRetention';
import { cleanupBootstrapGeneration, pruneQueue, sweepBootstrapGenerations } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const T0 = Date.parse('2026-12-18T10:00:00');
const today = backupDayOf(T0);
const st = (p: object) => ({ ...emptyBackupCoordination(), ...p });

// both present: only PC uploads
check('PC present uploads', decideDailyBackup({ role: 'pc', nowMs: T0, peerOnline: true, state: st({}) }).action === 'upload');
check('phone waits while PC present', decideDailyBackup({ role: 'android', nowMs: T0, peerOnline: true, state: st({}) }).action === 'skip');
// PC absent: phone covers
check('phone covers absent PC', decideDailyBackup({ role: 'android', nowMs: T0, peerOnline: false, state: st({}) }).action === 'upload');
// done today by either: nobody uploads again
check('peer done today blocks phone', decideDailyBackup({ role: 'android', nowMs: T0, peerOnline: false, state: st({ peerDoneDay: today }) }).action === 'skip');
check('peer done today blocks PC', decideDailyBackup({ role: 'pc', nowMs: T0, peerOnline: true, state: st({ peerDoneDay: today }) }).action === 'skip');
// simultaneous claim: fresh peer claim wins, stale claim expires
check('fresh peer claim blocks', decideDailyBackup({ role: 'pc', nowMs: T0, peerOnline: true, state: st({ peerClaimDay: today, peerClaimAt: new Date(T0 - 60_000).toISOString() }) }).action === 'skip');
check('stale claim expires, PC covers', decideDailyBackup({ role: 'pc', nowMs: T0, peerOnline: false, state: st({ peerClaimDay: today, peerClaimAt: new Date(T0 - 46 * 60_000).toISOString() }) }).action === 'upload');
// manual always allowed
check('manual always allowed', decideDailyBackup({ role: 'android', nowMs: T0, manual: true, peerOnline: true, state: st({ peerDoneDay: today }) }).action === 'upload');
// next day: yesterday done does not block
check('next day uploads again', decideDailyBackup({ role: 'pc', nowMs: T0 + 86_400_000, peerOnline: true, state: st({ peerDoneDay: today, ownDoneDay: today }) }).action === 'upload');
// unknown peer + stale copy: phone covers
check('unknown peer stale copy phone covers', decideDailyBackup({ role: 'android', nowMs: T0, peerOnline: null, state: st({ peerDoneAt: new Date(T0 - 25 * 3_600_000).toISOString() }) }).action === 'upload');

// retention: one current total across platforms, only after verified keep present
const files = [
  { id: 'new', platform: 'android', createdTime: new Date(T0).toISOString() },
  { id: 'old-pc', platform: 'pc', createdTime: new Date(T0 - 86_400_000).toISOString() },
  { id: 'old-phone', platform: 'android', createdTime: new Date(T0 - 2 * 86_400_000).toISOString() },
];
check('old copies both platforms deleted', JSON.stringify(selectToDelete(files, T0, 'new').sort()) === JSON.stringify(['old-pc', 'old-phone']));
check('nothing deleted before verified copy present', selectToDelete(files, T0, 'missing').length === 0 && selectToDelete(files, T0).length === 0);

// server cleanup with a fake client
const docs = new Map<string, object>([
  ['bootstrap/3', {}], ['bootstrap/3/chunks/a', {}], ['bootstrap/3/chunks/b', {}],
  ['bootstrap/3/meta/ack', {}], ['bootstrap/3/meta/progress', {}],
  ['bootstrap/2', {}], ['bootstrap/2/chunks/a', {}], ['bootstrap/2/meta/ack', {}],
  ['bootstrap/4', {}], ['bootstrap/4/chunks/a', {}],
]);
const fakeClient = {
  listDocs: async (coll: string) => [...docs.keys()]
    .filter((k) => k.startsWith(`${coll}/`) && !k.slice(coll.length + 1).includes('/'))
    .map((k) => ({ id: k.slice(coll.length + 1), fields: {}, updateTime: '' })),
  deleteDoc: async (path: string) => { docs.delete(path); },
  getDoc: async () => null,
} as never;
await sweepBootstrapGenerations(fakeClient, 3);
check('verified + older generations fully deleted', ![...docs.keys()].some((k) => k.startsWith('bootstrap/3') || k.startsWith('bootstrap/2')));
check('future generation untouched', docs.has('bootstrap/4/chunks/a'));

// pruneQueue: only acked changes deleted, offline peer safety
const changes = new Set(['pc_i_1', 'pc_i_2', 'pc_i_3', 'android_j_1', 'android_j_2']);
const pruneClient = {
  getDoc: async (path: string) => path === 'acks/android'
    ? { fields: { throughSeq: 2, rows: '[]', generation: 3 }, updateTime: '' }
    : { fields: { throughSeq: 0, rows: '[]', generation: 3 }, updateTime: '' },
  changeNames: async (device: string, _i: string, _f: number, upto: number) =>
    [...changes].filter((n) => n.startsWith(`${device}_`) && Number(n.split('_').at(-1)) <= upto),
  deleteDoc: async (path: string) => { changes.delete(path.replace('changes/', '')); },
  listDocs: async () => [],
} as never;
const fakeDb = {
  get: async () => ({ value: new Date().toISOString() }),
  run: async () => ({ changes: 0 }),
} as never;
await pruneQueue(fakeDb, pruneClient, { phoneState: 'verified', generation: 3, pcInstance: 'i', phoneInstance: 'j' } as never);
check('acked changes deleted, unacked kept for offline peer',
  !changes.has('pc_i_1') && !changes.has('pc_i_2') && changes.has('pc_i_3') && changes.has('android_j_1'));
void cleanupBootstrapGeneration;
done();
