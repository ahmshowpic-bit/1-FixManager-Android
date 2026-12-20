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
import { hasQueueSession } from './syncExchange';

/**
 * The success line is only true if the card will agree with it.
 *
 * Firebase can return a user and still leave no queue session behind (its token refused, or a newer auth event
 * replacing this one). The toast used to come from the sign-in call alone, so it could say «تم ربط» while the card
 * and the exchange went on saying there was no account — the contradiction he filmed on 20 Dec. One check, after the
 * session is applied, keeps the two in one voice: either the session is there and every surface sees it, or he is
 * told the link did not finish and can try again.
 */
const requireSession = (uid: string): { ok: true; uid: string } => {
  if (!hasQueueSession()) throw new Error('لم تكتمل جلسة المزامنة بعد الربط. حاول مرة أخرى.');
  return { ok: true, uid };
};

export async function linkGoogleAccount(): Promise<{ ok: true; uid: string }> {
  await primeFirebaseConfig();
  const cfg = loadFirestoreConfig();
  if (!cfg) throw new Error('المزامنة غير مهيأة في هذه النسخة من التطبيق.');
  if (cfg.webClientId) {
    const g = await (DriveBackup.signInWithGoogle?.({ webClientId: cfg.webClientId }) ?? Promise.resolve({ cancelled: true }));
    if (g.cancelled) throw new Error('cancelled');
    if (!g.idToken) throw new Error('لم يكتمل التحقق من حساب Google. حاول مرة أخرى.');
    const s = await signInQueueWithGoogleIdToken(cfg, g.idToken);
    return requireSession(s.uid);
  }
  const r = await DriveBackup.connect();
  if (r.cancelled) throw new Error('cancelled');
  if (!r.accessToken) throw new Error('لم يكتمل تصريح حساب Google. حاول مرة أخرى.');
  const s = await signInQueueWithGoogle(cfg, r.accessToken);
  return requireSession(s.uid);
}
