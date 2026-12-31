# Synchronization package

The server-side stock-event foundation accepts an event UUID and per-device
sequence through the `adjust_stock` RPC. Retries with the same event and payload
are idempotent; new device events must arrive in sequence from an active device
registered to the authenticated user and branch. Revoked devices are rejected.

Sync clients use `sync_stock_adjustment` for a structured accepted/conflict
result. Reusing an event ID with a different payload or submitting an already
consumed device sequence is recorded in the admin-readable conflict log and
audit ledger; a sequence gap remains a retryable error.

The web client registers a server device per user, tenant, and branch, then
stores its local device mapping in browser local storage. Stock adjustments are
sealed into an IndexedDB outbox with their per-device sequence state in one
read/write transaction. Web Locks serialize enqueue and sync operations across
tabs. Sync sends events in order, removes only accepted events, and preserves
RPC failures and recorded conflicts; an unresolved conflict blocks later
adjustments for that device. Offline stock writes require a previously
registered device, an encrypted branch inventory snapshot, and Web Locks
support. Other catalog writes remain online-only.

The Offline & Sync Centre exposes pending, syncing, retryable failed, and
conflicted entries, with attempt details and recent encrypted activity. Tenant
owners, admins, and managers can requeue an unapplied conflict as a new event
or discard it. The server records each decision idempotently and appends an
audit event; requeueing assigns a fresh event ID and rebases later pending
sequences. The latest 50 local history entries are retained.

Branch inventory and workspace snapshots are cached in IndexedDB as encrypted
records. Resetting the passphrase first deletes this local device's encrypted
business records and outbox, then removes the local wrapping key. The UI warns
that pending work will be lost and cannot be synced; if deleting the records
fails, reset is aborted. The purge is scoped to the local vault device and
leaves other browser-device records untouched. A revoked device is not
silently replaced. Online recovery creates an audited, idempotent replacement
registration, checks queued event IDs against the branch stock ledger, removes
events already committed by the old device, and resequences only confirmed
unapplied events. Recovery is blocked while conflicts remain and preserves the
encrypted queue if a receipt check fails.

Sync tests simulate an app restart with a queue older than 72 hours, verify that
it remains available while offline, and then sync the same event IDs after
reconnection. This deterministic aging test does not replace the milestone's
real 72-hour offline and app-kill acceptance drill.

This package provides an envelope-encryption primitive for the web cache: a random
AES-256-GCM data key is wrapped by a key derived from a separate offline
passphrase with PBKDF2-HMAC-SHA-256 (600,000 iterations). Each record uses a
fresh IV, and tenant, branch, device, record type, and record id are authenticated
as additional data. The descriptor stores the wrapped key, salt, wrapping IV,
KDF metadata, and scope identifiers, but no plaintext data key. The imported data
key is non-extractable and remains in the caller's memory.

When envelopes are stored in IndexedDB, this protects copied ciphertext at rest,
not an active unlocked browser, same-origin XSS, or a compromised browser
profile. Business records encrypted by this vault will have no recovery path if
the passphrase is forgotten. The current Supabase Auth client now uses an
encrypted storage adapter for its persistent session. The app requires the
offline passphrase before initializing Supabase Auth, so refresh tokens are
encrypted at rest and the in-memory vault reference is dropped on explicit
sign-out. Existing default Supabase Auth storage is migrated to the encrypted
key after the vault is unlocked. The sign-in screen distinguishes email-link
account verification from passphrase unlock; a passphrase is not an account
credential. Email-link requests use a non-persistent auth client; the callback
is handled only after the vault is set up or unlocked. The screen also offers a
show/hide control while entering the passphrase. Auth session metadata is
scoped to the Supabase origin and device; business records use real tenant,
branch, and device scope. If the passphrase is forgotten, the saved session
must be discarded and the user must sign in again.
The passphrase should be unique and high-entropy (for example, four or more
randomly chosen words); the 16-character minimum is only a basic input guard.
All business snapshots and queued events encrypted under it are unrecoverable
if it is forgotten or reset.
