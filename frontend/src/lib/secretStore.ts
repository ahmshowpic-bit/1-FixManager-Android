import { registerPlugin } from '@capacitor/core';

/** Phone-only secret storage backed by the Android Keystore (see SecretStorePlugin.java). */
interface SecretStorePlugin { set(d: { value: string }): Promise<void>; get(): Promise<{ value: string }>; has(): Promise<{ has: boolean }>; clear(): Promise<void> }
const native = registerPlugin<SecretStorePlugin>('SecretStore');
export const SecretStore = {
  set: (value: string) => native.set({ value }),
  get: async () => (await native.get()).value,
  has: async () => (await native.has()).has,
  clear: () => native.clear(),
};
