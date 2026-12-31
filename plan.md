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
- **M2 first slice:** Added a production service worker that caches only the
  static app shell and same-origin assets, plus explicit online/offline status.
  When connectivity drops, already-rendered branch data remains in memory for
  the current tab and write controls are disabled. Tenant, branch, catalog, and
  stock data are not written to browser storage; an offline reload cannot
  restore an authenticated workspace yet.
- **M2 shell validation:** The production build passes. A browser check confirmed
  the cached shell and its static assets load after network requests are blocked;
  the cache contains no tenant or branch data.
- **M2 server foundation:** Added an active-device-aware stock adjustment RPC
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
- **Next:** Add event handlers for sales and other domain events as their
  server-side models are implemented. Keep IndexedDB snapshots and the durable
  client outbox deferred until the local-data protection model is chosen; M3
  remains offline-first.
