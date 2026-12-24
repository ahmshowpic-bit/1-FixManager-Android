/**
 * The keyring record a desktop backup carries, and the modes it can name.
 *
 * The Android build has no keyring of its own: its database key is handed to the WebView by the
 * native side, and a backup's key material is never on the phone. This module survives only
 * because a backup header (and the restore path that reads one) types the record it may carry
 * from a computer. The implementation of the keyring itself lives in the desktop build.
 */
export type KeyMode = 'A' | 'B';

export interface KeyringRecord {
  version: 1;
  mode: KeyMode;
  createdAt: string;
  /** Mode A: base64( safeStorage.encrypt( hex(key) ) ) */
  encryptedKey?: string;
  /** Mode B (future): KDF parameters + salt, never the key. */
  kdf?: { name: 'scrypt' | 'argon2id'; salt: string; params: Record<string, number> };
}
