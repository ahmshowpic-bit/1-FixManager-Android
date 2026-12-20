/**
 * The build's Firebase config, on the phone.
 *
 * A phone has no home folder and no environment variable to set, so the checked-in client config at
 * `frontend/public/firebase.config.json` is copied into the web bundle and read here once at start-up. Without it there is no
 * projectId and no apiKey, and sign-in cannot work at all.
 */
import { setFirestoreConfig, type FirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';

export const CONFIG_URL = 'firebase.config.json';

/** Reads the bundled config into the loader. Returns it, or null when the build carries none. */
export async function primeFirebaseConfig(fetchImpl: typeof fetch = fetch): Promise<FirestoreConfig | null> {
  try {
    const res = await fetchImpl(CONFIG_URL, { cache: 'no-store' });
    if (!res.ok) return null;
    const raw = (await res.json()) as FirestoreConfig;
    if (!raw || typeof raw.projectId !== 'string' || typeof raw.apiKey !== 'string') return null;
    setFirestoreConfig(raw);
    return raw;
  } catch { return null; }
}
