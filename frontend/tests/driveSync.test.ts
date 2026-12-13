import { describe, expect, it } from 'vitest';
import { drivePacketStore } from '../src/lib/driveSync';
import { otherPlatform } from '../src/lib/syncExchange';

/** A stand-in for the native DriveSync plugin: one folder of files, no network. */
const install = () => {
  const files: Record<string, string> = {};
  (globalThis as unknown as { window?: unknown }).window = {
    __FM_DRIVE_SYNC__: {
      syncPut: async ({ name, body }: { name: string; body: string }) => { files[name] = body; return { name }; },
      syncGet: async ({ name }: { name: string }) => ({ name, present: name in files, body: files[name] ?? '' }),
    },
  };
  return files;
};

describe('the sync files on Drive', () => {
  it('writes a packet and reads it back', async () => {
    install();
    const store = drivePacketStore();
    await store.put('sync/packet-phone.json', '{"throughSeq":7}');
    expect(await store.get('sync/packet-phone.json')).toBe('{"throughSeq":7}');
  });

  it('reports a file the other device has not written yet as absent, not as an error', async () => {
    install();
    expect(await drivePacketStore().get('sync/packet-computer.json')).toBeNull();
  });

  it('passes the native failure through so the caller can tell him the sync did not run', async () => {
    (globalThis as unknown as { window?: unknown }).window = {
      __FM_DRIVE_SYNC__: { syncPut: async () => { throw Object.assign(new Error('NOT_CONNECTED'), { code: 'NOT_CONNECTED' }); }, syncGet: async () => ({ name: '', present: false, body: '' }) },
    };
    await expect(drivePacketStore().put('sync/packet-phone.json', '{}')).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('names the other device correctly from either side', () => {
    expect(otherPlatform('android')).toBe('pc');
    expect(otherPlatform('pc')).toBe('android');
  });
});
