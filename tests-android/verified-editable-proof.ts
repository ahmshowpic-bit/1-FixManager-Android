import { bootstrapGuardAsync } from '../backend/src/bridge/bootstrapGuardAsync';

let passed = 0; let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); ok ? passed++ : failed++; };

async function run(state: string, verifiedGeneration: string | null): Promise<{ blocked: boolean; queued: boolean }> {
  const db = {
    get: async (sql: string) => sql.includes('FROM sync_bootstrap')
      ? { state }
      : verifiedGeneration === null ? undefined : { value: verifiedGeneration },
  } as never;
  let queued = false; let blocked = false;
  const next = (error?: unknown) => { if (error) blocked = true; else queued = true; };
  bootstrapGuardAsync(db)({ method: 'PUT', path: '/devices/repairs/1' } as never, {} as never, next as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { blocked, queued };
}

for (const state of ['bootstrapping', 'verifying', 'verify-failed', 'pairing']) {
  const result = await run(state, '7');
  check(`verified phone stays editable during ${state}`, !result.blocked && result.queued);
}
const fresh = await run('bootstrapping', null);
check('brand-new phone remains read-only before first verified transfer', fresh.blocked && !fresh.queued);
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
