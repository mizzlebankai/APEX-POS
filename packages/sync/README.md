# Synchronization package

The server-side stock-event foundation accepts an event UUID and per-device
sequence through the `adjust_stock` RPC. Retries with the same event and payload
are idempotent; new device events must arrive in sequence from an active device
registered to the authenticated user and branch. Revoked devices are rejected.

Browser snapshots and the durable client outbox remain deferred. This package
will hold shared event and retry logic once the local-data protection model is
approved.
