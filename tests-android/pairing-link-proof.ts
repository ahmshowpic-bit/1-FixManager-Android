// Run: node --import tsx ../tests-android/pairing-link-proof.ts (from android/backend)
//
// Live, build 128, 20 Dec 2026 (his screen recording): he taps «ربط حساب Google», the toast says «تم ربط حساب Google.
// المزامنة تعمل الآن.», and the card immediately goes back to «ربط حساب Google» with «لم تكتمل آخر محاولة مزامنة: لا
// يوجد حساب Google مرتبط بهذا الهاتف». No pairing-code entry anywhere, so the phone could never pair.
//
// Root cause: one word carried two meanings. When the instant feed does not start because this phone is not paired
// yet (core/sync/supervisor feedMayStart), the router reported listenerWhy 'no-session' — the same word it uses for a
// dead Google session. The card treats a fresh 'no-session' as proof the account is unlinked (lib/syncLinkState
// effectiveLinked), and renders the pairing-code entry only while it believes the account IS linked (needsPairingCode).
// So a successful link was overruled by the pairing gate, and the gate could never be cleared because clearing it
// needs the code entry the card refused to draw. The launch error, recorded before the link existed, stayed on the
// card beside the success toast because only a successful exchange clears it.
//
// This proof drives the real router on an unpaired phone with a live session (the exact state right after a link).
import { makeWorld, claim, checker, SHOP } from './protocol-harness';
import { readFileSync } from 'node:fs';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { setFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { linkShop, localBootstrap } from '../backend/src/core/sync/protocol';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { hasQueueSession, setQueueSession, type SyncPlatform } from '../frontend/src/lib/syncExchange';
import { effectiveLinked, listenerReasonIsSessionFact, needsPairingCode } from '../frontend/src/lib/syncLinkState';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
setFirestoreConfig({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: fake.url });
// device-identity auth against the fake, as in disconnect-proof
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  if (u.includes('identitytoolkit') || u.includes('securetoken')) {
    return new Response(JSON.stringify({
      localId: phone.uid, user_id: phone.uid, idToken: phone.uid, id_token: phone.uid,
      refreshToken: 'refresh-1', refresh_token: 'refresh-1', expiresIn: '3600', expires_in: '3600',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url as never, init);
}) as typeof fetch;
// The shop is linked (ensureLinked finds the live session), the phone itself is not paired yet.
await linkShop(phone.db, SHOP);
setQueueSession(phone.shopClient);

const router = new MiniRouter();
router.use('/sync', createSyncRouter(phone.db, 'android' as unknown as SyncPlatform) as never);
router.use(createErrorHandler({ error: () => undefined }) as never);

// 1. The card's state right after a successful link: a live session, the phone still unpaired.
check('1 the link left a live queue session', hasQueueSession() === true);
check('1 the phone is not paired yet', (await localBootstrap(phone.db)).state === 'unpaired');

// 2. The app comes to the front: the feed tries to start and the pairing gate holds it back.
await dispatch(router, 'POST', '/sync/watch', { on: true });
const st = await dispatch(router, 'GET', '/sync', {});
const data = (st.body as { data?: {
  signedIn?: boolean; listenerWhy?: string; sessionActionNeeded?: boolean;
  bootstrap?: { state: string; generation: number; detail?: string | null };
} }).data;
check('2 the status route reports the live session', data?.signedIn === true, JSON.stringify({ signedIn: data?.signedIn }));
check('2 the feed gives the pairing gate its own reason, not the session’s',
  data?.listenerWhy === 'unpaired', JSON.stringify({ why: data?.listenerWhy }));
check('2 the card therefore believes the account is linked — exactly as the toast said',
  effectiveLinked({ linkedKnown: data?.signedIn === true || data?.sessionActionNeeded === false, listenerWhy: data?.listenerWhy as never, statusFresh: true }) === true,
  JSON.stringify({ why: data?.listenerWhy, action: data?.sessionActionNeeded }));
check('2 and the pairing-code entry is on screen, which is how pairing starts',
  needsPairingCode(data?.bootstrap as never, true) === true, JSON.stringify(data?.bootstrap));

// 3. The word that broke it: 'no-session' (a session fact) must still overrule, 'unpaired' must never.
check('3 only a session reason may overrule a live account',
  listenerReasonIsSessionFact('no-session') && listenerReasonIsSessionFact('no-token')
  && !listenerReasonIsSessionFact('unpaired') && !listenerReasonIsSessionFact('no-config') && !listenerReasonIsSessionFact('sdk'));
check('3 the old word is what hid the code entry (the live bug, reproduced)',
  effectiveLinked({ linkedKnown: true, listenerWhy: 'no-session', statusFresh: true }) === false
  && needsPairingCode({ state: 'unpaired', generation: 0, detail: null }, false) === false);
check('3 a dead session still shows «ربط حساب Google»',
  effectiveLinked({ linkedKnown: true, listenerWhy: 'no-session', statusFresh: true }) === false);
check('3 and his own link press is still not overruled by an older status answer',
  effectiveLinked({ linkedKnown: true, listenerWhy: 'no-session', statusFresh: false }) === true);

// 4. The next exchange reports the real outcome, never «لا يوجد حساب Google مرتبط بهذا الهاتف».
const run = await dispatch(router, 'POST', '/sync/run', {});
const runBody = run.body as { success?: boolean; data?: { state?: string }; error?: { message?: string } };
const runMessage = runBody?.error?.message ?? '';
check('4 an exchange after the link no longer says there is no Google account',
  !/لا يوجد حساب Google مرتبط/.test(runMessage), JSON.stringify(runBody).slice(0, 300));
check('4 it reports where the phone really stands: waiting for the computer’s code',
  runBody?.data?.state === 'unpaired', JSON.stringify(runBody?.data ?? runBody).slice(0, 300));

// 5. Source guard: the pairing gate must never report a session reason again.
const routerSrc = readFileSync(new URL('../frontend/src/bridge/syncRouter.ts', import.meta.url), 'utf8');
check('5 the pairing gate assigns its own reason',
  /feedMayStart\(\{[\s\S]{0,300}?\}\)\)\s*\{\s*stopWatch\(\);\s*watchWhy = 'unpaired'/.test(routerSrc));
check('5 no other gate path answers with the session’s word for this state',
  (routerSrc.match(/watchWhy = 'no-session'/g) ?? []).length === 2,
  String((routerSrc.match(/watchWhy = 'no-session'/g) ?? []).length));

done();
