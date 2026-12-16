/**
 * The queue, pushed instead of polled.
 *
 * The REST client can only ask "anything new?" on a timer, and Firestore bills a minimum of one document read for every
 * query — even one that returns nothing. On the shop's plan that turned an idle open program into thousands of reads a day.
 * A listener is billed only when a document in its result set changes, so this is the shape that costs what the shop actually
 * does. It hands its documents to applyDocuments, the same function the REST drain uses: one merge, one cursor, no second way
 * to apply, and a change that arrives by both paths is applied once.
 *
 * The plain reads and writes stay on the REST client. This file is only the feed.
 */
import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import {
  getFirestore, collection, doc, getDoc, onSnapshot, orderBy, query, startAt, where,
  type DocumentChange, type QuerySnapshot, type Unsubscribe,
} from 'firebase/firestore';
import type { ADb } from '../database/adb';
import type { FirestoreConfig } from './firestoreConfig';
import type { ChangeDocument } from './firestoreClient';
import { changeName } from './firestoreClient';
import { applyDocuments, readCursor } from './firestore';

/**
 * How the feed is doing, in words the card can print. `live` is only true once the SDK has actually delivered a snapshot: an
 * attached query that never answers is not alive, and the old code called it alive anyway.
 */
export type QueueHealthState = 'attaching' | 'live' | 'error';
export interface QueueHealth {
  state: QueueHealthState;
  /** documents applied through the feed since the app started: 0 while it is attaching, and 0 forever when it is dead */
  delivered: number;
  /** when the last one arrived, ISO, or null */
  lastAt: string | null;
  /** why it is not working, as the SDK said it (permission-denied, unavailable, ...), or null */
  reason: string | null;
}

export interface QueueListener {
  stop(): Promise<void>;
  running(): boolean;
  /** what the card shows: alive, attaching, or dead with a reason */
  health(): QueueHealth;
  /** the SDK's own id token, so the REST client can share one sign-in instead of opening a second */
  token(): Promise<string | null>;
  uid(): string | null;
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');
const asNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0) || 0);

/** One document from the feed, in the shape the merge already understands. */
function toChange(id: string, data: Record<string, unknown>): ChangeDocument {
  return {
    id, instance: asString(data.instance), seq: asNumber(data.seq), device: asString(data.device), tbl: asString(data.tbl),
    rowId: asNumber(data.rowId), op: asString(data.op), at: asString(data.at),
    row: asString(data.row) || null, uid: asString(data.uid) || null, agreed: data.agreed === true,
    parents: asString(data.parents) || '[]',
  };
}

/**
 * Watch one device's queue while the program is open. Throws when there is no signed-in session — the caller then keeps the
 * run-on-open path and says nothing to him.
 */
/**
 * Which way into the feed this caller needs.
 *
 * `app` means the SDK already holds a signed-in user (the phone after a restart restores it), so the feed simply uses that
 * app — no credential exchange, and therefore no way to hand Google's credential helper the wrong kind of token. That mix-up
 * is what produced «Invalid id_token in IdP response» on his phone: a restored FIREBASE id token was fed to
 * GoogleAuthProvider.credential(), which only accepts a GOOGLE id token.
 *
 * `idToken` is the Windows path: a fresh consent, no SDK user yet, so the Google id token is exchanged once.
 */
export function queueIdentity(a: { app?: unknown; idToken?: string | null }): 'app' | 'credential' | 'none' {
  if (a.app) return 'app';
  return a.idToken ? 'credential' : 'none';
}

export async function listenQueue(a: {
  config: FirestoreConfig;
  db: ADb;
  device: string;
  peers: string[];
  /** an app whose Auth already holds the signed-in user: the feed uses it exactly as it is */
  app?: FirebaseApp | null;
  /** the GOOGLE id_token from the consent (Windows). Never a Firebase id token. */
  idToken?: string | null;
  onApplied?: (n: number) => void;
}): Promise<QueueListener> {
  const cfg = a.config;
  const identity = queueIdentity(a);
  if (identity === 'none') throw new Error('no signed-in session: link the Google account first');
  const ownsApp = identity === 'app' ? false : true;
  const app: FirebaseApp = a.app ?? initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, `fixmanager-${Date.now()}`);
  let stopped = false;
  const health: QueueHealth = { state: 'attaching', delivered: 0, lastAt: null, reason: null };
  const unsubs: Unsubscribe[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  try {
    const auth = getAuth(app);
    // A restored session already has its user in this app: nothing to exchange. The Windows consent has no user yet, so its
    // GOOGLE id token is exchanged once here.
    const cred = identity === 'credential' ? await signInWithCredential(auth, GoogleAuthProvider.credential(a.idToken!)) : null;
    const fs = getFirestore(app);
    const shop = (cred?.user ?? auth.currentUser)?.uid ?? '';
    if (!shop) throw new Error('no signed-in session: link the Google account first');
    for (const peer of a.peers) {
      // which journal the peer is on now: a reinstalled device starts its sequence again, and its new journal is a new feed
      const deviceDoc = await getDoc(doc(fs, 'shops', shop, 'devices', peer));
      const instance = asString(deviceDoc.data()?.instance);
      const cursor = (await readCursor(a.db, peer, instance)) ?? 0;
      const q = query(
        collection(fs, 'shops', shop, 'changes'),
        where('device', '==', peer), where('instance', '==', instance),
        orderBy('__name__'), startAt(changeName(peer, instance, cursor + 1)),
      );
      unsubs.push(onSnapshot(q, (snap: QuerySnapshot) => {
        // the first snapshot, even an empty one, is the proof the query attached: from here the feed is live
        health.state = 'live'; health.reason = null;
        const docs = snap.docChanges()
          .filter((c: DocumentChange) => c.type === 'added' || c.type === 'modified')
          .map((c: DocumentChange) => toChange(c.doc.id, c.doc.data() as Record<string, unknown>));
        if (!docs.length) return;
        // one apply at a time, in arrival order: the merge is a transaction and the cursor moves with it
        chain = chain.then(() => applyDocuments(a.db, peer, docs))
          .then((r) => {
            const n = Object.values(r.inserted).reduce((s, x) => s + x, 0) + Object.values(r.updated).reduce((s, x) => s + x, 0);
            if (n) { health.delivered += n; health.lastAt = new Date().toISOString(); if (a.onApplied) a.onApplied(n); }
          })
          .catch((e: unknown) => { health.state = 'error'; health.reason = String((e as Error)?.message ?? e).slice(0, 160); });
      }, (e: unknown) => {
        // a refused or broken listen is NOT silent any more: the card says which, and the run-on-open path still carries it
        health.state = 'error';
        health.reason = String((e as { code?: string })?.code ?? (e as Error)?.message ?? e).slice(0, 160);
      }));
    }
    return {
      running: () => !stopped,
      health: () => ({ ...health }),
      async stop(): Promise<void> {
        stopped = true;
        for (const u of unsubs) { try { u(); } catch { /* already gone */ } }
        // the app we did not create belongs to the sign-in screen: deleting it would take his session with it
        if (ownsApp) await deleteApp(app).catch(() => undefined);
      },
      async token(): Promise<string | null> {
        try { return await (cred?.user ?? auth.currentUser)?.getIdToken() ?? null; } catch { return null; }
      },
      uid: () => shop,
    };
  } catch (e) {
    if (ownsApp) await deleteApp(app).catch(() => undefined);
    throw e;
  }
}
