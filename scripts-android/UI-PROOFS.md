# What `npm test` does not run

`npm test` runs `scripts-android/test.mjs`: 84 units, the node proofs and the seven
scripts that bundle a proof with esbuild and run it. Everything in this file is outside
that gate. Written down so "the suite passed" is not mistaken for "the app was checked".

## Phone UI proofs (need Chrome)

They drive the real Android bundle in puppeteer-core at a phone viewport, some through
`scripts-android/lib/harness.cjs` (which boots the app and a fake platform), some by
starting `vite dev` and a static server themselves. They need a Chrome binary and a few
seconds each, so they were never in the per-commit gate.

- Screens and shell: `drawer-ui-proof`, `full-screen-shell-proof`, `status-bar-tone-proof`,
  `startup-animation-proof`, `home-refresh-proof`, `onboarding-proof`,
  `mobile-personal-proof`, `mobile-r2-proof`, `mobile-r3-proof`
- Repair and money screens: `mobile-functional`, `mobile-functional2`,
  `mobile-repair-details`, `money-card-proof`, `capital-ui-proof`, `statement-ui-proof`,
  `report-actions-ui-proof`, `reports-pdf-proof`, `invoice-brands-proof`,
  `invoice-label-proof`, `model-entry-proof`, `shop-name-proof`, `toast-proof`,
  `wizard-ui-proof`, `input-contrast-proof`
- Inventory: `inventory-card-preview`, `inventory-load-more-proof`
- Backup and restore: `backup-clarity-proof`, `backup-pin-proof`, `backup-import-ui`,
  `safety-copy-ui`, `drive-ui-proof`, `pc-pull-ui-proof`
- Sync and license: `sync-ui`, `sync-delivered-ui`, `license-gate-proof`,
  `license-compact-proof`, `update-ui-proof`, `verify-counts-ui-proof`

Worth wiring first, because they cover a flow that can lose his data or leave him
locked out: `backup-pin-proof`, `backup-clarity-proof`, `safety-copy-ui`,
`license-gate-proof`, `sync-ui`, `onboarding-proof`. Each of those is a page-level
check of something the node proofs can only test as logic.

## Node-side scripts that are outside the gate for their own reasons

- `ledger-dedupe-proof.mjs`: node only, but its bundled flow looks for
  `backend/src/migrations` relative to the repo root's parent, so it dies with ENOENT
  when run from the root. Same family as the two path bugs fixed in this branch; it
  would run from `backend/`. Worth fixing and wiring: it guards duplicate ledger rows.
- `sync-compare-proof.mjs`: node only, but the bundle cannot resolve `axios` from the
  repo root (it lives in `frontend/node_modules`). Same problem as
  `drawer-bridge-proof.mjs` in the known-red list. Worth fixing and wiring.
- `bundle-load-check.cjs`: needs `frontend/dist-android` to exist, i.e. a build. Leave
  it to the release step.
- `ledger-regression.cjs`: talks to a dev server on `127.0.0.1:4000`. Manual.
- `serve-static.mjs`, `shift-trace.mjs`, `sync-migrations.mjs`: helpers used by the
  proofs above, not proofs themselves.

## Why this matters

The gate now runs everything the node side has, and it reports rather than stopping at
the first failure. It still cannot see a broken screen. When a change touches a screen
that has a proof here, run that proof by hand and say so in the commit.
