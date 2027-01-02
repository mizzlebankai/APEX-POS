import { useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../../../packages/sync/src/encryptedOfflineStore.mjs";
import {
  StockAdjustmentOutbox,
  type StockAdjustmentOutboxEntry,
  type StockAdjustmentSyncHistoryEntry,
} from "../../../../packages/sync/src/stockAdjustmentOutbox.mjs";
import {
  clearDeviceRecoveryAttempt,
  createReplacementDevice,
  ensureRegisteredDevice,
  getCachedDeviceRegistration,
  saveCachedDeviceRegistration,
} from "../lib/registeredDevice";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { KpiCard } from "../components/M3Primitives";

type DeviceRegistration = {
  deviceId: string;
  deviceKey: string;
  lastSequence: number;
  status: "active" | "revoked";
};

type ScopedRegistration = DeviceRegistration & {
  userId: string;
  tenantId: string;
  branchId: string;
};

const reasonLabels: Record<string, string> = {
  opening_balance: "Opening balance",
  receipt: "Stock received",
  correction: "Count correction",
  damage: "Damaged stock",
  return: "Customer return",
};

function formatWhen(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function shortId(value: string) {
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

async function lookupAppliedStockEvents(
  client: SupabaseClient,
  tenantId: string,
  branchId: string,
  events: StockAdjustmentOutboxEntry[],
) {
  const applied = [];
  for (let offset = 0; offset < events.length; offset += 100) {
    const eventIds = events
      .slice(offset, offset + 100)
      .map((event) => event.eventId);
    const { data, error } = await client
      .from("stock_movements")
      .select(
        "event_id, tenant_id, branch_id, device_id, device_sequence, product_id, quantity_delta, reason",
      )
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId)
      .in("event_id", eventIds);
    if (error) throw new Error(error.message);
    if (!Array.isArray(data)) {
      throw new Error("The server returned an invalid stock receipt response.");
    }
    applied.push(...data);
  }
  return applied;
}

export function SyncCenter({
  client,
  localVault,
  userId,
  tenantId,
  branchId,
  role,
}: {
  client: SupabaseClient;
  localVault: EncryptedSessionStorage;
  userId: string;
  tenantId: string;
  branchId: string;
  role: string;
}) {
  const [registration, setRegistration] =
    useState<ScopedRegistration | null>(null);
  const [deviceError, setDeviceError] = useState("");
  const [events, setEvents] = useState<StockAdjustmentOutboxEntry[]>([]);
  const [history, setHistory] = useState<StockAdjustmentSyncHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [recoveringDevice, setRecoveringDevice] = useState(false);
  const [resolvingEventId, setResolvingEventId] = useState<string | null>(null);
  const [discardConfirmationId, setDiscardConfirmationId] = useState<
    string | null
  >(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  const isOnline = useNetworkStatus();
  const lockManager =
    typeof navigator === "undefined" ? undefined : navigator.locks;
  const offlineStore = useMemo(
    () => new EncryptedOfflineStore({ vault: localVault }),
    [localVault],
  );
  const scope = useMemo(
    () => ({
      tenantId,
      branchId,
      deviceId: localVault.deviceId,
    }),
    [branchId, localVault.deviceId, tenantId],
  );
  const currentRegistration =
    registration?.userId === userId &&
    registration.tenantId === tenantId &&
    registration.branchId === branchId
      ? registration
      : null;
  const outbox = useMemo(
    () =>
      currentRegistration
        ? new StockAdjustmentOutbox({
            store: offlineStore,
            scope,
            deviceId: currentRegistration.deviceId,
            lastServerSequence: currentRegistration.lastSequence,
            lockManager,
          })
        : null,
    [currentRegistration, lockManager, offlineStore, scope],
  );
  const canResolve = ["owner", "admin", "manager"].includes(role);
  const canMutateQueue = isOnline && lockManager !== undefined;
  const pendingCount = events.filter(
    (event) => event.status === "pending" && !event.lastError,
  ).length;
  const failedCount = events.filter(
    (event) => event.status === "pending" && Boolean(event.lastError),
  ).length;
  const conflictCount = events.filter(
    (event) => event.status === "conflict",
  ).length;
  const firstConflictSequence = events
    .filter((event) => event.status === "conflict")
    .reduce(
      (first, event) => Math.min(first, event.deviceSequence),
      Number.POSITIVE_INFINITY,
    );
  const canSync =
    isOnline &&
    lockManager !== undefined &&
    currentRegistration?.status === "active" &&
    events.some(
      (event) =>
        event.status === "pending" &&
        event.deviceSequence < firstConflictSequence,
    );

  useEffect(() => {
    let active = true;
    setDeviceError("");

    async function loadDevice() {
      try {
        const cached = getCachedDeviceRegistration(userId, tenantId, branchId);
        if (cached && active) {
          setRegistration({ ...cached, userId, tenantId, branchId });
        }
        let next: DeviceRegistration | null;
        if (!navigator.locks || !navigator.onLine) {
          next = cached;
          if (!active) return;
          if (!navigator.locks) {
            setDeviceError(
              next
                ? "This browser cannot safely sync across tabs. Existing encrypted queue entries remain available for review."
                : "This browser does not support safe cross-tab sync; a device cannot be registered.",
            );
          } else if (!next) {
            setDeviceError(
              "Connect once while online to register this branch device.",
            );
          }
          if (next?.status === "revoked") {
            setDeviceError(
              "This server device is revoked. The encrypted queue is preserved, but sync is blocked.",
            );
          }
        } else {
          const registered = await ensureRegisteredDevice(
            client,
            userId,
            tenantId,
            branchId,
          );
          next = registered;
          if (registered.status === "revoked") {
            setDeviceError(
              "This server device is revoked. The encrypted queue is preserved, but sync is blocked.",
            );
          }
        }
        if (!active) return;
        setRegistration(
          next ? { ...next, userId, tenantId, branchId } : null,
        );
      } catch (loadError) {
        if (!active) return;
        setDeviceError(
          loadError instanceof Error
            ? loadError.message
            : "Unable to load the branch sync device.",
        );
      }
    }

    void loadDevice();
    return () => {
      active = false;
    };
  }, [branchId, client, isOnline, tenantId, userId]);

  useEffect(() => {
    let active = true;
    if (!outbox) {
      setEvents([]);
      setHistory([]);
      setLoading(false);
      return () => {
        active = false;
      };
    }
    const activeOutbox = outbox;
    setLoading(true);
    setError("");

    async function loadQueue() {
      try {
        const [nextEvents, nextHistory] = await Promise.all([
          activeOutbox.list(),
          activeOutbox.listHistory(),
        ]);
        if (!active) return;
        setEvents(nextEvents);
        setHistory(nextHistory);
      } catch (loadError) {
        if (!active) return;
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Unable to decrypt this branch’s sync queue.",
        );
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadQueue();
    return () => {
      active = false;
    };
  }, [outbox, reloadCount]);

  async function synchronize() {
    if (!outbox || !canSync) return;
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      const result = await outbox.synchronize(
        client,
        () => navigator.onLine,
      );
      setLastSyncAt(new Date().toISOString());
      if (result.conflict) {
        setMessage(
          `Sync paused at conflict ${shortId(result.conflict.eventId)}. Review it below before continuing.`,
        );
      } else if (result.synced > 0) {
        setMessage(
          `${result.synced} stock adjustment${result.synced === 1 ? "" : "s"} synced.`,
        );
      } else if (result.offline) {
        setError("Connection was lost. Queued adjustments remain on this device.");
      } else {
        setMessage("The branch queue is up to date.");
      }
      setReloadCount((count) => count + 1);
    } catch (syncError) {
      setError(
        syncError instanceof Error
          ? syncError.message
          : "Sync failed. Queued adjustments remain encrypted on this device.",
      );
      setReloadCount((count) => count + 1);
    } finally {
      setSyncing(false);
    }
  }

  async function recoverRevokedDevice() {
    if (
      !outbox ||
      !currentRegistration ||
      currentRegistration.status !== "revoked" ||
      !canMutateQueue ||
      recoveringDevice
    ) {
      return;
    }
    setRecoveringDevice(true);
    setError("");
    setMessage("");
    setDeviceError("");
    try {
      const result = await outbox.recoverRevokedDevice({
        registerReplacement: () =>
          createReplacementDevice(
            client,
            userId,
            tenantId,
            branchId,
            currentRegistration.deviceId,
          ),
        lookupApplied: (queuedEvents) =>
          lookupAppliedStockEvents(client, tenantId, branchId, queuedEvents),
      });
      saveCachedDeviceRegistration(
        userId,
        tenantId,
        branchId,
        result.registration,
      );
      setRegistration({
        ...result.registration,
        userId,
        tenantId,
        branchId,
      });
      setReloadCount((count) => count + 1);
      setMessage(
        `Device recovered. ${result.acknowledged} previously applied adjustment${result.acknowledged === 1 ? "" : "s"} confirmed; ${result.moved} unapplied adjustment${result.moved === 1 ? "" : "s"} moved to the replacement queue.`,
      );
      try {
        clearDeviceRecoveryAttempt(userId, tenantId, branchId);
      } catch (cleanupError) {
        setDeviceError(
          `Recovery completed, but local recovery metadata could not be cleared: ${
            cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError)
          }`,
        );
      }
    } catch (recoveryError) {
      setError(
        recoveryError instanceof Error
          ? recoveryError.message
          : "Device recovery failed. The encrypted queue was preserved.",
      );
    } finally {
      setRecoveringDevice(false);
    }
  }

  async function resolveConflict(
    event: StockAdjustmentOutboxEntry,
    resolution: "requeued" | "discarded",
  ) {
    if (!outbox || !event.conflictId || !canResolve) return;
    setResolvingEventId(event.eventId);
    setError("");
    setMessage("");
    try {
      const { data: device, error: deviceQueryError } = await client
        .from("devices")
        .select("status, last_device_sequence")
        .eq("id", event.deviceId)
        .eq("tenant_id", tenantId)
        .eq("branch_id", branchId)
        .single();
      if (deviceQueryError) throw new Error(deviceQueryError.message);
      if (
        device.status !== "active" &&
        resolution === "requeued" &&
        !event.resolutionIntent
      ) {
        throw new Error(
          "The device is revoked. Requeueing requires device recovery first; the conflict remains preserved.",
        );
      }
      const serverLastSequence = Number(device.last_device_sequence);
      if (
        !Number.isSafeInteger(serverLastSequence) ||
        serverLastSequence < 0
      ) {
        throw new Error("The server returned an invalid device sequence.");
      }
      const result = await outbox.resolveConflict(
        client,
        event.eventId,
        resolution,
        serverLastSequence,
      );
      if (resolution === "requeued") {
        if (!result.replacement) {
          throw new Error("The replacement adjustment was not saved locally.");
        }
        setMessage(
          `Conflict resolved and requeued as ${shortId(result.replacement.eventId)}.`,
        );
      } else {
        setMessage(
          `Conflict resolved; ${shortId(event.eventId)} was discarded and audited.`,
        );
      }
      setDiscardConfirmationId(null);
      setReloadCount((count) => count + 1);
      if (resolution === "requeued" && navigator.onLine) {
        try {
          await outbox.synchronize(client, () => navigator.onLine);
          setLastSyncAt(new Date().toISOString());
          setReloadCount((count) => count + 1);
        } catch (syncError) {
          setError(
            `Conflict was resolved and the replacement remains queued. ${
              syncError instanceof Error
                ? syncError.message
                : "Sync did not complete."
            }`,
          );
        }
      }
    } catch (resolveError) {
      setError(
        resolveError instanceof Error
          ? resolveError.message
          : "Conflict resolution failed. The original encrypted event was preserved.",
      );
      setReloadCount((count) => count + 1);
    } finally {
      setResolvingEventId(null);
    }
  }

  return (
    <section className="sync-center" aria-label="Offline synchronization center">
      <header className="sync-center-heading">
        <button
          className="auth-button sync-now-button"
          disabled={!canSync || syncing}
          onClick={() => void synchronize()}
          type="button"
        >
          {syncing ? "Syncing…" : "Sync now"}
        </button>
      </header>

      <div className="sync-center-summary" aria-label="Queue summary">
        <KpiCard
          helper="Encrypted on this device"
          icon="sync"
          label="Pending"
          tone={pendingCount > 0 ? "tertiary" : "secondary"}
          value={pendingCount.toLocaleString()}
        />
        <KpiCard
          helper="Safe to retry"
          icon="warning"
          label="Failed · retryable"
          tone={failedCount > 0 ? "error" : "neutral"}
          value={failedCount.toLocaleString()}
        />
        <KpiCard
          helper="Requires review"
          icon="reports"
          label="Conflicts"
          tone={conflictCount > 0 ? "error" : "secondary"}
          value={conflictCount.toLocaleString()}
        />
      </div>

      <div className="sync-center-device">
        <div>
          <span className="sync-center-label">BRANCH DEVICE</span>
          <strong>
            {currentRegistration
              ? `${currentRegistration.status === "active" ? "Active" : "Revoked"} · ${shortId(currentRegistration.deviceId)}`
              : "Not registered on this device"}
          </strong>
        </div>
        <div>
          <span className="sync-center-label">CONNECTION</span>
          <strong>{isOnline ? "Online" : "Offline"}</strong>
        </div>
        {lastSyncAt && (
          <div>
            <span className="sync-center-label">LAST ATTEMPT</span>
            <strong>{formatWhen(lastSyncAt)}</strong>
          </div>
        )}
        {currentRegistration && (
          <div>
            <span className="sync-center-label">SEQUENCE AT LAST CHECK</span>
            <strong>{currentRegistration.lastSequence}</strong>
          </div>
        )}
      </div>

        {currentRegistration?.status === "revoked" && (
          <div className="sync-device-recovery">
            <div>
              <strong>Recover this device</strong>
              <p>
                A new server device will be created. Pending adjustments are
                checked against the stock ledger before they are resequenced.
                Existing conflicts must be resolved or discarded first.
              </p>
            </div>
            <button
              className="outline-button"
              disabled={
                !canMutateQueue ||
                recoveringDevice ||
                loading ||
                conflictCount > 0
              }
              onClick={() => void recoverRevokedDevice()}
              type="button"
            >
              {recoveringDevice ? "Recovering…" : "Recover device"}
            </button>
          </div>
        )}

      {deviceError && <p className="auth-error" role="alert">{deviceError}</p>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      {message && <p className="auth-message" role="status">{message}</p>}
      {!isOnline && (
        <p className="offline-data-note" role="status">
          Offline queue entries remain encrypted here. Sync and server conflict
          resolution are unavailable until reconnected.
        </p>
      )}

      <section className="sync-center-section" aria-labelledby="sync-queue-title">
        <div className="sync-center-section-heading">
          <div>
            <h3 id="sync-queue-title">Stock adjustment queue</h3>
            <p>Events sync in device-sequence order.</p>
          </div>
        </div>
        {loading ? (
          <LoadingSkeleton label="Loading queued stock adjustments…" />
        ) : events.length === 0 ? (
          <p className="sync-center-empty">No queued stock adjustments.</p>
        ) : (
          <div className="sync-event-list">
            {events.map((event) => {
              const isConflict = event.status === "conflict";
              const isSyncingEvent =
                syncing && event.status === "pending" && !event.lastError;
              const eventBusy = resolvingEventId === event.eventId;
              const hasResolutionIntent = Boolean(event.resolutionIntent);
              return (
                <article className={`sync-event-card ${isConflict ? "sync-event-conflict" : ""}`} key={event.eventId}>
                  <div className="sync-event-topline">
                    <span className={`sync-state-pill ${isConflict ? "sync-state-conflict" : event.lastError ? "sync-state-failed" : isSyncingEvent ? "sync-state-syncing" : "sync-state-pending"}`}>
                      {isConflict
                        ? "Conflict"
                        : event.lastError
                          ? "Failed · retryable"
                          : isSyncingEvent
                            ? "Syncing"
                            : "Pending"}
                    </span>
                    <code>#{event.deviceSequence} · {shortId(event.eventId)}</code>
                  </div>
                  <div className="sync-event-details">
                    <strong>
                      {event.quantityDelta > 0 ? "+" : ""}
                      {event.quantityDelta} · {reasonLabels[event.reason] ?? event.reason}
                    </strong>
                    <span>Product {shortId(event.productId)}</span>
                    <time dateTime={event.createdAt}>{formatWhen(event.createdAt)}</time>
                    {event.attemptCount > 0 && (
                      <span>
                        Attempts {event.attemptCount}
                        {event.lastAttemptAt
                          ? ` · last ${formatWhen(event.lastAttemptAt)}`
                          : ""}
                      </span>
                    )}
                  </div>
                  {event.lastError && (
                    <p className="sync-event-error" role="alert">{event.lastError}</p>
                  )}
                  {isConflict && (
                    <div className="sync-conflict-controls">
                      <p>
                        {event.conflictType ?? "Server conflict"}
                        {event.conflictId
                          ? ` · record ${shortId(event.conflictId)}`
                          : ""}
                        . This adjustment was not applied.
                      </p>
                      {hasResolutionIntent && (
                        <p className="sync-resolution-pending">
                          An audit resolution was started. Retry the same choice
                          to finish it safely.
                        </p>
                      )}
                      {canResolve && canMutateQueue && (
                        <div className="sync-conflict-actions">
                          <button
                            className="outline-button"
                            disabled={
                              eventBusy ||
                              (currentRegistration?.status !== "active" &&
                                !event.resolutionIntent) ||
                              (hasResolutionIntent &&
                                event.resolutionIntent?.resolution !== "requeued")
                            }
                            onClick={() => void resolveConflict(event, "requeued")}
                            type="button"
                          >
                            {eventBusy && event.resolutionIntent?.resolution === "requeued"
                              ? "Resolving…"
                              : "Requeue as new adjustment"}
                          </button>
                          {discardConfirmationId === event.eventId ? (
                            <>
                              <span>Discard this unapplied adjustment? This is audited and cannot be undone.</span>
                              <button
                                className="auth-button sync-discard-confirm"
                                disabled={
                                  eventBusy ||
                                  (hasResolutionIntent &&
                                    event.resolutionIntent?.resolution !== "discarded")
                                }
                                onClick={() => void resolveConflict(event, "discarded")}
                                type="button"
                              >
                                {eventBusy && event.resolutionIntent?.resolution === "discarded"
                                  ? "Resolving…"
                                  : "Confirm discard"}
                              </button>
                              <button
                                className="outline-button"
                                disabled={eventBusy || hasResolutionIntent}
                                onClick={() => setDiscardConfirmationId(null)}
                                type="button"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              className="outline-button sync-discard-button"
                              disabled={
                                eventBusy ||
                                (hasResolutionIntent &&
                                  event.resolutionIntent?.resolution !== "discarded")
                              }
                              onClick={() => setDiscardConfirmationId(event.eventId)}
                              type="button"
                            >
                              Discard adjustment
                            </button>
                          )}
                        </div>
                      )}
                      {!canResolve && (
                        <p className="sync-resolution-pending">
                          A tenant owner, admin, or manager must resolve this conflict.
                        </p>
                      )}
                      {canResolve && !canMutateQueue && (
                        <p className="sync-resolution-pending">
                          Reconnect and use a browser with cross-tab locking to resolve this conflict safely.
                        </p>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="sync-center-section" aria-labelledby="sync-history-title">
        <div className="sync-center-section-heading">
          <div>
            <h3 id="sync-history-title">Recent sync activity</h3>
            <p>Encrypted local history for this branch and device.</p>
          </div>
        </div>
        {loading ? (
          <LoadingSkeleton label="Loading recent sync activity…" />
        ) : history.length === 0 ? (
          <p className="sync-center-empty">No completed sync activity yet.</p>
        ) : (
          <div className="sync-history-list">
            {history.slice(0, 12).map((entry) => (
              <article key={entry.historyId}>
                <span className={`sync-state-pill ${entry.status === "synced" ? "sync-state-synced" : entry.status === "discarded" ? "sync-state-discarded" : "sync-state-requeued"}`}>
                  {entry.status === "synced"
                    ? "Synced"
                    : entry.status === "discarded"
                      ? "Discarded · audited"
                      : "Requeued · audited"}
                </span>
                <strong>
                  {entry.quantityDelta > 0 ? "+" : ""}
                  {entry.quantityDelta} · Product {shortId(entry.productId)}
                </strong>
                <time dateTime={entry.occurredAt}>{formatWhen(entry.occurredAt)}</time>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  );
}
