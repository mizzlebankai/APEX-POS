# APEX POS Delivery Plan

## Objective

Deliver APEX POS as a multi-tenant, branch-aware point-of-sale and business
operations platform. Build a shared core with configurable industry profiles,
offline-first transactions, auditable financial and stock ledgers, and desktop
and web clients. Release 1 certifies core POS, Retail/Supermarket, and Simple
Stock Mode; specialist profiles remain staged behind the launch matrix.

## Delivery principles

- Commit sales and stock movements atomically; preserve completed financial
  records through reversals and adjustments rather than mutation or deletion.
- Treat local data and the durable outbox as authoritative while offline.
  Expose sync, verification, conflict, and failure states in the UI.
- Enforce tenant and branch scope in the database and API, not only in the UI.
- Keep shared core behavior profile-independent; use feature flags and extension
  data for industry workflows.
- Include offline behavior, audit events where applicable, defined UI states,
  tests, and documentation in each feature's definition of done.

## Work plan

### M0 — Foundation and decisions

- Confirm Release 1 scope and profile launch matrix.
- Resolve the immediate decisions below and record architecture decision
  records (ADRs).
- Freeze light/dark design tokens, logo lockups, app icon, and receipt mark.
- Define offline parity, sync conflict handling, device revocation, payment
  adapter, and tenant-isolation approaches.
- Select target printer/scanner hardware and document integration assumptions.

**Gate:** Stakeholders approve scope, design tokens, ADRs, and hardware shortlist.

### M1 — Core data, authentication, and isolation

- Establish repository structure for desktop, web, API, shared UI, sync, and
  stock-ledger packages.
- Implement tenant, branch, user, role/permission, device, product, variant,
  and barcode models.
- Add database-level tenant isolation and branch-scoped authorization.
- Add device registration/revocation and append-only audit events.
- Define the stock movement schema and initial migration strategy.

**Gate:** Security review passes; tenant isolation and branch-scope tests pass.

### M2 — Offline engine and synchronization

- Implement local persistence (SQLite for desktop; IndexedDB for web scope
  approved in M0) and atomic mutation-plus-outbox writes.
- Implement globally unique event IDs, idempotent API ingestion, ordering,
  retries, conflict registry, and revoked-device rejection.
- Build Sync Centre states and actions: pending, syncing, synced, conflict,
  failed, retry, and diagnostics.
- Preserve pending data across restart, app termination, and connectivity loss.

**Gate:** Demonstrate 72 hours offline, duplicate retry safety, app-kill recovery,
and blocked sync from a revoked device.

### M3 — Checkout, payments, and receipts

- Build the dedicated POS checkout: barcode input, product lookup, cart,
  discounts/overrides with permissions, held sales, and customer/order notes.
- Implement cash, split payment, and the first Mobile Money provider sandbox
  adapter; validate payment allocations against the sale total.
- Add cash sessions and payment verification states, including offline claims.
- Add receipt preview, printing, retry, and reprint without coupling print
  success to sale completion.
- Support configurable barcode quantity behavior and safe unknown-barcode
  lookup or authorized product creation.

**Gate:** Cash and split sales commit offline in under 300 ms; common scan-to-
receipt checkout completes in 10 seconds or less; print failure never reverses
a committed sale.

### M4 — Stock, purchasing, and expenses

- Implement immutable stock movements and branch/product balance projections.
- Add stocktakes, authorized adjustments, low-stock alerts, and configurable
  insufficient-stock handling.
- Add two-phase branch transfers with discrepancy resolution.
- Add suppliers, purchase orders, partial receiving, cost capture, and COGS
  updates.
- Add expenses, cash management, and reconciliation support.

**Gate:** Ledger balances equal the sum of movements; transfer discrepancy
workflow and COGS feed are verified; offline stock conflicts are surfaced for
authorized resolution.

### M5 — Dashboard, reports, and launch profiles

- Build dashboard KPIs, attention items, charts, and recent activity with
  branch/date filters and explicit offline freshness/scope labels.
- Add permission-aware reports and exports with metric definitions.
- Certify Retail/Supermarket workflows and Simple Stock Mode using the shared
  stock engine.
- Verify upgrading from Simple Stock Mode to full POS requires no data migration.
- Beta the first specialist profile only after the core release scope is stable.

**Gate:** KPI definitions are approved, profile acceptance tests pass, and
stock-only upgrade behavior is verified.

### M6 — Hardening, pilot, and launch

- Tune performance and complete WCAG 2.2 AA accessibility review.
- Run backup/restore and offline/sync chaos exercises; test documented conflict
  scenarios and device revocation.
- Publish supported printer/scanner compatibility and operational runbooks.
- Pilot at a branch, resolve launch blockers, and complete go/no-go review.

**Gate:** Pilot sign-off, restore drill, incident drill, and launch checklist
complete.

## Immediate decisions to resolve in M0

1. Web/PWA offline depth at launch versus desktop parity.
2. Mobile checkout scope at launch; confirm tablet checkout expectations.
3. Mobile Money provider certification order.
4. Default printer models and barcode scanner suffix configuration.
5. Electron local database encryption and key management.
6. Specialist profile certification order after Retail.
7. Offline device revocation grace period and local session expiry behavior.
8. Launch-market currency, tax, and rounding rules.

## Cross-cutting acceptance criteria

- **Durability:** A sale commits locally in under 300 ms, survives app
  termination, and remains in the pending queue until synchronized.
- **Idempotency:** Repeated sync retries create no duplicate sales, payments,
  or stock movements.
- **Financial integrity:** Split allocations reconcile to the sale; refunds do
  not mutate the original sale; incomplete cost data is labeled as an estimate.
- **Stock integrity:** Balances derive from ledger movements; oversell and
  transfer discrepancies are explicit, never silently overwritten.
- **Security:** Tenant and branch isolation pass at database and API layers;
  revoked devices cannot sync.
- **Accessibility:** Keyboard navigation, visible focus, screen-reader labels,
  sufficient contrast, and appropriate touch targets are verified.
- **Operational clarity:** The UI distinguishes local, pending, syncing,
  synced, pending verification, conflict, and failed states.

## Initial execution sequence

1. Approve M0 decisions and close design/architecture actions for tokens,
   branding, offline scope, conflict handling, and device policy.
2. Establish the monorepo packages and begin M1 schema/auth work while design
   assets and component states are finalized.
3. Keep specialist modules and mobile checkout parity out of Release 1 until
   the corresponding M0 scope decisions and core acceptance gates are met.

## Delivery tracking

Track each implementation item against its milestone, owner, acceptance gate,
and status. Log approved scope or design changes here and update the affected
specification before implementation.

## Status at first implementation checkpoint

- **Done:** Created the React/TypeScript/Vite application foundation, responsive
  Material 3 Expressive-inspired APEX visual system, provided-logo placement,
  and dashboard UI preview.
- **Not implemented yet:** Authentication, persistent business data, checkout,
  inventory ledger, APIs, offline storage/sync, or payment integrations. The
  dashboard uses illustrative sample values and clearly indicates that no live
  data is connected.
- **Provisional M0 defaults:** Use Supabase Auth/PostgreSQL with RLS as the
  database boundary; use Express for business and sync APIs. Currency and
  timezone are tenant-configured, not hardcoded. Target desktop full offline
  capability; initially limit web offline work to the app shell and assigned-
  branch cache until checkout parity is tested.
  Prioritize Retail and Simple Stock Mode; keep payment and hardware vendors
  behind adapters. On server contact, revoked devices must be denied and
  pending local data preserved; do not impose an arbitrary grace duration.
- **Still requiring product input:** Launch market, first Mobile Money provider,
  supported printer/scanner models, exact local DB encryption/key-management
  approach, and device offline-session expiry.
- **M1 implementation:** Added the tenant/branch, device, catalog, audit, and
  stock-movement migration with role checks and RLS; added passwordless email
  sign-in, Supabase CLI configuration, and GitHub Actions integration tests.
  The approved migration was applied to the APEX POS Production project through
  the Supabase SQL Editor. Verification found all 10 core tables, 6 helper
  functions, 20 RLS policies, and RLS enabled on all 10 tables. Installed
  Supabase CLI 3.8.0 as a project dev dependency to match the GitHub workflow,
  linked it to APEX POS Production, and reconciled migration
  `20261231000000`; `supabase migration list --remote` confirms the local and
  remote versions match.
- **M1 workspace layout:** The repository is now an npm workspace with
  `apps/web`, `apps/desktop`, and `apps/api`, plus `packages/ui`,
  `packages/sync`, and `packages/stock-ledger`. The web app and public assets
  live under `apps/web`; shared design tokens are exported from `packages/ui`.
  Desktop, API, sync, and stock-ledger runtime implementations remain future
  work in their respective milestones.
- **Tenant onboarding:** Authenticated users now see their RLS-scoped business
  memberships or can create their first business through
  `create_tenant_with_owner`. Owners/admins create branches through a
  server-side RPC that verifies active membership and records an audit event;
  branch visibility remains RLS-scoped. Currency is explicit; users can select
  an accessible business and branch.
- **Live overview:** Displays RLS-scoped active-product counts,
  branch-scoped stock-movement counts, and recent stock activity. Sales metrics
  are intentionally absent until checkout records exist.
- **Catalog and inventory:** Added tenant-scoped product creation and price
  management, branch inventory from the immutable stock ledger, and audited
  stock adjustments with role checks, idempotency, and a zero-stock floor.
- **Production schema:** Applied migrations `20261231000001` and
  `20261231000002` to APEX POS Production; local and remote migration histories
  match.
- **Local Auth:** Added `http://127.0.0.1:5173` to the Supabase Auth redirect
  allowlist for local magic-link sign-in; the project Site URL was not changed.
  The web dev server now binds only to that canonical origin and fails if the
  port is occupied, preventing Vite's fallback port from separating browser
  auth sessions.
- **Validation:** The frontend build passes, and GitHub Actions runs #5 through
  #15 passed on ephemeral Supabase stacks, including the catalog
  migration, tenant/branch isolation, price permissions, stock adjustment
  idempotency, zero-stock floor, device revocation, and append-only audit
  checks. Docker/Postgres are not required on the developer machine for these
  checks.
- **Current M1 dashboard:** Authenticated users with an active branch now land
  on the live branch-scoped workspace dashboard, with business/branch
  switching, catalog and inventory navigation, and owner/admin branch creation.
  The disconnected sample dashboard remains limited to builds without Supabase
  configuration. Sales metrics are omitted until checkout data exists.
- **M1 gate:** Workspace implementation, web build, and tenant/branch RLS
  integration tests are complete; GitHub Actions run #19 passed the build,
  local migration application, and isolation tests. The M1 source security
  review found no vulnerabilities in the reviewed authentication, RLS, branch
  RPC, catalog, pricing, and stock-mutation surfaces. The linked production
  project has migrations `20261231000000` through `20261231000002` applied.
  Auth allows the canonical local origin `http://127.0.0.1:5173`; its Site URL
  is still `http://localhost:3000`. Set the deployed app origin before
  production web release.
- **M2 web scope decision:** Start with the web client. The user approved the
  app-shell/assigned-branch direction, then chose to keep business data out of
  browser storage for now. The intended offline-session rule for a future
  cached workspace is until explicit sign-out, with no timed expiry. Offline
  business writes remain disabled.
- **M2 first slice (historical):** Added a production service worker that caches only the
  static app shell and same-origin assets, plus explicit online/offline status.
  When connectivity drops, already-rendered branch data remains in memory for
  the current tab and write controls are disabled. Tenant, branch, catalog, and
  stock data are not written to browser storage; an offline reload cannot
  restore an authenticated workspace yet.
- **M2 shell validation:** The production build passes. A browser check confirmed
  the cached shell and its static assets load after network requests are blocked;
  the cache contains no tenant or branch data.
- **M2 server foundation (before client wiring):** Added an active-device-aware stock adjustment RPC
  with monotonically increasing per-device sequence numbers, idempotent event
  retries, and rejection of revoked, out-of-order, or foreign-user device
  submissions. No business data is persisted in the browser, and the web UI
  does not call the sync endpoint yet.
- **M2 conflict registry:** `sync_stock_adjustment` returns structured
  accepted/conflict results and records reused event IDs or device sequences in
  an admin-readable, audited registry. Sequence gaps remain retryable errors;
  conflict resolution actions are not implemented yet.
- **M2 server validation:** GitHub Actions run #23 passed the workspace build,
  local migration application, and integration tests for ordering, idempotent
  retries, device ownership/revocation, conflict logging, and tenant visibility.
- **M2 local-data protection model:** Use a random AES-256-GCM data key,
  wrapped by a key derived from a separate, high-entropy offline passphrase
  using PBKDF2-HMAC-SHA-256 (600,000 iterations). Authenticate tenant, branch,
  device, record type, and record ID as additional data. The data key remains
  non-extractable and in memory only while unlocked. A forgotten passphrase
  cannot recover local data; this protects stored ciphertext, not an active
  session, same-origin XSS, or a compromised browser profile.
- **M2 vault and auth integration:** Added AES-GCM envelope encryption and an
  encrypted Supabase Auth storage adapter. The app requires passphrase setup or
  unlock before creating the Supabase client, migrates the prior default
  Supabase session key after successful unlock, and releases the in-memory key
  on explicit sign-out. The passphrase is device-scoped for Auth; business
  record encryption remains scoped to tenant, branch, device, and record
  identity.
- **M2 sign-in navigation:** Added distinct email magic-link and device
  passphrase options. The email link verifies the Supabase account; the
  passphrase only unlocks the encrypted session on this device. Email-link
  requests do not persist a session, and callback handling waits until the
  vault is set up or unlocked. Passphrase fields have an explicit show/hide
  control.
- **M2 encrypted snapshots:** Workspace, branch-inventory, and branch-overview
  snapshots are stored in IndexedDB with tenant, branch, device, record-type,
  and record-ID authenticated encryption. Offline snapshot views are read-only
  except for stock adjustments queued through the dedicated outbox.
- **M2 stock outbox:** A web device is registered per user, tenant, and branch.
  Stock events and their sequence metadata are encrypted and written together
  in an IndexedDB transaction. Web Locks serialize sequence assignment and sync
  across tabs. Accepted events are removed; RPC errors remain retryable and
  conflicts remain encrypted, visible, and block later events on that device.
  Other catalog changes remain online-only. Revoked devices are surfaced
  without silently replacing their mapping or deleting pending work.
- **M2 Sync Centre:** Added branch-level pending, syncing, failed/retryable,
  conflict, and recent-history views with diagnostics and retry. Tenant owners,
  admins, and managers can requeue an unapplied conflict under a new event ID
  or discard it after confirmation. A server RPC records the decision
  idempotently in the conflict row and audit ledger; later pending events are
  re-sequenced atomically with the local resolution.
- **M2 passphrase reset warning:** Reset deletes the key needed to decrypt
  cached snapshots and pending events. After explicit confirmation, the app
  first purges encrypted records for this local device and then resets the key;
  if the purge fails, reset is aborted. The confirmation states that pending
  work will be lost and cannot be synced.
- **M2 validation:** The user reports signing in and completing browser
  validation of the current workflow, including the encrypted snapshot/outbox
  implementation. Automated sync tests cover encrypted persistence, conflict
  handling, retry safety, and a simulated restart with a 72-hour-aged queue.
  The web build passes with the existing >500 kB chunk warning.
- **M2 production schema deployment:** Migrations `20261231000003` through
  `20261231000006` were applied to the connected Supabase production project
  through the CLI. The remote migration ledger and read-only checks for the
  device sequence column, sync/resolution RPCs, recovery table, and recovery RPC
  confirm the deployment.
- **M2 revoked-device recovery:** Added an audited, idempotent replacement
  registration. The client reconciles pending event IDs against the branch
  stock ledger before moving only unapplied events to the replacement device;
  unresolved conflicts block recovery. Migration `20261231000006` is applied
  and the remote migration ledger, recovery table, and RPC are verified.
- **M2 remaining acceptance gate:** A deterministic test simulates an app
  restart with a 72-hour-aged encrypted queue and proves that it remains
  syncable. The user is conducting the real 72-hour offline/app-kill drill on
  the target browser/device; M2 remains pending the drill result. GitHub Actions
  run 26 passed the workspace build, sync tests, ephemeral migration reset, and
  Supabase RLS integration tests; local Docker/Podman is not required.
- **M3 first slice:** Added a branch-scoped online checkout UI and an atomic
  `complete_sale` RPC for cash. The server prices active catalog items,
  validates cash allocations, locks stock by product, writes immutable
  sale/payment snapshots and negative stock movements, audits completion, and
  supports same-payload idempotent retries. Offline sale sync, split payments,
  discounts, and receipt handling remain unimplemented. GitHub Actions run 26
  passed the migration and RLS coverage. Migration `20261231000007` is applied
  to APEX POS Production; the remote migration ledger matches through version
  7, and a read-only check confirmed the sales tables, `complete_sale` RPC, and
  sales RLS are present.
- **M3 MTN Ghana implementation:** The user selected MTN Ghana as the first
  Mobile Money provider. Added a sandbox-first MTN Collections transport
  client and authenticated Supabase Edge Function. Migration
  `20261231000008_mtn_momo_payments.sql` adds durable pending attempts, ordered
  stock reservations, retry-safe references, GHS/amount validation, and
  service-role-only settlement. Provider status is checked server-side before
  a verified Mobile Money payment and sale are written atomically; a confirmed
  failure releases reserved stock. The checkout now supports cash and MTN
  prompts and can recover pending references after a reload. The payer number
  is not persisted. GitHub Actions run 30 passed the web build, payment and
  sync tests, Deno Edge Function type-check, migration reset, and Supabase RLS
  tests. After the user said to proceed, migration `20261231000008` was applied
  to APEX POS Production. The remote ledger matches through version 8; a
  read-only query confirmed the payment table has RLS, all five RPCs exist, and
  authenticated users have no direct table-select privilege. The `mtn-momo`
  Edge Function is deployed to Production with JWT verification enabled using
  the Supabase CLI API bundler (no Docker). MTN credentials are not configured;
  authenticated requests return `503` before stock reservation. No live
  provider request has been made. The web production build passes. Vercel
  project `apex-pos` was created in `apex-labs5`; its Supabase URL and
  publishable key are configured for Production, Preview, and Development. The
  current checkout was deployed and verified READY at
  `https://apex-pos-chi.vercel.app` (HTTP 200); Vercel Authentication
  protection is disabled for the app. Supabase Auth's Site URL is set to the
  Vercel domain, but the exact redirect allowlist still contains only the
  localhost entry; the dashboard Add URL control did not respond during a
  reported Supabase technical issue. Local changes configure GitHub Actions to
  deploy after CI passes on `main`, but are not pushed. GitHub CLI 2.108.0 is
  installed and authenticated, but repository variables and `VERCEL_TOKEN` are
  not configured. Vercel CLI OAuth cannot mint a project-scoped token without
  a classic account token. The user approved using a temporary classic token
  only to mint the project-scoped deploy token and then revoke the classic
  token; no token was created because Vercel requires dashboard setup.
- **Next:** Add the Vercel URL to Supabase Auth's allowed redirects. To enable
  automated deploys, create the temporary classic Vercel token in Account
  Settings, use it to mint a project-scoped token, revoke the classic token,
  push the local workflow, and configure `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`
  as GitHub repository variables plus `VERCEL_TOKEN` as a repository secret.
  Obtain MTN sandbox credentials, add them as Supabase Edge Function secrets,
  then validate a complete payment with an MTN sandbox merchant account. Do
  not enable production provider credentials before onboarding and sandbox
  validation. The user is conducting the real 72-hour drill; M2 remains pending
  that result. Receipts, split allocations, and durable offline sales remain
  separate M3 work.
- **M4 first slice:** Added supplier, purchase order, purchase receipt,
  branch transfer, expense, and low-stock operations with tenant/branch RLS
  and immutable stock ledger movements. Migration `20261231000009` applied to
  APEX POS Production; remote migration history matches through version 9.
  The web workspace now exposes a Purchasing & operations section for
  suppliers, purchasing, low-stock visibility, branch dispatches, and expenses.
  The web build passes and the 28 encrypted sync/sale tests pass. Full purchase
  partial-receipt entry, transfer discrepancy resolution UI, cash-session
  reconciliation, and automated M4 RLS tests remain for the next M4 slice.
- **M4 completion slice:** Added partial purchase receipt entry, transfer
  receipt/discrepancy resolution UI, restore-missing and accept-shortage
  resolution actions, cash-session open/close/reconciliation, and sale
  attachment to open cash sessions. Migrated through
  `20261231000011_m4_rpc_lint_fixes.sql`; remote migration history matches
  through version 11. Production UI is live at
  `https://apex-pos-chi.vercel.app`. Web build, 28 sync tests, and 14 payment
  tests pass. Automated M4 RLS cases are added to the RLS test suite; live
  database lint remains blocked by an expired CLI database-login password,
  while the unrelated Supabase extension pg_net lint issue is outside this
  repository migration.
- **M5 first slice:** Added live branch/date-filtered dashboard metrics,
  permission-aware sales, stock, and expense reports, CSV exports, metric
  definitions, and launch-profile configuration for Retail, Simple Stock,
  Supermarket, Pharmacy, Restaurant, and Hospitality. Migration
  `20261231000012_m5_dashboard_reports.sql` was applied to APEX POS
  Production; remote migration history matches through version 12. The web
  workspace exposes Reports & analytics. Web build plus 28 sync and 14 payment
  tests pass. Profile acceptance tests, specialist certification, and
  Simple Stock-to-full-POS upgrade verification remain M5 gate work.
- **M5 gate completion:** Added profile certification records and acceptance
  RPCs for Retail, Supermarket, and Simple Stock, with specialist profiles
  explicitly blocked until beta. Added the no-data-migration Simple Stock to
  Retail upgrade RPC and UI workflow. Migration
  `20261231000013_m5_profile_gate.sql` applied; remote migrations match
  through version 13. Web build plus 28 sync and 14 payment tests pass.
- **M6 first slice:** Added audited launch-readiness records, hardware
  compatibility tracking, pilot sign-offs, and a guarded go/no-go gate that
  requires every hardening gate to pass. Migration
  `20261231000014_m6_launch_readiness.sql` applied; remote migrations match
  through version 14. Launch readiness is available in the workspace.
- **M6 evidence gate:** Added launch-gate evidence records and runbooks for
  backup/restore, offline/sync chaos, accessibility, incident drills, pilot,
  hardware compatibility, and Go/No-Go review. Passed readiness statuses now
  require evidence, and the Go RPC requires passed evidence for all five gates.
  Migration `20261231000015_m6_drill_evidence.sql` applied; remote migrations
  match through version 15. Production remains pending real restore, chaos,
  accessibility, incident, hardware, and pilot evidence.
- **M6 launch hardening:** Added migration `20261231000016_m6_launch_gate_hardening.sql`
  so Go requires a pilot sign-off and passed printer, scanner, and tablet
  compatibility records in addition to all five passed evidence gates. The
  Launch readiness form now disables Go until the UI has the same evidence,
  sign-off, hardware, and gate-state prerequisites.
- **M6 automated evidence baseline:** Production preview shell and
  Bootstrap Icons assets return HTTP 200. The web build passes, with 28 sync
  tests and 14 payment tests passing. These are baseline checks, not substitute
  evidence for restore, 72-hour chaos, accessibility, incident, hardware, or
  branch-pilot gates.
- **Desktop M6 pilot shell:** Added an Electron/NSIS Windows desktop package
  for offline and device-link testing. The installer packages the built web app,
  uses a persistent device-scoped local vault, and registers
  `apex-pos://auth/callback` for magic-link return. The x64 installer is
  `apps/desktop/dist/APEX-POS-Setup-0.1.0-x64.exe`; SHA-256 is
  `7283CFA179E38D8DF0920ABCCE4E3D550FADF30E3D7D9E30019B9E6D41E26242`.
- **Desktop blank-page fix:** Changed Vite asset paths to relative URLs and
  added an `apex-app://` local protocol handler for Electron. The rebuilt
  installer loads `apex-app://app/index.html` and keeps packaged assets inside
  `resources/apex-web`. Rebuilt SHA-256:
  `AD1EFD06D95FA6D140E925A4CFB39F719FCB107E5EF391D7208F9721DFD649BB`.
- **Desktop auth routing:** Sign-in now selects the redirect from the client
  origin (`apex-app:` for Electron, web origin for browsers), including when
  the preload bridge is unavailable. Added `apex-pos://auth/callback` to the
  production Supabase Auth allowlist without changing the production site URL
  or other Auth settings. Rebuilt desktop installer SHA-256:
  `78F761073C21D32CD854C890DCDA55998EBABD4B28EFBF52CD478DDAE3A521B0`.
- **Sales History closeout:** Added a branch Sales History workspace section
  with selected-date transaction totals, total sales, transaction count, cash,
  Mobile Money, individual item lines, and payment allocations. This closes
  the missing close-of-day transaction view while M6 real-world pilot evidence
  remains the active launch gate.
- **Release handoff:** The web build, 28 sync tests, 14 payment tests, and
  production endpoint are verified. All migrations match local and remote
  ledgers through `20261231000016`. Vercel is now connected to the GitHub
  repository and the `VERCEL_ORG_ID` / `VERCEL_PROJECT_ID` variables are set.
  `VERCEL_TOKEN` and live MTN Ghana sandbox/production credentials remain
  account-owner actions. Manual restore, 72-hour offline, accessibility,
  incident, hardware, and pilot evidence must be recorded in Launch readiness
  before Go is selectable.
