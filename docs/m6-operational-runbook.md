# APEX POS M6 Operational Runbook

## Backup and restore

1. Record a timestamp and create a Supabase point-in-time or dashboard backup.
2. Restore the backup into an isolated Supabase project or branch.
3. Confirm migration 14 and all prior migrations are present.
4. Verify tenant membership, one branch, one product, one stock movement, and one completed sale.
5. Record the executor, UTC execution time, evidence location, and result in Launch readiness.

## Offline and sync chaos

1. Complete the real 72-hour app-kill, restart, reconnect, and pending-queue drill.
2. Test duplicate retries, sequence gaps, revoked-device rejection, and conflict review.
3. Confirm no duplicate sale, payment, stock movement, or audit event is created.
4. Record the executor, UTC execution time, browser/device details, evidence location, and result.

## Incident drill

1. Simulate an offline queue with a failed sync.
2. Confirm pending work remains visible and retryable.
3. Simulate a revoked device and confirm it cannot submit new events.
4. Verify the Sync Centre preserves or requeues work without silent deletion.
5. Record the incident timeline and result.

## Accessibility

- Verify keyboard operation for navigation, checkout, forms, tables, and dialogs.
- Verify visible focus, text labels, touch targets, color contrast, and screen-reader status text.
- Run against WCAG 2.2 Level AA acceptance criteria at desktop and mobile widths.

## Pilot and go/no-go

1. Record hardware compatibility before the pilot.
2. Complete a live branch pilot covering catalog, checkout, stock, purchasing, transfers, expenses, reports, and sync.
3. Record the pilot sign-off with signer name and role.
4. Record passed evidence for every M6 gate.
5. Set Go only after all five gate statuses are passed.
6. Before Go, confirm passed evidence for all five gates, a Go pilot
   sign-off, and passed printer, scanner, and tablet compatibility records.

# Supported compatibility matrix

No printer or scanner model is considered supported until it is physically tested and recorded.

| Category | Launch status | Required evidence |
| --- | --- | --- |
| Printer | Pending | Print and reprint receipt, retry after print failure |
| Scanner | Pending | Scan product barcode with configured suffix behavior |
| Tablet | Pending | Checkout, navigation, touch target, and offline/reconnect test |
