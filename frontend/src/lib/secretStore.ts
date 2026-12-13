import { registerPlugin } from '@capacitor/core';

/** Phone-only secret storage backed by the Android Keystore (see SecretStorePlugin.java). `key` picks a slot: omitted
 *  or 'pin' is the automatic-backup number, anything else is its own secret (the computer backup password uses 'pc'). */
interface SecretStorePlugin {
  set(d: { value: string; key?: string }): Promise<void>;
  get(d: { key?: string }): Promise<{ value: string }>;
  has(d: { key?: string }): Promise<{ has: boolean }>;
  clear(d: { key?: string }): Promise<void>;
}
const native = registerPlugin<SecretStorePlugin>('SecretStore');
export const SecretStore = {
  set: (value: string, key?: string) => native.set({ value, ...(key ? { key } : {}) }),
  get: async (key?: string) => (await native.get(key ? { key } : {})).value,
  has: async (key?: string) => (await native.has(key ? { key } : {})).has,
  clear: (key?: string) => native.clear(key ? { key } : {}),
};
