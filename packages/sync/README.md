# Synchronization package

The server-side stock-event foundation accepts an event UUID and per-device
sequence through the `adjust_stock` RPC. Retries with the same event and payload
are idempotent; new device events must arrive in sequence from an active device
registered to the authenticated user and branch. Revoked devices are rejected.

Sync clients use `sync_stock_adjustment` for a structured accepted/conflict
result. Reusing an event ID with a different payload or submitting an already
consumed device sequence is recorded in the admin-readable conflict log and
audit ledger; a sequence gap remains a retryable error.

Browser snapshots and the durable client outbox remain deferred. This package
will hold shared event and retry logic once the local-data protection model is
approved.
