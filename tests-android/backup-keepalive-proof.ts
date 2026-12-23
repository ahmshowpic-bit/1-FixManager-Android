/**
 * The foreground service that keeps a copy alive must be held for every copy, and released exactly once.
 *
 * On 1.0.124 only the Drive path held it (lib/driveJob.ts); the card's own «إنشاء نسخة» held nothing, so leaving the
 * app mid-copy let Android kill the process and lose the copy. shared/backupKeepAlive.ts is the counting rule that
 * both paths now share; this proves it without a phone: an injected port stands in for the service.
 *
 * Run from the repo root: npx tsx tests-android/backup-keepalive-proof.ts
 */
import { createBackupKeepAlive } from '../shared/backupKeepAlive';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };

const makePort = (opts: { startThrows?: boolean; stopThrows?: boolean; stageThrows?: boolean } = {}) => {
  const calls: string[] = [];
  return {
    calls,
    port: {
      start: async () => { calls.push('start'); if (opts.startThrows) throw new Error('no service'); },
      stop: async () => { calls.push('stop'); if (opts.stopThrows) throw new Error('no service'); },
      stage: async (s: string, p: number) => { calls.push(`stage:${s}:${p}`); if (opts.stageThrows) throw new Error('no notification'); },
    },
  };
};

// 1) One copy holds it once, and the end releases it once.
{
  const { calls, port } = makePort();
  const ka = createBackupKeepAlive(port);
  await ka.begin();
  check('a copy starts the service', calls.join(',') === 'start', calls.join(','));
  check('the card can see it is held', ka.held() === 1);
  await ka.end();
  check('the end releases it', calls.join(',') === 'start,stop', calls.join(','));
  await ka.end();
  check('a second end does not stop a service it no longer holds', calls.filter((c) => c === 'stop').length === 1);
}

// 2) Overlapping copies: the card's copy and a Drive job share one service.
{
  const { calls, port } = makePort();
  const ka = createBackupKeepAlive(port);
  await ka.begin();          // the card's copy
  await ka.begin();          // a Drive job starts on top
  check('two copies do not start two services', calls.filter((c) => c === 'start').length === 1, calls.join(','));
  await ka.end();            // the card finishes first
  check('the service stays up while the other copy runs', !calls.includes('stop'), calls.join(','));
  check('and it is still held', ka.held() === 1);
  await ka.end();
  check('the last copy to finish stops it', calls.filter((c) => c === 'stop').length === 1, calls.join(','));
}

// 3) The stage in the notification: only while held, throttled, and always on a stage change.
{
  const { calls, port } = makePort();
  const ka = createBackupKeepAlive(port);
  await ka.observe('export', 10);
  check('a stage with no copy running shows nothing', calls.length === 0, calls.join(','));
  await ka.begin();
  await ka.observe('export', 10);
  await ka.observe('export', 12);
  check('a two-point move does not rewrite the notification', calls.filter((c) => c.startsWith('stage')).length === 1, calls.join(','));
  await ka.observe('export', 30);
  check('five points or more does', calls.filter((c) => c.startsWith('stage')).length === 2, calls.join(','));
  await ka.observe('pack', 30);
  check('a new stage always shows, even at the same percentage', calls[calls.length - 1] === 'stage:pack:30', calls.join(','));
  await ka.end();
  check('the stage and the service end together', calls[calls.length - 1] === 'stop', calls.join(','));
}

// 4) Nothing about the service may fail a copy: a service that will not start, stop or notify is swallowed.
{
  const { port } = makePort({ startThrows: true, stopThrows: true, stageThrows: true });
  const ka = createBackupKeepAlive(port);
  let threw = '';
  try { await ka.begin(); await ka.observe('pack', 50); await ka.end(); } catch (e) { threw = String(e); }
  check('a failing service never reaches the copy', threw === '', threw);
  check('and the count still returns to zero', ka.held() === 0);
}

// 5) The card's real shape: the service is released even when the copy itself throws.
{
  const { calls, port } = makePort();
  const ka = createBackupKeepAlive(port);
  const copy = async (): Promise<void> => { await ka.begin(); try { throw new Error('pack failed'); } finally { await ka.end(); } };
  await copy().catch(() => undefined);
  check('a failed copy still releases the service', calls.join(',') === 'start,stop', calls.join(','));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
