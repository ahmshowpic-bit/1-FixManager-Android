import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../backend/src/core/database/connection';
import { migrate } from '../../backend/src/core/database/migrator';
import { NodeADb } from '../../backend/src/core/database/adb-node';
import { MiniRouter, dispatch } from '../../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../src/bridge/syncRouter';
import { setQueueSession } from '../src/lib/syncExchange';

/**
 * The phone's live feed must read the COMPUTER's journal. `applyRemote(db, client, peer)` takes the device to read, and the
 * phone passed its own name ('android'), so for two days the feed polled its own changes, applied nothing and burned reads —
 * while the computer's work only appeared after the app was restarted.
 */
const H = { authorization: 'Bearer t', 'content-type': 'application/json' };

function freshDb(): NodeADb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-peer-'));
  const o = openDatabase({ path: path.join(dir, 'shop.db'), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir: path.join(__dirname, '../../backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
  return new NodeADb(o.db);
}

/** A stand-in queue client that records which device's journal was asked for. */
function fakeClient(asked: string[], docs: Array<Record<string, unknown>> = []) {
  return {
    shopId: () => 'shop-1',
    useToken: () => undefined,
    token: () => 'tok',
    publish: async () => undefined,
    publishDevice: async () => undefined,
    devices: async () => ['android', 'pc'],
    deviceInfo: async (d: string) => { asked.push(`deviceInfo:${d}`); return { name: d, at: '', instance: 'inst-pc' }; },
    changes: async (d: string) => { asked.push(`changes:${d}`); return docs; },
  };
}

let stop: (() => Promise<void>) | null = null;
afterEach(async () => { if (stop) { await stop(); stop = null; } setQueueSession(null); });

describe('the phone feed reads the computer, not itself', () => {
  it('asks for the other device\'s journal when it starts watching', async () => {
    process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', apiKey: 'k' });
    const asked: string[] = [];
    setQueueSession(fakeClient(asked) as never);
    const api = new MiniRouter();
    api.use('/sync', createSyncRouter(freshDb(), 'android') as never);

    const r = await dispatch(api, 'POST', '/sync/watch', { on: true }, H);
    expect(r.status).toBe(200);
    stop = async () => { await dispatch(api, 'POST', '/sync/watch', { on: false }, H); };

    // the first tick runs immediately, and it must name the computer
    await new Promise((res) => setTimeout(res, 50));
    expect(asked.some((a) => a === 'changes:pc')).toBe(true);
    expect(asked.some((a) => a === 'changes:android')).toBe(false);
    expect(asked.some((a) => a === 'deviceInfo:pc')).toBe(true);
  });

  it('the computer\'s device is the one whose instance it follows, so its cursor is the one that moves', async () => {
    process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', apiKey: 'k' });
    const asked: string[] = [];
    setQueueSession(fakeClient(asked) as never);
    const db = freshDb();
    const api = new MiniRouter();
    api.use('/sync', createSyncRouter(db, 'android') as never);

    await dispatch(api, 'POST', '/sync/watch', { on: true }, H);
    stop = async () => { await dispatch(api, 'POST', '/sync/watch', { on: false }, H); };
    await new Promise((res) => setTimeout(res, 50));

    const cursors = await db.all<{ peer: string }>('SELECT peer FROM sync_cursor');
    expect(cursors.every((c) => c.peer === 'pc')).toBe(true);
  });
});
