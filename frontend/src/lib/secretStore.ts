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
/** Test hook only: browser proofs may install a stand-in before the app loads. Never set in the shipped app. */
const impl = (): SecretStorePlugin => (typeof window !== 'undefined' && (window as unknown as { __FM_SECRET__?: SecretStorePlugin }).__FM_SECRET__) || native;
export const SecretStore = {
  set: (value: string, key?: string) => impl().set({ value, ...(key ? { key } : {}) }),
  get: async (key?: string) => (await impl().get(key ? { key } : {})).value,
  has: async (key?: string) => (await impl().has(key ? { key } : {})).has,
  clear: (key?: string) => impl().clear(key ? { key } : {}),
};
