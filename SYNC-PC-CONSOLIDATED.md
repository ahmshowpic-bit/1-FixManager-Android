# Sync contract: consolidated answers (items 1–4, 6, 7)

Companion to `SYNC-PC-HANDOFF.md` version 4. Item 5 (the payment rule) is **pending Ahmed's decision** and is marked as
such; everything else below is answered from the code, with the fixture that proves it.

Status labels: **TESTED** (a fixture in `tests-android/windows-fixtures.ts` runs it and passes today — 37 checks),
**PROTOTYPE GAP** (do not rely on it), **NOT IMPLEMENTED** (does not exist).

---

## 1. Wire format and size

### 1.1 Format version and exact fields

Format version: **`v: 1`**. There is one packet format and one ack format; no other version exists.

Packet (JSON, UTF-8, one object per file):

| field | type | meaning |
| --- | --- | --- |
| `v` | integer | `1`. A receiver must refuse an unknown value rather than guess. |
| `device` | string | `"android"` or `"pc"` — who wrote it. |
| `instance` | string | 32 lowercase hex chars: the id of the sender's journal (`sync_state.instance`). |
| `at` | string | ISO-8601 UTC with ms, when the packet was built. Informational only. |
| `throughSeq` | integer | the highest `change_log.seq` covered by this packet. This is the batch identity together with `instance`. |
| `rows` | object | table name → array of row objects. A table with no rows is absent (never `null`). |
| `deletes` | array | `[{ "tbl": string, "rowId": integer }]`. May be absent; treat as `[]`. |

Each row object is **every column of that table as stored**, plus one reserved key `__uid` (32 hex). `__uid` is never a
column and is never written to a table.

Ack (JSON):

| field | type | meaning |
| --- | --- | --- |
| `throughSeq` | integer | the packet's `throughSeq`, echoed. |
| `instance` | string | the packet's `instance`, echoed. |
| `at` | string | when the receiver applied it. |

**Batch identity = `(instance, throughSeq)`.** There is no separate batch id: within one journal, `seq` never repeats and
batches are built as prefixes (section 1.2), so the pair names exactly one batch. An ack naming an `instance` that is not
the receiver's current journal is ignored (fixture F).

### 1.2 Ordering across replace-in-place uploads and the 500-entry cap

* Pending work is `change_log` rows with `sent_at IS NULL`, read **in `seq` order**.
* A packet takes the first **500** pending entries, so the batch is always a **prefix** of the pending journal, and
  `throughSeq` is the last entry of that prefix.
* The packet file is replaced in place, so an unread packet can be overwritten. Nothing is lost: entries are only
  marked sent when an ack names them, so the next packet still contains every pending entry — the old ones first, then
  the new ones, still in `seq` order, still capped at 500.
* Because an ack advances a single high-water mark over a prefix, **a later entry can never cause an earlier one to be
  skipped**: the watermark can only move to the end of a prefix that contains every earlier entry.
* Re-sending is always safe (section 2).

### 1.3 A normal exchange (synthetic)

Packet written by the phone (`sync-packet-android.json`):

```json
{ "v": 1, "device": "android", "instance": "3f9a1c7e5b2d48a6c0e1f2a3b4c5d6e7",
  "at": "2026-12-13T20:14:02.517Z", "throughSeq": 42,
  "rows": {
    "customers": [ { "id": 3, "name": "محمد", "phone": null, "notes": null,
      "created_at": "2026-12-13T09:59:00.000Z", "updated_at": "2026-12-13T09:59:00.000Z",
      "deleted_at": null, "pinned_at": null, "updated_by": null,
      "__uid": "6f1c2a9d4b7e45c8a1f30d2e5b6c7a8d" } ],
    "repairs": [ { "id": 1, "repair_number": 1, "device_code": "DV-0001", "customer_id": 3,
      "device_type": "موبايل", "device_model": "A15", "problem": "شاشة مكسورة",
      "parts_total": 0, "labor_cost": 20000, "discount": 0, "total": 20000, "status": "in_repair",
      "received_at": "2026-12-13T09:59:30.000Z", "delivered_at": null, "notes": null,
      "created_at": "2026-12-13T09:59:30.000Z", "updated_at": "2026-12-13T09:59:30.000Z",
      "deleted_at": null, "is_quick": 0, "warranty_days": 0, "code_prefix": "MB", "code_number": 1,
      "updated_by": null, "__uid": "b2e4f60a1c3d47e89a0b1c2d3e4f5a6b" } ]
  },
  "deletes": [] }
```

Ack written by the computer (`sync-ack-android.json`):

```json
{ "throughSeq": 42, "instance": "3f9a1c7e5b2d48a6c0e1f2a3b4c5d6e7", "at": "2026-12-13T20:15:03.120Z" }
```

### 1.4 A retry (synthetic)

1. The phone writes packet `throughSeq = 42` and uploads it. **The upload succeeds, the computer never reads it.**
2. No ack appears, so the phone's entries 1..42 stay pending.
3. The shop keeps working; the phone now has entries 43..47 too.
4. Next exchange: the phone builds a new packet with the first 500 pending entries — **1..47** — `throughSeq = 47`, and
   replaces the file. Nothing was skipped; 1..42 are simply sent again.
5. The computer applies it: rows it already had resolve by `__uid`/`id_map` and count `unchanged`; the five new ones are
   inserted. It writes `{"throughSeq": 47, ...}`.
6. The phone marks 1..47 sent.

Other direction, ack lost instead: the computer applied 42 and wrote its ack, the ack file was then overwritten by a
later, older-content write (possible if the phone's own upload of an ack for the other direction raced). The phone sees a
lower `throughSeq`, marks fewer entries sent, and re-sends the rest. Re-sending is a no-op on the other side.

### 1.5 Splitting by encoded size at 4 MiB — IMPLEMENTED AND TESTED (phone)

The phone now builds a packet against a byte cap (4 MiB, `PACKET_MAX_BYTES`) and cuts it by **whole journal entries from
the end** until it fits, so a packet is always a prefix of the pending journal and a row always travels with the rows it
points at (`tests-android/split-proof.ts`, 17 checks):

* the batch is rebuilt for a shorter prefix, never by dropping a parent (`b`: every repair in the capped packet carries
  its customer in the same packet);
* `throughSeq` becomes the last entry of the prefix that was kept, so the ack covers exactly what was sent;
* a parent the other device already acknowledged is not re-sent, so a large parent cannot make every later packet too
  big (`c`: the later packet carries the repair only, and it still lands);
* a row that can never fit **throws** `PACKET_TOO_LARGE` naming the table, the row and the cap, nothing is uploaded, the
  work stays pending, and the app shows it instead of failing silently (`d`).

The rule, for parity:

1. Build the batch as today (prefix of pending, ≤500 entries) and encode it.
2. While the encoded size > 4 MiB, drop **whole rows from the tail** (highest `seq` first, and any row that only that
   entry needed), recompute `throughSeq` as the highest `seq` still covered. Never split a row.
3. Keep the dependency rule: a row is only dropped from a batch if it is not required by a row that stays. Since
   dependencies are sent **before** the rows that need them (the sender walks parents first), dropping from the tail
   never strands a child.
4. **A dependency set that cannot fit:** if a row plus its required parents exceed the cap, send the parents alone in a
   batch of their own (with a `throughSeq` covering their entries), ack it, then send the child in the next batch. The
   child's references then resolve against rows the receiver already has.
5. **A single row larger than the cap** can never be delivered. Report it to the owner as an error with the table and
   row id; do not retry forever. (The phone has no such row today: the largest column is a text note.)

---

## 2. Durable ack semantics

### 2.1 What lets `throughSeq` advance

`throughSeq` may advance only when **all three** have happened on the receiving device:

1. the packet file was read whole and parsed (a truncated file is not a packet);
2. `applyMergeBundle` completed, in **one transaction**, with the journal paused;
3. the ack file was written.

If the process dies before (3), the ack is simply not there and the sender re-sends. If it dies during (2), the
transaction rolls back and the ack is not written.

### 2.2 Durable state per outcome

| outcome inside the packet | what is stored on the receiving device | durable? | retried later? |
| --- | --- | --- | --- |
| applied (inserted or updated) | the live row + baseline | yes | no need |
| parked as a conflict | the full remote row in `sync_conflict.remote_row` + the question | yes | no — the owner answers |
| missing reference | nothing until the last pass; then a `sync_conflict` row with `reason='missing-reference'` | yes (as a question) | retried inside the same apply (up to 3 passes) before being held |
| rejected (`no id`) | nothing | **no** | no — reported in the run result's `skipped` list and shown, then gone |
| `mapped row is gone` | nothing | **no** | same as above |
| delete notice | a `sync_notice` row; **no row change** | yes (as a notice) | no — the owner answers; a replay does not reopen an answered notice |

Mixed outcomes in one packet are normal. Example: a packet with 6 rows and 1 delete ends as 3 applied, 1 parked as a
conflict, 1 skipped (`no id`), 1 held as a missing reference, and 1 notice — the ack still advances to that packet's
`throughSeq`, and every one of those six outcomes is visible to the owner (conflict card, notice card, or the run
result's skipped line) except the two non-durable skips, which are shown once.

### 2.3 Lost and replayed packets and acks

| event | result |
| --- | --- |
| packet lost | entries stay pending; the next packet re-sends them |
| packet replayed after being applied | every row resolves to its local row; inserts 0; conflicts 0 (fixture B replay) |
| ack lost | the sender re-sends; harmless |
| ack replayed / out of order | a lower `throughSeq` marks fewer entries sent; a higher one cannot exist for entries not yet sent |
| ack from another journal | ignored (fixture F) |
| packet from another journal (peer reinstalled) | rows carry new `__uid`s, so they insert as new rows; see item 3 |

---

## 3. Restore and identity resets

### 3.1 What exists

`sync_state.instance` (migration 026) is a random 32-hex id created when the database is created. It travels in every
packet and is echoed in every ack.

### 3.2 Reinstall / fresh install — TESTED (fixture F)

* New database → new `instance`.
* `id_map`, `sync_row`, `sync_uid`, `sync_conflict`, `sync_notice`, `change_log` are all empty.
* Any ack left in Drive names the old instance → **ignored**; the sender's pending work is never falsely marked sent.
* Incoming packets from the peer: rows arrive with uids this device has never seen → they insert as new rows. Nothing is
  lost, and the two sides converge on the peer's data. Duplicate *content* is possible (the same repair exists on both
  sides as two rows); that is the same outcome as a first-ever pairing.

### 3.3 Journal sequence reset (id ranges re-pinned, sequences moved) — TESTED by construction

`ensureIdRange` pins **row id** blocks, not `change_log.seq`. The journal is untouched, the instance is unchanged, and
acks stay valid. No action needed.

### 3.4 Backup restore — PROTOTYPE GAP

A restore replaces the whole database file, and the restored copy carries the `instance` it had when the backup was
taken. Consequences:

* An ack written **before** the restore still matches the restored instance, so entries with a low `seq` in the restored
  journal could be marked sent although the other device never received them.
* `id_map`, `sync_row` and `sync_uid` are restored too, so they describe a past that may no longer match the peer: the
  peer's rows are at whatever state they are now, and the local baselines are from before the backup.

**Not implemented.** The remediation, in order (the first is the phone's to do, the rest both sides):

1. After any restore, rotate the journal id:
   `UPDATE sync_state SET instance = lower(hex(randomblob(16)));`
2. Treat the peer's next packet as first contact: because its `instance` differs from what you last recorded for it,
   clear `id_map` and `sync_row` rows for that peer and re-learn. (`id_map` has no peer column today: this needs a
   column or a per-peer table. **Not implemented.**)
3. Keep `sync_uid` — the uids came from the backup and still identify those rows on the peer.
4. Expect a full re-send: the restored journal has `sent_at` set for old entries, so the phone will not re-send them.
   The peer must therefore be able to send a full snapshot (its own pending set may be small). **Not implemented** on the
   phone; the Windows side should provide "send everything" as an operation, because that is the only way to converge
   after a restore.

### 3.5 Synthetic pre/post-restore fixture (the shape the tests will take)

```
setup   phone and computer paired, one repair each, both acked, phone journal seq 1..5, instance I1
step 1  phone restores a backup taken before seq 4..5 existed
        -> phone journal now 1..3, instance still I1 (TODAY) / I2 (AFTER THE FIX)
step 2  computer writes an ack {throughSeq: 5, instance: I1}
        -> today: phone marks 1..3 sent, and 4..5 are gone with the restore anyway (acceptable)
        -> risk: any entry created after the restore with seq 4 or 5 would be marked sent without being sent
step 3  after the fix: the ack names I1, the phone is I2, nothing is marked sent, the phone re-sends 1..3
```
**Status: designed, not implemented, not tested.** The fix is step 1 above plus a per-peer mapping table; the fixture
does not exist yet.

---

## 4. UID dedupe and references

### 4.1 The case in the question — TESTED (fixture H)

A matched event keeps its **local** uid. The incoming copy's uid is stored nowhere on the local row. What is stored is
the *remote id → local id* translation, and since migration 028 there are two places for it:

* `id_map` — one row per local row (`UNIQUE(tbl, local_id)`), the primary translation.
* `sync_alias` — every remote id ever seen for a row, without the local uniqueness, backfilled from `id_map`.

So when a later batch contains a row that **points at the incoming copy**, the reference is translated through
`id_map` **or** `sync_alias` and resolves. Fixture H: the same stock movement is typed three times across the two
devices; it counts once on the phone; a later capital row on the computer that references the *second* copy arrives and
is translated to the local movement id, with nothing parked.

Before migration 028 this case **failed**: the second copy got no mapping, so a later reference to it was held as a
missing reference and never retried. That was a real gap, now closed.

### 4.2 Linked payments, capital and profit with delayed delivery — TESTED (fixtures A, D4)

* A payment, its cash row and its profit row are written in one transaction on the source device, so they arrive in one
  packet.
* If a payment is recognised as the same event, its cash and profit rows are folded onto the local ones even though their
  own `created_at` differs by seconds between devices (fixture D4). Folding only happens when the local row exists, so
  two genuinely separate collections of the same amount both survive.
* A capital row referencing a profit row written with it lands in the same apply because the merge walks its table order
  again for rows waiting on a reference (fixture A).

### 4.3 When the numeric `id_map` fallback is safe

Safe when a mapping exists for `(tbl, remote_id)`: that means this device has already applied that exact remote row, and
remote row ids are never reused (AUTOINCREMENT).

**Not** safe when the peer's ids were replaced by restoring an older backup on that side: the same numeric id can then
name a different row. The uid is checked first for exactly this reason. **PROTOTYPE GAP:** `id_map`/`sync_alias` are not
invalidated when a peer's `instance` changes (item 3.4 step 2).

### 4.4 When a row must be held

* A reference that cannot be translated after the last retry pass → held as `missing-reference`, shown to the owner, and
  never guessed.
* A row both devices changed since the last agreement → held as `changed-here`.
* A row that already exists locally with no baseline → held as `changed-here` (never silently applied).

### 4.5 Cyclic references

**Allowed by the schema, never produced by the app.** `capital_transactions.ref_type` may be `'profit_transaction'` and
`profit_transactions.ref_type` may be `'capital_transaction'`, and nothing prevents a cycle. The app's only such write is
a transfer that creates a profit row (no reference) plus a capital row pointing at it — one direction.

A true cycle cannot be resolved by retrying: after three passes each row is held as a `missing-reference` conflict and
the owner must answer. **The Windows side must not create cyclic references.**

---

## 5. Payment rule — pending Ahmed's decision

Not answered here on purpose. The tested behaviour and the options are in `SYNC-PC-ANSWERS.md`, section 4 (fixtures D1,
D2, D3, D4). Two facts will not change whatever he decides: the match is exact (no fuzzy matching anywhere), and a
payment recognised as the same event folds its cash and profit rows with it.

---

## 6. Delete notices

**The rule, settled and implemented on the phone: a delete is reported and asked about, never applied on another
device's word.**

### 6.1 Wire fields

* **Soft delete:** the row appears in `rows` as usual, with `deleted_at` set to a timestamp. The receiving side **drops
  that column before applying anything** (`deleted_at` is in the local-only set in both the merge and the conflict
  resolver), so the row stays exactly as it is and a notice is recorded instead.
* **Hard delete:** the row cannot appear in `rows` at all; it appears in `deletes` as `{ "tbl": "customers", "rowId": 9 }`.
  The receiving side resolves `rowId` to a local row through `id_map`/`sync_alias` (or `NULL` when it never arrived),
  records the same notice, and reports the entry in the run result's `skipped` list with reason
  `deleted on the other device`.
* There is no `deleted: true` flag on rows and no tombstone table that hides anything.

### 6.2 Durable storage

```sql
CREATE TABLE sync_notice (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl TEXT NOT NULL, remote_id INTEGER NOT NULL, local_id INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('deleted-elsewhere')),
  at TEXT NOT NULL, resolved_at TEXT,
  resolution TEXT CHECK (resolution IS NULL OR resolution IN ('deleted-here','kept')),
  UNIQUE (tbl, remote_id, kind)
) STRICT;
```

### 6.3 Display and answers

«الكومبيوتر شال» — one card per notice, the row named the way he knows it («عميل: سيد», «جهاز في الإصلاح: PC-0001»),
with the sentence «الكومبيوتر شال الحاجة دي. لسه موجودة عندك زي ما هي، وانت اللي تقرر.» and two buttons:

* «شيلها من عندي كمان» (`deleted-here`) — sets `deleted_at` on the local row **as an ordinary local change**, so it is
  journaled and the other device hears about it; then closes the notice.
* «سيبها» (`kept`) — writes nothing; the notice closes.

A line above the questions reports any rows from the last run that were skipped, so nothing arrives invisibly.

### 6.4 Replay behaviour — TESTED (fixture G2)

The notice is keyed `(tbl, remote_id, kind)`. A replayed packet or a repeated publish of the same deletion does **not**
reopen an answered notice. A *different* deleted row gets its own notice.

### 6.5 Proof that neither path can hide or delete a local row — TESTED (fixtures G1–G5)

| fixture | claim |
| --- | --- |
| G1 | a packet carrying `deleted_at` leaves the row visible here, and the row's own `deleted_at` stays `NULL` |
| G2 | «سيبها» keeps the row, closes the notice, and the same deletion arriving again does not ask again |
| G3 | «شيلها من عندي كمان» hides it only after he says so, and that deletion is a local change |
| G4 | a hard delete leaves the row on the other device, arrives as a notice, and is reported in the run result |
| G5 | choosing the other device's version in a conflict neither deletes nor un-deletes a row (`deleted_at` is excluded there too) |

---

## 7. Data protection

### 7.1 The minimum allowlist — TESTED (fixture E, extended below)

A packet contains **only** these 15 tables, and for each row every column **except**:

* `deleted_at` (local-only since version 4: it never travels as a value),
* `items.quantity` and `items.usage_count` (derived by triggers; sent but ignored on apply),
* `id` (translated) and `__uid` (identity).

Tables: `categories`, `device_models`, `items`, `customers`, `suppliers`, `repairs`, `repair_items`, `repair_payments`,
`repair_status_history`, `supplier_purchases`, `supplier_payments`, `supplier_payment_allocations`, `stock_movements`,
`capital_transactions`, `profit_transactions`.

Never in a packet, at any version:

* **`technicians`** — carries `pin_hash`. Excluded from the merged set in version 3; no merged table references a
  technician, so nothing is lost. No login row is ever created on the receiving side.
* `settings` (shop identity, PIN/lock state, licence), `activity_log`, `security_events`, `repair_photos` (photos stay on
  the device), `item_compatible_models`.
* Every sync bookkeeping table (`change_log`, `sync_state`, `id_map`, `sync_alias`, `sync_row`, `sync_conflict`,
  `sync_uid`, `sync_notice`).
* Device secrets of any kind: the database key, the licence, tokens, vault data. None of these are in any merged table.

Fixture E asserts three things: a packet built on a device that has a technician and a customer contains only
`customers`; the string `pbkdf2` never appears in it; and the merged set is exactly the 15 allowlisted tables, with none
of `settings`, `activity_log`, `security_events`, `repair_photos`, `item_compatible_models` or any sync bookkeeping
table reachable at all — they are not in the set, so no packet can carry them whatever rows they hold.

### 7.2 How packet data is protected before live use

**Today: only by Google Drive.** Packets are plain JSON in the user's own `appDataFolder`. The `.msbak` backups are
SQLCipher-encrypted; packets are not. **PROTOTYPE GAP.**

If the Windows side adds an envelope, both sides must ship it together, and the shape should be:

* a version byte + AES-256-GCM with a key derived from a shared secret the two devices already hold (the backup password
  or a dedicated sync passphrase), the `instance` as associated data so a packet cannot be replayed across journals;
* the ack encrypted the same way;
* the Drive file names unchanged (the receiver learns the format from the version byte).

Nothing of this exists. Do not implement it unilaterally: an encrypted packet that the phone cannot read is a silent
sync failure.

### 7.3 Synthetic visibility check across the two existing OAuth clients — NOT VERIFIABLE FROM HERE

I cannot run it: there is no Windows build in this environment and no live Drive session. What we do know is that
cross-device visibility already works in the shipped product (a PC backup restores on the phone and the other way
round), so the current arrangement already gives both apps a shared view of `appDataFolder`.

The exact check to run, from both apps, with synthetic data only:

1. Phone: write `sync/packet-android.json` with a synthetic packet (one customer row).
2. PC: list `appDataFolder` and read that file back; assert the body matches byte for byte.
3. PC: write `sync/ack-android.json`; phone: read it back and assert `throughSeq` matches.
4. Repeat in the other direction with `packet-pc` / `ack-pc`.
5. Then run one full exchange with synthetic data and confirm both sides converge and the acks are consumed.

If step 2 fails, the two clients do not share the folder and the identical-client question becomes a requirement; if it
passes, it stays an open question and nothing needs changing.

---

## Open items

| # | item | kind |
| --- | --- | --- |
| 2 | a rejected row (`no id`, `mapped row is gone`) is shown once but not stored | prototype gap |
| 3 | a restore keeps the journal `instance`; `id_map`/`sync_row` are not per-peer and are not cleared | prototype gap |
| 4 | packets are not encrypted | prototype gap / product choice |
| 5 | payment match key (two real payments can collapse) | pending Ahmed |
| 6 | after-save sync trigger, journal pruning | not built |
| 7 | the phone's Java Drive methods are uncompiled here | unverified |

