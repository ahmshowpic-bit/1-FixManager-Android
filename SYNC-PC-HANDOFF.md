# Fix Manager — device-to-device sync: compatibility specification

Version of this document: 4.
Changes in 4: deletes are a notice on both sides and are never applied (a `deleted_at` in a packet is ignored, and a
delete arrives in `deletes` as a notice the owner answers); the table count and the ack prose are corrected. Section 11
is rewritten; §10.1, §10.2, §13, §14 and §12 follow it.
Changes in 3: `technicians` is no longer a merged table (its row carries the PIN hash); a bundle is walked again for
rows waiting on a reference that arrives later in the same bundle; an existing baseline is never overwritten when a
device publishes; packets and acks carry the journal's `instance` id (migration 026). Version 2 corrected §10.5.
Covers schema migrations 001–026, phone branch `onboarding`.

This is a specification for a second implementation (Windows) that must exchange data with the phone app.
It describes exactly what the phone side does today. Everything marked **proven** is covered by an automated
proof in the phone repository; everything marked **not built** or **not proven** is a gap you must not assume.

Nothing here contains credentials, tokens, customer data or live data. All examples are synthetic.

---

## 0. Status: what exists, what does not

**Implemented and proven on the phone side**

| Area | Proof (phone repo, run in CI-less local suite) | Result |
| --- | --- | --- |
| Journal of local changes (migration 021) | `tests-android/change-log-proof.ts` | 14 checks |
| Row identity across devices (migration 025) | `tests-android/merge-proof.ts`, `ledger-proof.ts` | 20 + 23 checks |
| Merge with renumbering + reference rewrite (migration 022) | `tests-android/merge-proof.ts` | 20 checks |
| Conflicts held aside, per-row decision (migration 023) | `tests-android/conflict-proof.ts` | 20 checks |
| Ledger dedupe + compensating entries | `tests-android/ledger-proof.ts` | 23 checks |
| Packet build / apply / ack / round trip | `tests-android/transport-proof.ts` | 26 checks |
| Conflict screen (phone UI) | `scripts-android/sync-ui.cjs` (real render, 320/360/390) | 1 end-to-end check |

**Not built, or built but not proven — treat as gaps**

1. **There is no Windows implementation yet.** Nothing here has been exercised across two real devices.
2. The phone's Drive file methods (`DriveBackupPlugin.syncPut` / `syncGet`, Java) are written but **have never been
   compiled or run** in this environment (no JDK / Android SDK available). They are the phone's only unimplemented-risk
   surface. The Windows side must not depend on them until the Android build compiles them and a real exchange runs.
3. **Journal pruning is not wired.** `pruneDelivered(keepDays = 30)` exists but nothing calls it, so the journal grows
   without bound on the phone. A Windows implementation should wire it, and the phone needs it wired too.
4. **Deletes are reported, never applied** (section 11): a `deleted_at` in a packet is ignored, a delete arrives as a
   notice, and the row only disappears here when the owner says so.
5. **The after-save sync trigger is not built.** The phone exchanges once per app launch and on a manual button only.
6. **No application-level encryption of packets.** Packets are plain JSON inside the user's own Drive app data folder.
   The backup files (`.msbak`) are SQLCipher-encrypted; packets are not. This is a known, deliberate limitation.
7. No Windows-side conflict UI exists. The contract for answering a conflict is in section 9; how it is presented is
   the Windows team's decision, but it must be a per-row decision, never an automatic merge.

---

## 1. Model

Two devices, each with its own complete SQLCipher database. There is no server and no shared database.

* Each device records its own writes in a **journal** (`change_log`).
* Each device publishes a **packet** built from its journal: the rows it changed, plus the rows those rows point at.
* Each device **applies** the other device's packet with the **merge** (section 7), which never overwrites a row both
  sides changed; those become **conflicts** (section 9).
* Delivery is confirmed by an **acknowledgement** (section 10). Nothing is marked as sent before the other device says
  it applied it.
* Row ids are local to a device. The **uid** (section 4) is the only identity that travels.

The two databases must have the same schema (section 2) so that a backup taken on one device can be restored on the
other. That is a hard requirement: a backup restore replaces the whole database.

---

## 2. Schema

Schema version: **25** (`schema_migrations` holds 1..25). Types follow SQLite `STRICT` tables.

Conventions:

* All money is **integer piastres** (1 EGP = 100 piastres). Never floats, never strings.
* All timestamps are TEXT, ISO-8601 UTC with milliseconds: `2026-12-13T10:00:00.000Z`
  (produced by `strftime('%Y-%m-%dT%H:%M:%fZ','now')`).
* `deleted_at` means soft-deleted; the row still exists and is still synced.
* `updated_by` is the acting user's name, or NULL.

### 2.1 The 15 merged tables

Columns are listed in table order. `PK` = integer primary key (rowid alias), `U` = unique, `FK→` = declared foreign key.

**categories** (reference data, matched by name)
`id PK`, `name TEXT NOT NULL`, `is_screen INTEGER NOT NULL DEFAULT 0`, `sort_order INTEGER NOT NULL DEFAULT 0`,
`is_system INTEGER NOT NULL DEFAULT 0`, `is_active INTEGER NOT NULL DEFAULT 1`,
`created_at TEXT NOT NULL`

**device_models** (reference data, matched by name)
`id PK`, `name TEXT NOT NULL`, `name_norm TEXT NOT NULL`, `brand TEXT`, `created_at TEXT NOT NULL`


**customers**
`id PK`, `name TEXT NOT NULL`, `phone TEXT`, `notes TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`,
`deleted_at TEXT`, `pinned_at TEXT`, `updated_by TEXT`

**suppliers**
`id PK`, `name TEXT NOT NULL`, `phone TEXT`, `notes TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`,
`deleted_at TEXT`, `updated_by TEXT`

**items**
`id PK`, `name TEXT NOT NULL`, `name_norm TEXT NOT NULL`, `category_id INTEGER NOT NULL FK→categories(id)`,
`brand TEXT`, `internal_code TEXT`, `quantity INTEGER NOT NULL DEFAULT 0` **(derived, never taken from a packet)**,
`min_quantity INTEGER NOT NULL DEFAULT 1`, `purchase_price INTEGER NOT NULL DEFAULT 0` (piastres),
`sell_price INTEGER NOT NULL DEFAULT 0` (piastres), `condition TEXT NOT NULL DEFAULT 'new'`
(`new|refurbished|used`), `origin TEXT` (`original|commercial`, nullable), `screen_type TEXT`, `has_frame INTEGER`
(0/1, nullable), `notes TEXT`, `search_text TEXT NOT NULL DEFAULT ''`, `usage_count INTEGER NOT NULL DEFAULT 0`
**(derived, never taken from a packet)**, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `deleted_at TEXT`,
`updated_by TEXT`

**repairs**
`id PK`, `repair_number INTEGER NOT NULL U`, `device_code TEXT NOT NULL U CHECK GLOB 'DV-[0-9][0-9][0-9][0-9]*'`,
`customer_id INTEGER NOT NULL FK→customers(id)`, `device_type TEXT NOT NULL DEFAULT 'موبايل'`, `device_model TEXT`,
`problem TEXT`, `parts_total INTEGER NOT NULL DEFAULT 0`, `labor_cost INTEGER NOT NULL DEFAULT 0`,
`discount INTEGER NOT NULL DEFAULT 0`, `total INTEGER NOT NULL`,
`status TEXT NOT NULL DEFAULT 'in_repair'` (`in_repair|ready|delivered`), `received_at TEXT NOT NULL`,
`delivered_at TEXT`, `notes TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `deleted_at TEXT`,
`is_quick INTEGER NOT NULL DEFAULT 0`, `warranty_days INTEGER NOT NULL DEFAULT 0`,
`code_prefix TEXT CHECK IN ('DV','MB','PC')` nullable, `updated_by TEXT`, `code_number INTEGER` nullable,
table CHECK: `total = parts_total + labor_cost - discount`

**repair_items**
`id PK`, `repair_id INTEGER NOT NULL FK→repairs(id)`, `item_id INTEGER NOT NULL FK→items(id)`,
`item_name TEXT NOT NULL` (snapshot of the name at that moment), `quantity INTEGER NOT NULL CHECK > 0`,
`price_at_time INTEGER NOT NULL` (sell price charged, piastres), `cost_at_time INTEGER NOT NULL` (cost at that moment),
`created_at TEXT NOT NULL`, `updated_by TEXT`

**repair_payments**
`id PK`, `repair_id INTEGER NOT NULL FK→repairs(id)`, `amount INTEGER NOT NULL CHECK > 0`, `paid_at TEXT NOT NULL`,
`note TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `deleted_at TEXT`, `updated_by TEXT`

**repair_status_history**
`id PK`, `repair_id INTEGER NOT NULL FK→repairs(id)`, `from_status TEXT`, `to_status TEXT NOT NULL`, `note TEXT`,
`changed_at TEXT NOT NULL`

**supplier_purchases**
`id PK`, `supplier_id INTEGER NOT NULL FK→suppliers(id)`, `item_id INTEGER FK→items(id)` (nullable),
`item_name TEXT NOT NULL`, `quantity INTEGER NOT NULL`, `unit_cost INTEGER NOT NULL`, `total_cost INTEGER NOT NULL`,
`paid_amount INTEGER NOT NULL DEFAULT 0`, `purchased_at TEXT NOT NULL`, `note TEXT`, `created_at TEXT NOT NULL`,
`deleted_at TEXT`

**supplier_payments**
`id PK`, `supplier_id INTEGER NOT NULL FK→suppliers(id)`, `amount INTEGER NOT NULL`, `paid_at TEXT NOT NULL`,
`note TEXT`, `created_at TEXT NOT NULL`

**supplier_payment_allocations**
`id PK`, `payment_id INTEGER NOT NULL FK→supplier_payments(id)`, `purchase_id INTEGER NOT NULL FK→supplier_purchases(id)`,
`amount INTEGER NOT NULL`

**stock_movements** (insert-only; UPDATE and DELETE are blocked by trigger)
`id PK`, `item_id INTEGER NOT NULL FK→items(id)`, `change_qty INTEGER NOT NULL CHECK <> 0`,
`reason TEXT NOT NULL` (`opening_balance|purchase_receipt|repair_usage|repair_return|adjustment`),
`price_at_time INTEGER` nullable, `ref_type TEXT` nullable (`repair|supplier_purchase|manual`), `ref_id INTEGER` nullable,
`note TEXT`, `created_at TEXT NOT NULL`, CHECK: `(ref_type IS NULL) = (ref_id IS NULL)`

**capital_transactions** (insert-only; UPDATE and DELETE are blocked by trigger)
`id PK`, `amount INTEGER NOT NULL CHECK <> 0` (signed piastres), `kind TEXT NOT NULL`
(`deposit|withdraw|adjustment|stock_purchase|supplier_payment|repair_collection|repair_adjustment|repair_reversal|profit_transfer`),
`note TEXT`, `ref_type TEXT` nullable (`repair|supplier_payment|stock_movement|profit_transaction`),
`ref_id INTEGER` nullable, `created_at TEXT NOT NULL`,
CHECKs: `(ref_type IS NULL) = (ref_id IS NULL)`; `deposit|repair_collection|profit_transfer` must be positive;
`withdraw|stock_purchase|supplier_payment` must be negative.

**profit_transactions** (insert-only; UPDATE and DELETE are blocked by trigger)
`id PK`, `amount INTEGER NOT NULL CHECK <> 0`, `kind TEXT NOT NULL`
(`repair_collection|repair_adjustment|repair_reversal|withdraw|transfer_to_capital|adjustment`), `note TEXT`,
`ref_type TEXT` nullable (`repair|capital_transaction`), `ref_id INTEGER` nullable, `created_at TEXT NOT NULL`,
CHECKs: `(ref_type IS NULL) = (ref_id IS NULL)`; `repair_collection` must be positive;
`withdraw|transfer_to_capital` must be negative.

### 2.2 Tables that are never merged

Local to each device and never put in a packet:
`settings`, `activity_log`, `security_events`, `repair_photos`, `item_compatible_models` (WITHOUT ROWID, composite key;
its rows only change when an item or a model does, and both of those are merged),
the sync bookkeeping tables (`change_log`, `sync_state`, `id_map`, `sync_row`, `sync_conflict`, `sync_uid`),
and **`technicians`**: its row carries `pin_hash` (a credential) and no merged table references it, so it is deliberately
excluded from the exchange. A Windows implementation must not send staff rows either.

### 2.3 Sync bookkeeping tables (phone DDL, migrations 021/022/023/025)

```sql
CREATE TABLE sync_state (id INTEGER PRIMARY KEY CHECK (id = 1),
                         applying INTEGER NOT NULL DEFAULT 0 CHECK (applying IN (0,1))) STRICT;
INSERT INTO sync_state (id, applying) VALUES (1, 0);

CREATE TABLE change_log (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl     TEXT NOT NULL,
  row_id  INTEGER NOT NULL,
  op      TEXT NOT NULL CHECK (op IN ('insert','update','delete')),
  actor   TEXT,
  sent_at TEXT
) STRICT;
CREATE INDEX ix_change_log_pending ON change_log(seq) WHERE sent_at IS NULL;
CREATE INDEX ix_change_log_row ON change_log(tbl, row_id);

CREATE TABLE id_map (tbl TEXT NOT NULL, remote_id INTEGER NOT NULL, local_id INTEGER NOT NULL,
                     at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                     PRIMARY KEY (tbl, remote_id)) STRICT;
CREATE UNIQUE INDEX ux_id_map_local ON id_map(tbl, local_id);

CREATE TABLE sync_row (tbl TEXT NOT NULL, local_id INTEGER NOT NULL, snapshot TEXT NOT NULL,
                       synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                       PRIMARY KEY (tbl, local_id)) STRICT;

CREATE TABLE sync_conflict (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl         TEXT NOT NULL,
  remote_id   INTEGER NOT NULL,
  local_id    INTEGER NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('changed-here','missing-reference')),
  column_name TEXT,
  local_row   TEXT,
  remote_row  TEXT NOT NULL,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  resolution  TEXT CHECK (resolution IS NULL OR resolution IN ('local','remote','dropped')),
  UNIQUE (tbl, remote_id)
) STRICT;
CREATE INDEX ix_sync_conflict_open ON sync_conflict(tbl) WHERE resolved_at IS NULL;

CREATE TABLE sync_uid (tbl TEXT NOT NULL, local_id INTEGER NOT NULL, uid TEXT NOT NULL,
                       PRIMARY KEY (tbl, local_id)) STRICT;
CREATE UNIQUE INDEX sync_uid_by_uid ON sync_uid(tbl, uid);
```

---

## 3. Reference map

Every reference that must be translated on arrival. Two kinds.

### 3.1 Declared foreign keys (read from `PRAGMA foreign_key_list`)

| table | column | target |
| --- | --- | --- |
| repairs | customer_id | customers |
| repair_items | repair_id | repairs |
| repair_items | item_id | items |
| repair_payments | repair_id | repairs |
| repair_status_history | repair_id | repairs |
| items | category_id | categories |
| supplier_purchases | supplier_id | suppliers |
| supplier_purchases | item_id | items |
| supplier_payments | supplier_id | suppliers |
| supplier_payment_allocations | payment_id | supplier_payments |
| supplier_payment_allocations | purchase_id | supplier_purchases |
| stock_movements | item_id | items |

### 3.2 Polymorphic pairs (`ref_type` says which table `ref_id` points at)

| table | type column | allowed types → table |
| --- | --- | --- |
| stock_movements | ref_type | `repair` → repairs, `supplier_purchase` → supplier_purchases, `manual` → no reference |
| capital_transactions | ref_type | `repair` → repairs, `supplier_payment` → supplier_payments, `stock_movement` → stock_movements, `profit_transaction` → profit_transactions |
| profit_transactions | ref_type | `repair` → repairs, `capital_transaction` → capital_transactions |

Rules: when `ref_type` is NULL, `ref_id` must be NULL and is not a reference. When `ref_type` names a table, `ref_id`
must be translated exactly like a foreign key. A reference to a row that has not arrived yet blocks the whole row
(section 9, `missing-reference`).

---

## 4. Row identity: `sync_uid`

Ids are per device; a uid is the same everywhere.

* **Generation:** `lower(hex(randomblob(16)))` — 32 lowercase hex characters, unique per (table, row).
* **New rows:** an `AFTER INSERT` trigger on each of the 15 merged tables inserts the uid if it is missing:
  ```sql
  CREATE TRIGGER <table>_sync_uid AFTER INSERT ON <table> BEGIN
    INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid)
    VALUES ('<table>', NEW.id, lower(hex(randomblob(16))));
  END;
  ```
  No application write path was changed to produce uids.
* **Existing rows** were backfilled in migration 025:
  ```sql
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid)
  SELECT '<table>', id, lower(hex(randomblob(16))) FROM <table>;
  ```
* **Deletes** leave the uid row behind (harmless; the row is gone so lookups miss).
* **In packets:** each row object carries the uid in a reserved key `__uid` (section 10). `__uid` is not a column and is
  never written to a table.
* **On apply:** the receiving side looks a row up by `(tbl, uid)` first, then falls back to `id_map(tbl, remote_id)`, and
  after inserting a row it stores the uid it was given (or a fresh one if the packet had none).

A Windows implementation may generate uids differently **only** if they are 1–64 characters, stable for the life of the
row, and never reused. The phone stores whatever the packet carries.

---

## 5. Repair numbering (MB / PC)

Both devices number repairs from 1 independently, and both `repair_number` and `device_code` are UNIQUE in one database.
Three separate values are involved:

| value | example | meaning |
| --- | --- | --- |
| `device_code` | `DV-0001` | storage only. Always `DV-` + 4 digits (the shipped CHECK constraint). Never shown to a user. |
| `repair_number` | `1` | internal ordinal, used for search. Not shown as the device code. |
| `code_prefix` + `code_number` | `PC` + `1` | what is **printed and shown**: `PC-0001`. |

* **Display rule:** `display = (code_prefix ?? 'DV') + '-' + zeroPad(code_number ?? numberPartOf(device_code), 4)`.
  Prefixes: `MB` on Android, `PC` on Windows, `DV` for rows created before prefixes existed (never rewritten).
* **New local rows** set `code_prefix` to the device's prefix and `code_number` to the number allocated from the
  `device_code` sequence.
* **An incoming row keeps its sticker number.** If `device_code` or `repair_number` is already taken locally, the row
  gets a fresh storage value from this device's sequences (`device_code` sequence and `repair_number` sequence), and
  `code_number` keeps the number its own device printed. The receiving side loops the allocation until the value is
  free, because a sequence can lag behind imported rows.
* **Storage values are never compared and never offered as a difference.** `device_code` and `repair_number` are in the
  "local only" set (section 7), so a renumbered row is not a conflict on those columns.
* **A user choice of "take the other device's version"** copies `code_prefix` and `code_number` (so the sticker number
  follows the version he chose) but keeps this device's `device_code` and `repair_number`.

---

## 6. Journal

* Every local INSERT/UPDATE/DELETE on a merged table appends one `change_log` row with `tbl`, `row_id`, `op`, `actor`
  (the `updated_by` value where the table has one).
* Triggers fire **only while** `sync_state.applying = 0`. The merge sets it to 1 for the whole apply, so rows that arrive
  never bounce back as local changes.
* One user save can produce two entries for the same row (the row itself, then the app's `updated_by` stamp). This is
  harmless: the merge treats `(tbl, row_id)` as the unit.
* Ledger tables are insert-only, so they only ever log `insert`.
* `sent_at` stays NULL until the other device acknowledges the packet that carried the entry.
* Tables not journaled: everything in section 2.2.

---

## 7. The merge (apply one packet)

One transaction, journal paused, tables in this exact order (parents first):

```
categories, device_models, items, customers, suppliers, technicians,
repairs, repair_items, repair_payments, repair_status_history,
supplier_purchases, supplier_payments, supplier_payment_allocations,
stock_movements, capital_transactions, profit_transactions
```

The order is walked up to **three times**. A row that points at a row which only arrives later in the same bundle
(a capital row that references the profit row written with it) waits instead of being held, and the whole order is
walked again for it. Only a row still unresolved after the last pass is held as a `missing-reference` conflict.

For each row of each table, in this order:

1. **Reject** a row whose `id` is not an integer (`skipped`).
2. **Build the values**: every column of the packet row except `id` and `__uid`, except columns this database does not
   have, and except **derived** columns (`items.quantity`, `items.usage_count`). Translate every declared FK value and
   every polymorphic `ref_id` through `id_map`/uid resolution. **If a reference cannot be translated, hold the row as a
   `missing-reference` conflict and continue with the next row.**
3. **Identify**: look up `(tbl, __uid)` in `sync_uid`; if not found, look up `id_map(tbl, remote_id)`.
4. **Unknown row, table has a natural key** (`categories.name`, `device_models.name`): if a local row
   with that name exists, map the remote id to it. If the content is identical (ignoring `created_at`, `updated_at`,
   `updated_by`), count it `unchanged`; otherwise hold a `changed-here` conflict on the natural-key column. Never insert a
   second copy of a seeded reference row.
5. **Unknown row, table is a ledger table with an identity** (section 8): if a local row matches on the identity columns
   exactly, map the remote id onto it, record the baseline, count it `deduped`, and do **not** insert.
6. **Unknown row otherwise**: insert it. For `repairs`, apply the renumbering rule (section 5). Then record the uid, and
   record the baseline snapshot.
7. **Known row**: compare the stored baseline snapshot (`sync_row`) with the row as it is now.
   * baseline exists and differs → **hold a `changed-here` conflict**; write nothing.
   * no baseline at all → **hold a `changed-here` conflict** (never silently applied; the phone learns the baseline when
     it publishes the row, see below).
   * baseline equal → compute the columns that differ, ignoring `created_at`, `updated_at`, `device_code`,
     `repair_number`. If none differ, count `unchanged`. Otherwise UPDATE exactly those columns and re-record the
     baseline.
8. **After the whole packet**, re-record the baseline for every row this run touched (a trigger-derived value such as
   `items.quantity` changes again when the movement rows land).

**Baselines are also written when publishing, but never overwritten there.** When a device puts a row into a packet it
records the row's state as its baseline **only if it has none**. A row's first publication therefore makes later remote
changes ordinary applies, and the baseline that already exists stays as the last state both devices agreed on. If
publishing overwrote it, an edit made here would be recorded as "agreed" before the other device ever saw it, and the
other device's own edit would then replace it without ever asking him. (This was a real defect, fixed and covered by
fixture B in the answers document, `SYNC-PC-ANSWERS.md`.)

`sameContent` ignores `created_at`, `updated_at`, `updated_by`. Snapshots are
`JSON.stringify` of sorted `[column, value]` pairs of the full row.

---

## 8. Ledger dedupe

A ledger row is an **event**, not a value. If the same event was typed on both devices it must count once.

Identity columns per table (compared after id translation, with `IS` semantics so NULLs match):

| table | identity |
| --- | --- |
| repair_payments | repair_id, amount, paid_at |
| supplier_payments | supplier_id, amount, paid_at |
| supplier_payment_allocations | payment_id, purchase_id, amount |
| stock_movements | item_id, change_qty, reason, ref_type, ref_id, created_at |
| capital_transactions | amount, kind, ref_type, ref_id, created_at |
| profit_transactions | amount, kind, ref_type, ref_id, created_at |
| repair_status_history | repair_id, to_status, changed_at |

Only an **exact** match dedupes. Counterexample, and this is the behaviour we want:

```
Phone:     repair_payments(repair_id=7, amount=20000, paid_at='2026-12-13T10:00:00.000Z')
Computer:  repair_payments(repair_id=7, amount=20000, paid_at='2026-12-13T10:00:00.000Z')   -> same event, one row
Computer:  repair_payments(repair_id=7, amount=20000, paid_at='2026-12-13T18:40:00.000Z')   -> a second, real payment
Computer:  repair_payments(repair_id=7, amount=5000,  paid_at='2026-12-13T10:00:00.000Z')   -> a second, real payment
```

Ledger rows are immutable (UPDATE/DELETE are blocked by triggers on both sides). A wrong total is corrected by posting
**a new adjustment row**, never by editing an entry:

```sql
INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id)
VALUES (-5000, 'adjustment', 'تصحيح', 'repair', 7);
```

Such an adjustment is an ordinary local insert: it is journaled, so the other device receives it on the next exchange.
The adjustment is refused when `amount = 0`.

---

## 9. Conflicts

**Predicate:** a row is a conflict when the incoming version differs from the local row **and** this device has changed
that row since it last published or applied it (section 7 step 7), or when the incoming row cannot be applied at all
because a reference it points at has not arrived (`missing-reference`).

**Storage:** one `sync_conflict` row per `(tbl, remote_id)`. Re-applying refreshes the question; a **new** disagreement
after the owner already decided reopens it (his old answer was about the old values).

**What is shown:** only the columns that really differ, ignoring `created_at`, `updated_at`, `updated_by`, `device_code`,
`repair_number`, `snapshot`, `id`. Each field carries the local value and the remote value (already id-translated).

**Three choices, and what each does:**

| choice | effect on the live row | effect on sync state |
| --- | --- | --- |
| `local` | nothing is written; the local row stays exactly as it was | baseline re-recorded from the local row, so the other device's version will not be re-offered; `resolved_at` + `resolution='local'` recorded |
| `remote` | every column of the stored remote row is written to the local row, **except** `id`, `device_code`, `repair_number` (the storage number stays local; `code_prefix`/`code_number` are taken, so the sticker number follows his choice) | baseline re-recorded from the new local row; `resolved_at` + `resolution='remote'` |
| `dropped` | nothing is written (used for `missing-reference` rows that can never apply) | `resolved_at` + `resolution='dropped'`; the row stays absent |

A resolved question cannot be answered twice (`ALREADY_RESOLVED`). An answer never touches any other row.

---

## 10. Packet and acknowledgement

### 10.1 Packet format (version 1)

```json
{
  "v": 1,
  "device": "android",
  "instance": "3f9a1c7e5b2d48a6c0e1f2a3b4c5d6e7",
  "at": "2026-12-13T20:14:02.517Z",
  "throughSeq": 42,
  "rows": {
    "customers": [
      { "id": 3, "name": "محمد", "phone": "01000000001", "notes": null,
        "created_at": "2026-12-13T09:59:00.000Z", "updated_at": "2026-12-13T09:59:00.000Z",
        "deleted_at": null, "pinned_at": null, "updated_by": null,
        "__uid": "6f1c2a9d4b7e45c8a1f30d2e5b6c7a8d" }
    ],
    "repairs": [
      { "id": 1, "repair_number": 1, "device_code": "DV-0001", "customer_id": 3,
        "device_type": "موبايل", "device_model": "A15", "problem": "شاشة مكسورة",
        "parts_total": 0, "labor_cost": 20000, "discount": 0, "total": 20000,
        "status": "in_repair", "received_at": "2026-12-13T09:59:30.000Z", "delivered_at": null,
        "notes": null, "created_at": "2026-12-13T09:59:30.000Z", "updated_at": "2026-12-13T09:59:30.000Z",
        "deleted_at": null, "is_quick": 0, "warranty_days": 0, "code_prefix": "MB", "code_number": 1,
        "updated_by": null, "__uid": "b2e4f60a1c3d47e89a0b1c2d3e4f5a6b" }
    ],
    "repair_payments": [
      { "id": 1, "repair_id": 1, "amount": 20000, "paid_at": "2026-12-13T10:00:00.000Z",
        "note": null, "created_at": "2026-12-13T10:00:00.000Z", "updated_at": "2026-12-13T10:00:00.000Z",
        "deleted_at": null, "updated_by": null, "__uid": "0a9b8c7d6e5f40312a1b2c3d4e5f6071" }
    ]
  },
  "deletes": [
    { "tbl": "customers", "rowId": 9 }
  ]
}
```

Rules:

* `v` is the format version; it is `1`. A receiver must ignore an unknown version rather than guess.
* `device` is `"android"` or `"pc"` (the same names the backup files use).
* `instance` is the id of the journal the packet was built from (`sync_state.instance`, 32 hex characters). It exists so
  an ack written before the database was replaced can never be applied to a new journal.
* `rows` carries **every column as stored**, including `created_at`/`updated_at`/`deleted_at`/`updated_by`, plus `__uid`.
  Derived columns (`items.quantity`, `items.usage_count`) may be present and are ignored on apply.
* `rows` contains only the 15 merged tables (section 2.1) and only rows touched since the last exchange, **plus the rows
  they point at** (declared FKs and polymorphic pairs, followed transitively). Nothing else is sent.
* A batch covers at most **500 journal entries** per exchange (plus the referenced parents). `throughSeq` is the highest
  journal `seq` included, so a large backlog is sent over several exchanges.
* `deletes` lists rows that no longer exist (see section 11).
* Size cap on the phone's Drive writer: **4 MiB** per file.

### 10.2 Acknowledgement format

```json
{ "throughSeq": 42, "instance": "3f9a1c7e5b2d48a6c0e1f2a3b4c5d6e7", "at": "2026-12-13T20:15:03.120Z" }
```

Written by the **receiver**, immediately after it has applied the packet, into the file that belongs to the **sender**.
It means: "every journal entry of yours with `seq <= 42` is applied here". The sender marks those entries
`sent_at = now` on its next exchange, and only then. `instance` is echoed from the packet: an ack whose `instance`
differs from the receiver's own `sync_state.instance` is ignored, because it describes a journal that no longer exists.

**What an ack means, precisely:** the packet was received whole and recorded. A row inside it may have been applied, or
parked as a conflict, or reported as a delete. The first two are durable in the database; **a delete notice is durable
only in the sense that it is stored in `sync_notice` and shown to the owner** — it changes no row, and if the owner
answers «سيبها» the deletion is deliberately not carried out. A row that the merge could not apply at all (`no id`,
`mapped row is gone`) is **skipped**: it is returned in the run result's `skipped` list and shown in the app, but it is
not stored, so it cannot be replayed later. An ack never means "every row in that packet is now part of the live data".

### 10.3 Retry safety

* Applying the same packet twice inserts nothing: identity (`sync_uid`), `id_map`, the natural-key match and the ledger
  identity all resolve to the same local row, and unchanged content counts as `unchanged`.
* A packet may be lost or overwritten before it is read: because `sent_at` is only set after an ack, the entries stay
  pending and are re-sent in the next packet. Re-sending is always safe.
* A dropped connection mid-upload cannot produce a half-applied packet: the receiver parses a whole JSON document or
  rejects it, and the apply is a single transaction.
* Ordering: if two packets from the same device arrive out of order, the older one may contain rows already superseded.
  Both are applied through the same rules, so the later content wins only where the local row has not changed; a genuine
  disagreement becomes a conflict. Acks carry `throughSeq`, so a stale ack never marks newer entries as sent.

### 10.4 Where the files live

* Both files live in the **`appDataFolder`** space of the user's own Google Drive (hidden from the user's Drive UI).
* Names (Drive file name = the logical name with `/` replaced by `-`):
  * `sync-packet-android.json` — the phone's packet, written by the phone, read by the PC.
  * `sync-packet-pc.json` — the PC's packet, written by the PC, read by the phone.
  * `sync-ack-android.json` — "the phone's entries up to `throughSeq` are applied" (written by the PC).
  * `sync-ack-pc.json` — written by the phone.
* Each writer **replaces its own file in place** (Drive `files.update` with `uploadType=media`), so at most four small
  files exist. If the file is missing, it is created with `uploadType=multipart` (metadata + JSON body).
* Metadata on every sync file: `appProperties = { "app": "fixmanager", "platform": "android"|"pc", "kind": "sync" }`.
  `kind: "sync"` is what distinguishes these files from the encrypted backups, which use
  `appProperties.format = "msbak-v2"|"msbak-v3"` and the name pattern `(android|pc)-backup-<timestamp>.msbak`.
  **Sync files must never match the backup name pattern**, so a user can never restore one as a backup.

### 10.5 Google project / OAuth setup

* Scope: `https://www.googleapis.com/auth/drive.appdata` only. No other scope is requested.
* **Cross-device visibility already works in the shipped product.** A backup written by the PC appears on the phone and
  restores there, and a backup written by the phone appears on the PC and restores there. Both apps already read and
  write the same `appDataFolder` of the same Google account, so the current arrangement already produces a shared view of
  files in that folder, including the sync files described above (same folder, same account, same naming rules).
* **What the Windows side must do:** verify that its current client setup still produces that shared view for
  `appDataFolder` — write a file from one app, list it from the other — and **preserve its own current client setup**
  rather than adopting the phone's. Do not change the OAuth client, the Google Cloud project or the requested scope as
  part of this work.
* **Unverified, and not a rule:** whether Google requires the two apps to share one OAuth client for `appDataFolder`
  visibility. Our reading of Google's documentation suggests app data may be scoped per client, but the cross-device
  restores above show the current arrangement working, so the requirement is not established either way. Treat it as an
  open question to settle by the verification above.
* The phone keeps the access token in native code; the web layer never sees it. A Windows implementation should do the
  same (token in the native layer, JSON body handed to the sync engine).
* On the phone, the account link is an explicit user action and is only cleared by the user's own "disconnect". A Google
  consent prompt (`401` / `NEEDS_CONSENT`) must never be treated as "not linked".
* No client ID, client secret, refresh token or access token belongs in this document or in any repository file.

---

## 11. Deletes, and pruning

**The rule: a delete is reported and never applied on another device's word.** Both sides follow it.

### 11.1 A soft delete (`deleted_at`) never travels

`deleted_at` is in the **local only** set (section 7). A packet that carries a `deleted_at` value does not hide, remove or
alter anything here: the column is dropped before the row is applied, and the row stays exactly as it is.

Instead the receiving device records a **notice**:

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

It is created whenever an incoming row's `deleted_at` is set (whether the row already existed here or is new), and the
app shows it as «الكومبيوتر شال: <row>» with two answers:

| answer | effect |
| --- | --- |
| `deleted-here` («شيلها من عندي كمان») | sets `deleted_at` on the local row, as an ordinary local change (journaled, so the other device hears about it), then closes the notice |
| `kept` («سيبها») | nothing is written; the notice closes and the row stays visible |

### 11.2 A hard delete arrives in `deletes`

A row deleted for real no longer exists, so it cannot be sent as a row. It travels in the packet's `deletes` list:

```json
"deletes": [ { "tbl": "customers", "rowId": 9 } ]
```

The receiving side resolves the remote id to a local row (through `id_map`, or `NULL` when it never arrived), records the
same kind of notice, and reports the entry in the run result's `skipped` list with the reason
`deleted on the other device`. **Nothing is deleted.** If the owner answers `deleted-here`, the row is soft-deleted here
too; if he answers `kept`, it stays.

### 11.3 What the app shows

* «الكومبيوتر شال» — one card per notice, the row named the way he knows it («عميل: سيد»), and the two answers.
* A line above the questions when the last run reported skipped rows, so nothing the other device did arrives invisibly.
* `sync_notice` rows are not merged and are local to the device.

### 11.4 Pruning

`change_log` entries with `sent_at` set are prunable after a retention period (phone default: 30 days; undelivered entries
are never pruned). **Not wired yet on the phone** (section 0, gap 3).

## 12. What the Windows side must do that we have not built or proven

1. **Schema parity.** Migrations 001–025 (at least the shape in section 2) so a `.msbak` backup taken on either device
   can be restored on the other. This is not yet tested across platforms.
2. **Journal.** Triggers on the same 15 merged tables with the same `sync_state.applying` guard, or an equivalent that cannot
   log rows arriving from a packet.
3. **uid.** A `sync_uid`-equivalent identity, stable per row, backfilled for existing rows.
4. **Baselines.** The `sync_row` snapshot discipline, including recording a baseline when publishing. Without it every
   incoming change to a never-published row becomes a conflict.
5. **Renumbering.** Section 5, including the display rule and the "storage number is local" rule on the `remote` choice.
6. **Drive transport.** Section 10.4 and 10.5: same file names, same `appProperties`, replace-in-place, and the client
   setup that already gives both apps a shared view of `appDataFolder` (verify it, keep your own). The phone's own Drive
   methods are uncompiled Java — validate with a real exchange before relying on them.
7. **Conflict answers.** The three choices with exactly the effects in section 9. A Windows UI that silently picks a side
   would violate the product rule this whole design exists to protect.
8. **Deletes.** Never apply an incoming `deleted_at` and never remove a row on a delete notice: record a notice, show it,
   and act only on the owner's answer (section 11).
9. **Pruning.** Wire the retention the phone has not wired yet, and agree the same period on both sides.
10. **Packet encryption.** Not present. If the Windows side adds it, the phone must be changed in the same release or the
    exchange breaks.

---

## 13. Constants, for copy-paste parity

```
MERGE_ORDER = categories, device_models, items, customers, suppliers,
              repairs, repair_items, repair_payments, repair_status_history,
              supplier_purchases, supplier_payments, supplier_payment_allocations,
              stock_movements, capital_transactions, profit_transactions

NATURAL_KEY = categories:name, device_models:name
NOT MERGED AT ALL = technicians (carries pin_hash), settings, activity_log, security_events, repair_photos,
                    item_compatible_models, and the sync bookkeeping tables
DERIVED     = items:quantity, items:usage_count
NOT_CONTENT (ignored when comparing two versions) = created_at, updated_at, updated_by
LOCAL_ONLY  (never taken from the other device, never offered as a difference) = device_code, repair_number
LEDGER_IDENTITY = repair_payments:repair_id+amount+paid_at
                  supplier_payments:supplier_id+amount+paid_at
                  supplier_payment_allocations:payment_id+purchase_id+amount
                  stock_movements:item_id+change_qty+reason+ref_type+ref_id+created_at
                  capital_transactions:amount+kind+ref_type+ref_id+created_at
                  profit_transactions:amount+kind+ref_type+ref_id+created_at
                  repair_status_history:repair_id+to_status+changed_at

DEVICE NAMES = "android", "pc"
PACKET VERSION = 1
RESERVED ROW KEY = "__uid"
BATCH LIMIT = 500 journal entries per exchange
FILE SIZE CAP = 4 MiB
CONFLICT REASONS = "changed-here", "missing-reference"
CONFLICT CHOICES = "local", "remote", "dropped"
DEVICE CODE PREFIXES = "DV" (legacy), "MB" (Android), "PC" (Windows)
```

---

## 14. Known risks, stated plainly

1. **Dedupe can collapse two real payments.** Identity is exact: `repair_id + amount + paid_at`. Two genuinely separate
   payments of the same amount, on the same repair, with the same timestamp collapse into one, and the second is not
   recoverable from the packet. Fixture D3 shows it: the computer sends two rows, the phone ends with one. This is a
   product decision, not an oversight: adding `note` to the identity would separate them, and would also stop a genuine
   duplicate (the same event retyped with a different note) from being collapsed.
   The cash and profit rows of a payment that WAS recognised as the same event are folded onto the local ones even though
   their own `created_at` differs by seconds between the devices (fixture D4); that folding only happens when the local
   row exists, and it never touches two genuinely separate collections of the same amount.
2. **The same event retyped with a different timestamp counts twice.** Fixture D2: 200 EGP typed on both devices five
   seconds apart becomes two payments. Nothing fuzzy matches, by design.
3. **Packets are not encrypted.** Plain JSON in the user's own Drive app data folder.
4. **A restore does not change the journal instance.** Restoring a backup replaces the database; if the restored copy
   carries the same `sync_state.instance`, an ack from before the restore can still be applied to it. A fresh install or
   reinstall gets a new instance and old acks are ignored (fixture F).
5. **Batch limits.** 500 journal entries per exchange and a 4 MiB byte cap. A batch over the cap is cut by whole journal
   entries (never inside a row's dependencies); a single row larger than the cap fails loudly and nothing is uploaded.
6. **No delete application, no journal pruning** (sections 0 and 11).

## 15. Worked example: one exchange, end to end

Synthetic, two devices, both starting from the same seeded reference data.

1. Phone creates customer #3 (uid `6f1c…`) and repair #1 (`MB-0001`, uid `b2e4…`), then records a payment of 200 EGP
   for it (the app writes the payment row and the matching cash-book row).
   Journal: four entries (customer insert, repair insert, payment insert, cash-book insert), `seq` 1..4.
2. Phone builds a packet: `throughSeq = 4`, rows = customer #3, repair #1, payment #1, capital row #1, plus the repair's
   customer (already included). Phone records baselines for those four rows and writes `sync-packet-android.json`.
3. PC applies the packet: customers inserted, repairs inserted as PC-local id 2 with `code_number = 1` and a fresh
   `device_code`, `customer_id` translated to the PC's customer id, payment and capital rows inserted with translated
   `repair_id`/`ref_id`. PC writes `sync-ack-android.json` with `{"throughSeq": 4, ...}`.
4. Phone reads the ack and marks `seq` 1..4 as sent. Nothing is pending.
5. PC edits the repair's labour cost. PC journal gets one entry. PC builds a packet with the repair row (uid `b2e4…`) and
   writes `sync-packet-pc.json`.
6. Phone applies it: the uid resolves to its own repair #1, the baseline matches (it published that row), so the single
   differing column is written. Still one repair, not a copy.
7. Both devices now edit `notes`. The next exchange produces a conflict on the phone: one question, two values, and
   nothing is written until the owner answers.
