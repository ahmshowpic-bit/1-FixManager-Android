# Sync status can report "signed out" with no reason - and the card can still say «مرتبط»

Found by `tests-android/session-liveness-proof.ts`, check 2, the first time that proof
actually ran (it had never started: see the runner commits on this branch). Not fixed
here; written down so it is not lost.

## What happens

The proof kills the Google session (a token that answers `auth/user-token-expired`),
runs `restoreQueueSession`, and then asks the status route for the card's data. It
expects:

    signedIn: false, listenerWhy: 'no-session'

It gets:

    signedIn: false, listenerWhy: null

## Why that is not cosmetic

`frontend/src/lib/syncLinkState.ts` decides what the card may claim. A reason that is a
session fact (`'no-session'`, `'no-token'`) beats any remembered linked flag, so the card
shows «ربط حساب Google» and the button that fixes it. With `null` there is no session
fact, `effectiveLinked()` falls back to the remembered flag, and the card can show
«مرتبط بحساب Google» while nothing is signed in - the exact contradiction that file's
header says it exists to end.

`SyncCard.tsx`'s fallback line has the same dependency: `why === 'no-session' &&
sessionActionNeeded` is what prints «الحساب غير مرتبط.». With `null` no line prints, so
he sees a signed-out app with no explanation.

## Where the reason is dropped

`frontend/src/bridge/syncRouter.ts`, `whyNoListener()` (around line 226):

    const whyNoListener = (): typeof watchWhy => {
      if (watch?.running()) return null;
      if (!loadFirestoreConfig()) return 'no-config';
      if (isExplicitlyDisconnected()) return 'no-session';
      return watchWhy;
    };

`watchWhy` is a closure variable that only `startWatch()` sets, and only when it actually
tries and bails (no config, no shop id, not paired, SDK refused). A session that dies
without the watcher attempting to start - the dead-grant case above, an upgrade, a
session cleared by validation - leaves `watchWhy` at `null`, so the route answers `null`
even though it computes `signed = hasQueueSession()` a few lines later in the same
handler and already knows the answer is false.

## What the payload should carry

`listenerWhy: 'no-session'` whenever there is no queue session, unless a more specific
fact applies. The route has everything it needs: the session is already read into
`signed` for the same response.

The fix that suggests itself, in the same function and in the order the watcher uses:
keep `'no-config'`, `'unpaired'`, `'sdk'` and `'no-token'` when `watchWhy` says them -
they are not session facts and the pairing gate must not be read as one (see the header
of `syncLinkState.ts` for the loop that caused) - and fall back to `'no-session'` when
`watchWhy` is null and `hasQueueSession()` is false. That means computing `signed` before
`whyNoListener()` is called, or passing it in.

## Watch out for

- The pairing gate: `'unpaired'` must keep winning. A phone that has never been paired
  needs `linked === true` to render the code entry; reporting `'no-session'` there would
  put the card back into the loop documented in `syncLinkState.ts`.
- The freshness guard: `effectiveLinked` ignores the reason when `statusFresh` is false,
  which covers the poll that predates his own link or disconnect press. Keep that.
- `'no-token'` is the other session fact and has its own line («انتهت جلسة الحساب.»).

## Owner

`frontend/src/bridge/syncRouter.ts` (the drop), with `frontend/src/lib/syncLinkState.ts`
and `frontend/src/modules/settings/components/SyncCard.tsx` as the consumers, and
`tests-android/session-liveness-proof.ts` check 2 as the proof that will go green when it
is fixed. That proof is in `scripts-android/known-red.mjs` today with this exact reason,
so it is not silently red.
