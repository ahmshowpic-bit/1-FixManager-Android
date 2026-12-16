/**
 * One meaning for «اربط حساب Google».
 *
 * The phone had two of them: the sync card's button, which signs the queue in, and the home-screen prompt's button, which only
 * linked the Drive backup and then showed the same-looking toast. He pressed the second, saw «تم ربط حساب Google», and the sync
 * card — correctly — kept saying the account was not linked. Both now call this, so a link always means the same thing.
 */
import { DriveBackup } from './driveBackup';
import { primeFirebaseConfig } from './firebaseConfigBoot';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { signInQueueWithGoogle, signInQueueWithGoogleIdToken } from './firebaseAuth';

export async function linkGoogleAccount(): Promise<{ ok: true; uid: string }> {
  await primeFirebaseConfig();
  const cfg = loadFirestoreConfig();
  if (!cfg) throw new Error('النسخة دي مش متظبطة للمزامنة: مفيش إعدادات Firebase جوه التطبيق.');
  if (cfg.webClientId) {
    const g = await (DriveBackup.signInWithGoogle?.({ webClientId: cfg.webClientId }) ?? Promise.resolve({ cancelled: true }));
    if (g.cancelled) throw new Error('cancelled');
    if (!g.idToken) throw new Error('جوجل ما رجّعتش الـ id token اللي المزامنة بتدخل بيه.');
    const s = await signInQueueWithGoogleIdToken(cfg, g.idToken);
    return { ok: true, uid: s.uid };
  }
  const r = await DriveBackup.connect();
  if (r.cancelled) throw new Error('cancelled');
  if (!r.accessToken) throw new Error('جوجل ما رجّعتش التصريح اللي بيدخل بيه للمزامنة.');
  const s = await signInQueueWithGoogle(cfg, r.accessToken);
  return { ok: true, uid: s.uid };
}
