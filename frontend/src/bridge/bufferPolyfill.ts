/** Desktop backend modules in the bundle (backupFormat.ts) touch node Buffer at module load.
 *  The bridge never executes those paths, but the module must still evaluate — real polyfill, not a stub. */
import { Buffer } from 'buffer';
(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;
