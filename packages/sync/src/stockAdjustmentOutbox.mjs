const OUTBOX_RECORD_TYPE = "stock-adjustment-outbox";
const STATE_RECORD_TYPE = "stock-sync-state";
const HISTORY_RECORD_TYPE = "stock-adjustment-sync-history";
const MAX_HISTORY_RECORDS = 50;
const REASONS = new Set([
  "opening_balance",
  "receipt",
  "correction",
  "damage",
  "return",
]);

/**
 * @typedef {{
 *   productId: string,
 *   quantityDelta: number,
 *   reason: string,
 *   unitSold?: string,
 *   unitFactor?: number,
 *   unitQty?: number
 * }} StockAdjustmentInput
 */

function outboxLockName(scope, deviceId) {
  return `apex-pos:stock-outbox:${JSON.stringify([
    scope.tenantId,
    scope.branchId,
    scope.deviceId,
    deviceId,
  ])}`;
}

function parseOutboxEvent(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.eventId !== "string" ||
    typeof value.deviceId !== "string" ||
    !Number.isSafeInteger(value.deviceSequence) ||
    value.deviceSequence <= 0 ||
    typeof value.tenantId !== "string" ||
    typeof value.branchId !== "string" ||
    typeof value.productId !== "string" ||
    typeof value.quantityDelta !== "number" ||
    !Number.isFinite(value.quantityDelta) ||
    typeof value.reason !== "string" ||
    !REASONS.has(value.reason) ||
    !["pending", "conflict"].includes(value.status)
  ) {
    throw new TypeError("Encrypted stock outbox entry is malformed.");
  }
  if (
    (value.attemptCount !== undefined &&
      (!Number.isSafeInteger(value.attemptCount) || value.attemptCount < 0)) ||
    (value.lastError !== undefined &&
      value.lastError !== null &&
      typeof value.lastError !== "string") ||
    (value.resolutionIntent !== undefined &&
      (!value.resolutionIntent ||
        typeof value.resolutionIntent !== "object" ||
        !["requeued", "discarded"].includes(
          value.resolutionIntent.resolution,
        ) ||
        !Number.isSafeInteger(value.resolutionIntent.serverLastSequence) ||
        value.resolutionIntent.serverLastSequence < 0 ||
        (value.resolutionIntent.resolution === "requeued" &&
          typeof value.resolutionIntent.replacementEventId !== "string") ||
        (value.resolutionIntent.resolution === "discarded" &&
          value.resolutionIntent.replacementEventId !== null)))
  ) {
    throw new TypeError("Encrypted stock outbox attempt state is malformed.");
  }
  const hasUnitMetadata =
    value.unitSold !== undefined ||
    value.unitFactor !== undefined ||
    value.unitQty !== undefined;
  if (
    hasUnitMetadata &&
    (typeof value.unitSold !== "string" ||
      value.unitSold.trim().length === 0 ||
      !Number.isSafeInteger(value.unitFactor) ||
      value.unitFactor < 1 ||
      !Number.isSafeInteger(value.unitQty) ||
      value.unitQty < 1 ||
      Math.abs(value.quantityDelta) !== value.unitFactor * value.unitQty)
  ) {
    throw new TypeError("Encrypted stock outbox unit metadata is malformed.");
  }
  return {
    ...value,
    attemptCount: value.attemptCount ?? 0,
    lastError: value.lastError ?? null,
  };
}

function parseHistoryRecord(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.historyId !== "string" ||
    typeof value.eventId !== "string" ||
    typeof value.deviceId !== "string" ||
    !Number.isSafeInteger(value.deviceSequence) ||
    value.deviceSequence <= 0 ||
    typeof value.tenantId !== "string" ||
    typeof value.branchId !== "string" ||
    typeof value.productId !== "string" ||
    typeof value.quantityDelta !== "number" ||
    typeof value.reason !== "string" ||
    !["synced", "requeued", "discarded"].includes(value.status) ||
    typeof value.occurredAt !== "string"
  ) {
    throw new TypeError("Encrypted stock sync history is malformed.");
  }
  return value;
}

function parseSyncState(value, deviceId) {
  if (value === null) {
    return { deviceId, lastAssignedSequence: 0, lastAcknowledgedSequence: 0 };
  }
  if (
    !value ||
    typeof value !== "object" ||
    value.deviceId !== deviceId ||
    !Number.isSafeInteger(value.lastAssignedSequence) ||
    value.lastAssignedSequence < 0 ||
    !Number.isSafeInteger(value.lastAcknowledgedSequence) ||
    value.lastAcknowledgedSequence < 0
  ) {
    throw new TypeError("Encrypted stock sync state is malformed.");
  }
  return value;
}

export class StockAdjustmentOutbox {
  constructor({ store, scope, deviceId, lastServerSequence, lockManager }) {
    if (!store || typeof store.putMany !== "function") {
      throw new TypeError("An encrypted offline store is required.");
    }
    if (typeof deviceId !== "string" || deviceId.length === 0) {
      throw new TypeError("A registered server device id is required.");
    }
    if (!Number.isSafeInteger(lastServerSequence) || lastServerSequence < 0) {
      throw new TypeError("The server device sequence is invalid.");
    }
    this.store = store;
    this.scope = scope;
    this.deviceId = deviceId;
    this.lastServerSequence = lastServerSequence;
    this.lockManager = lockManager;
    this.lockName = outboxLockName(scope, deviceId);
  }

  withLock(callback) {
    if (!this.lockManager || typeof this.lockManager.request !== "function") {
      throw new Error(
        "Cross-tab locking is required before stock adjustments can be queued or synced.",
      );
    }
    return this.lockManager.request(this.lockName, callback);
  }

  async loadState() {
    const stored = await this.store.get(
      this.scope,
      STATE_RECORD_TYPE,
      this.deviceId,
    );
    const state = parseSyncState(stored, this.deviceId);
    state.lastAssignedSequence = Math.max(
      state.lastAssignedSequence,
      this.lastServerSequence,
    );
    state.lastAcknowledgedSequence = Math.max(
      state.lastAcknowledgedSequence,
      this.lastServerSequence,
    );
    return state;
  }

  /** @param {StockAdjustmentInput} event */
  async enqueue(event) {
    const {
      productId,
      quantityDelta,
      reason,
      unitSold,
      unitFactor,
      unitQty,
    } = event;
    if (
      typeof productId !== "string" ||
      productId.length === 0 ||
      typeof quantityDelta !== "number" ||
      !Number.isFinite(quantityDelta) ||
      quantityDelta === 0 ||
      Math.round(quantityDelta * 1000) / 1000 !== quantityDelta ||
      !REASONS.has(reason)
    ) {
      throw new TypeError("Stock adjustment is invalid for offline queueing.");
    }
    if (
      unitSold !== undefined &&
      (typeof unitSold !== "string" ||
        unitSold.trim().length === 0 ||
        !Number.isSafeInteger(unitFactor) ||
        unitFactor < 1 ||
        !Number.isSafeInteger(unitQty) ||
        unitQty < 1 ||
        Math.abs(quantityDelta) !== unitFactor * unitQty)
    ) {
      throw new TypeError("Stock adjustment unit metadata is invalid.");
    }

    return this.withLock(async () => {
      const current = await this.loadState();
      const queue = await this.store.list(this.scope, OUTBOX_RECORD_TYPE);
      const events = queue.map(({ value }) => parseOutboxEvent(value));
      const conflict = events.find((event) => event.status === "conflict");
      if (conflict) {
        throw new Error(
          `Resolve stock sync conflict ${conflict.eventId} before queuing more adjustments.`,
        );
      }

      const lastQueuedSequence = events.reduce(
        (last, event) => Math.max(last, event.deviceSequence),
        0,
      );
      const deviceSequence =
        Math.max(current.lastAssignedSequence, lastQueuedSequence) + 1;
      if (!Number.isSafeInteger(deviceSequence)) {
        throw new RangeError("Stock device sequence exceeded the safe integer range.");
      }
      const event = {
        eventId: crypto.randomUUID(),
        deviceId: this.deviceId,
        deviceSequence,
        tenantId: this.scope.tenantId,
        branchId: this.scope.branchId,
        productId,
        quantityDelta,
        reason,
        ...(unitSold === undefined
          ? {}
          : { unitSold: unitSold.trim(), unitFactor, unitQty }),
        createdAt: new Date().toISOString(),
        status: "pending",
        attemptCount: 0,
        lastError: null,
      };
      const nextState = {
        ...current,
        lastAssignedSequence: deviceSequence,
      };

      await this.store.putMany([
        {
          scope: this.scope,
          recordType: OUTBOX_RECORD_TYPE,
          recordId: event.eventId,
          value: event,
        },
        {
          scope: this.scope,
          recordType: STATE_RECORD_TYPE,
          recordId: this.deviceId,
          value: nextState,
        },
      ]);
      return event;
    });
  }

  async list() {
    const records = await this.store.list(this.scope, OUTBOX_RECORD_TYPE);
    return records
      .map(({ id, value }) => {
        const event = parseOutboxEvent(value);
        if (
          event.eventId !== id ||
          event.deviceId !== this.deviceId ||
          event.tenantId !== this.scope.tenantId ||
          event.branchId !== this.scope.branchId
        ) {
          throw new TypeError("Encrypted stock outbox scope does not match.");
        }
        return event;
      })
      .sort((left, right) => left.deviceSequence - right.deviceSequence);
  }

  async listHistory() {
    const records = await this.store.list(this.scope, HISTORY_RECORD_TYPE);
    return records
      .map(({ id, value }) => {
        const history = parseHistoryRecord(value);
        if (
          history.historyId !== id ||
          history.tenantId !== this.scope.tenantId ||
          history.branchId !== this.scope.branchId
        ) {
          throw new TypeError("Encrypted stock history scope does not match.");
        }
        return history;
      })
      .sort((left, right) =>
        right.occurredAt.localeCompare(left.occurredAt),
      );
  }

  async recoverRevokedDevice({ registerReplacement, lookupApplied }) {
    if (
      typeof registerReplacement !== "function" ||
      typeof lookupApplied !== "function"
    ) {
      throw new TypeError("Device recovery requires registration and receipt checks.");
    }

    return this.withLock(async () => {
      const records = await this.store.list(this.scope, OUTBOX_RECORD_TYPE);
      const events = records.map(({ id, value }) => {
        const event = parseOutboxEvent(value);
        if (
          event.eventId !== id ||
          event.tenantId !== this.scope.tenantId ||
          event.branchId !== this.scope.branchId
        ) {
          throw new TypeError("Encrypted stock outbox scope does not match.");
        }
        return event;
      });
      if (events.some((event) => event.status === "conflict")) {
        throw new Error(
          "Resolve or discard every conflict before recovering this revoked device; no queued work was changed.",
        );
      }

      const deviceIds = new Set(events.map((event) => event.deviceId));
      if (deviceIds.size > 1) {
        throw new Error(
          "The encrypted queue contains multiple device identities and was not changed.",
        );
      }

      const registration = await registerReplacement();
      if (
        !registration ||
        typeof registration.deviceId !== "string" ||
        registration.deviceId.length === 0 ||
        registration.deviceId === this.deviceId ||
        !Number.isSafeInteger(registration.lastSequence) ||
        registration.lastSequence < 0 ||
        registration.status !== "active"
      ) {
        throw new TypeError("The replacement device registration is invalid.");
      }

      if (deviceIds.size === 1 && !deviceIds.has(this.deviceId)) {
        if (!deviceIds.has(registration.deviceId)) {
          throw new Error(
            "The queue belongs to another server device; recovery did not change it.",
          );
        }
        return {
          registration,
          moved: events.length,
          acknowledged: 0,
        };
      }
      if (events.some((event) => event.deviceId !== this.deviceId)) {
        throw new Error(
          "The encrypted queue contains an unexpected device identity and was not changed.",
        );
      }

      const appliedRows =
        events.length > 0 ? await lookupApplied(events) : [];
      if (!Array.isArray(appliedRows)) {
        throw new TypeError("The server receipt check returned an invalid result.");
      }
      const eventsById = new Map(events.map((event) => [event.eventId, event]));
      const appliedById = new Map();
      for (const row of appliedRows) {
        const event = row && eventsById.get(row.event_id);
        if (!event || appliedById.has(row.event_id)) {
          throw new Error(
            "The server receipt check returned an unexpected or duplicate event.",
          );
        }
        if (
          row.tenant_id !== event.tenantId ||
          row.branch_id !== event.branchId ||
          row.device_id !== this.deviceId ||
          Number(row.device_sequence) !== event.deviceSequence ||
          row.product_id !== event.productId ||
          Number(row.quantity_delta) !== event.quantityDelta ||
          row.reason !== event.reason
        ) {
          throw new Error(
            `Server event ${event.eventId} does not match the queued adjustment; recovery stopped without changing local data.`,
          );
        }
        appliedById.set(row.event_id, row);
      }

      let nextSequence = registration.lastSequence + 1;
      const timestamp = new Date().toISOString();
      const puts = [];
      const deletes = [];
      const newHistory = [];
      let moved = 0;
      let acknowledged = 0;
      for (const event of events.sort(
        (left, right) => left.deviceSequence - right.deviceSequence,
      )) {
        if (appliedById.has(event.eventId)) {
          acknowledged += 1;
          deletes.push({
            scope: this.scope,
            recordType: OUTBOX_RECORD_TYPE,
            recordId: event.eventId,
          });
          newHistory.push({
            ...event,
            historyId: event.eventId,
            status: "synced",
            occurredAt: timestamp,
          });
          continue;
        }
        if (!Number.isSafeInteger(nextSequence)) {
          throw new RangeError("Stock device sequence exceeded the safe integer range.");
        }
        const replacement = {
          ...event,
          deviceId: registration.deviceId,
          deviceSequence: nextSequence,
          attemptCount: 0,
          lastAttemptAt: null,
          lastError: null,
        };
        puts.push({
          scope: this.scope,
          recordType: OUTBOX_RECORD_TYPE,
          recordId: replacement.eventId,
          value: replacement,
        });
        newHistory.push({
          ...replacement,
          historyId: `recovery:${this.deviceId}:${registration.deviceId}:${event.eventId}`,
          status: "requeued",
          occurredAt: timestamp,
          previousDeviceId: this.deviceId,
          previousDeviceSequence: event.deviceSequence,
        });
        nextSequence += 1;
        moved += 1;
      }

      const existingHistory = await this.listHistory();
      const combinedHistory = [...newHistory, ...existingHistory].sort(
        (left, right) => right.occurredAt.localeCompare(left.occurredAt),
      );
      const retainedHistory = combinedHistory.slice(0, MAX_HISTORY_RECORDS);
      const retainedIds = new Set(
        retainedHistory.map((item) => item.historyId),
      );
      const retainedNewIds = new Set(newHistory.map((item) => item.historyId));
      for (const item of retainedHistory) {
        if (retainedNewIds.has(item.historyId)) {
          puts.push({
            scope: this.scope,
            recordType: HISTORY_RECORD_TYPE,
            recordId: item.historyId,
            value: item,
          });
        }
      }
      for (const item of existingHistory) {
        if (!retainedIds.has(item.historyId)) {
          deletes.push({
            scope: this.scope,
            recordType: HISTORY_RECORD_TYPE,
            recordId: item.historyId,
          });
        }
      }
      puts.push({
        scope: this.scope,
        recordType: STATE_RECORD_TYPE,
        recordId: registration.deviceId,
        value: {
          deviceId: registration.deviceId,
          lastAssignedSequence: nextSequence - 1,
          lastAcknowledgedSequence: registration.lastSequence,
        },
      });

      await this.store.applyBatch({ puts, deletes });
      this.lastServerSequence = registration.lastSequence;
      return { registration, moved, acknowledged };
    });
  }

  async synchronize(client, isOnline = () => globalThis.navigator?.onLine === true) {
    if (!isOnline()) {
      return { synced: 0, offline: true, conflict: null };
    }

    return this.withLock(async () => {
      const events = await this.list();
      let synced = 0;
      for (const event of events) {
        if (event.status === "conflict") {
          return { synced, offline: false, conflict: event };
        }
        if (!isOnline()) {
          return { synced, offline: true, conflict: null };
        }

        const attempted = {
          ...event,
          attemptCount: event.attemptCount + 1,
          lastAttemptAt: new Date().toISOString(),
          lastError: null,
        };
        await this.store.put(
          this.scope,
          OUTBOX_RECORD_TYPE,
          event.eventId,
          attempted,
        );

        try {
          const { data, error } = event.unitSold
            ? await client.rpc("sync_stock_adjustment_units", {
                p_event_id: event.eventId,
                p_tenant_id: event.tenantId,
                p_branch_id: event.branchId,
                p_product_id: event.productId,
                p_quantity_delta_base: event.quantityDelta,
                p_reason: event.reason,
                p_device_id: event.deviceId,
                p_device_sequence: event.deviceSequence,
                p_unit_sold: event.unitSold,
                p_unit_factor: event.unitFactor,
                p_unit_qty: event.unitQty,
              })
            : await client.rpc("sync_stock_adjustment", {
                p_event_id: event.eventId,
                p_tenant_id: event.tenantId,
                p_branch_id: event.branchId,
                p_product_id: event.productId,
                p_quantity_delta: event.quantityDelta,
                p_reason: event.reason,
                p_device_id: event.deviceId,
                p_device_sequence: event.deviceSequence,
              });
          if (error) throw new Error(error.message);
          if (data?.status === "conflict") {
            const conflicted = {
              ...attempted,
              status: "conflict",
              conflictId: data.conflict_id,
              conflictType: data.conflict_type,
            };
            await this.store.put(
              this.scope,
              OUTBOX_RECORD_TYPE,
              event.eventId,
              conflicted,
            );
            return { synced, offline: false, conflict: conflicted };
          }
          if (data?.status !== "accepted" || data.event_id !== event.eventId) {
            throw new Error("Stock sync returned an unexpected response.");
          }

          const state = await this.loadState();
          const syncedAt = new Date().toISOString();
          const history = {
            ...attempted,
            historyId: event.eventId,
            status: "synced",
            occurredAt: syncedAt,
          };
          const historyRecords = await this.listHistory();
          const expiredHistory = historyRecords
            .slice(MAX_HISTORY_RECORDS - 1)
            .map((item) => ({
              scope: this.scope,
              recordType: HISTORY_RECORD_TYPE,
              recordId: item.historyId,
            }));
          await this.store.applyBatch({
            puts: [
              {
                scope: this.scope,
                recordType: HISTORY_RECORD_TYPE,
                recordId: history.historyId,
                value: history,
              },
              {
                scope: this.scope,
                recordType: STATE_RECORD_TYPE,
                recordId: this.deviceId,
                value: {
                  ...state,
                  lastAcknowledgedSequence: Math.max(
                    state.lastAcknowledgedSequence,
                    event.deviceSequence,
                  ),
                },
              },
            ],
            deletes: [
              {
                scope: this.scope,
                recordType: OUTBOX_RECORD_TYPE,
                recordId: event.eventId,
              },
              ...expiredHistory,
            ],
          });
          this.lastServerSequence = Math.max(
            this.lastServerSequence,
            event.deviceSequence,
          );
          synced += 1;
        } catch (syncError) {
          const message =
            syncError instanceof Error ? syncError.message : String(syncError);
          try {
            await this.store.put(
              this.scope,
              OUTBOX_RECORD_TYPE,
              event.eventId,
              { ...attempted, lastError: message },
            );
          } catch (storageError) {
            throw new Error(
              `${message} The failed attempt could not be saved locally: ${
                storageError instanceof Error
                  ? storageError.message
                  : String(storageError)
              }`,
              { cause: syncError },
            );
          }
          throw new Error(message, { cause: syncError });
        }
      }
      return { synced, offline: false, conflict: null };
    });
  }

  async resolveConflict(client, eventId, resolution, serverLastSequence) {
    if (!["requeued", "discarded"].includes(resolution)) {
      throw new TypeError("Choose whether to requeue or discard the conflict.");
    }
    if (
      !Number.isSafeInteger(serverLastSequence) ||
      serverLastSequence < 0
    ) {
      throw new TypeError("The server device sequence is invalid.");
    }

    return this.withLock(async () => {
      const events = await this.list();
      const conflict = events.find(
        (event) => event.eventId === eventId && event.status === "conflict",
      );
      if (!conflict || typeof conflict.conflictId !== "string") {
        throw new Error("The stock conflict is no longer in the local queue.");
      }
      if (
        events.some(
          (event) =>
            event.eventId !== eventId && event.status === "conflict",
        )
      ) {
        throw new Error(
          "Resolve the earliest stock conflict before handling later conflicts.",
        );
      }

      let intent = conflict.resolutionIntent;
      if (intent) {
        if (intent.resolution !== resolution) {
          throw new Error(
            `Retry the previously selected "${intent.resolution}" resolution; it may already be audited on the server.`,
          );
        }
      } else {
        intent = {
          resolution,
          serverLastSequence,
          replacementEventId:
            resolution === "requeued" ? crypto.randomUUID() : null,
          createdAt: new Date().toISOString(),
        };
      }

      const remainingCount = events.length - 1;
      const sequenceCount = remainingCount +
        (intent.resolution === "requeued" ? 1 : 0);
      if (
        intent.serverLastSequence + sequenceCount >
        Number.MAX_SAFE_INTEGER
      ) {
        throw new RangeError("Stock device sequence exceeded the safe integer range.");
      }
      if (!conflict.resolutionIntent) {
        await this.store.put(
          this.scope,
          OUTBOX_RECORD_TYPE,
          eventId,
          { ...conflict, resolutionIntent: intent },
        );
      }

      const { data, error } = await client.rpc(
        "resolve_stock_sync_conflict",
        {
          p_conflict_id: conflict.conflictId,
          p_resolution: intent.resolution,
          p_replacement_event_id: intent.replacementEventId,
        },
      );
      if (error) throw new Error(error.message);
      if (
        data?.status !== "resolved" ||
        data.conflict_id !== conflict.conflictId
      ) {
        throw new Error("Server did not confirm the audited conflict resolution.");
      }

      const state = await this.loadState();
      const queuedEvents = events
        .filter((event) => event.eventId !== eventId)
        .sort((left, right) => left.deviceSequence - right.deviceSequence);
      let nextSequence = intent.serverLastSequence + 1;
      const rebased = [];
      let replacement = null;
      if (intent.resolution === "requeued") {
        replacement = {
          ...conflict,
          eventId: intent.replacementEventId,
          deviceSequence: nextSequence,
          status: "pending",
          conflictId: undefined,
          conflictType: undefined,
          resolutionIntent: undefined,
          attemptCount: 0,
          lastAttemptAt: null,
          lastError: null,
          requeuedFromConflictId: conflict.conflictId,
          createdAt: new Date().toISOString(),
        };
        nextSequence += 1;
      }
      for (const queuedEvent of queuedEvents) {
        if (queuedEvent.status === "conflict") {
          throw new Error("A later conflict must be resolved separately.");
        }
        if (!Number.isSafeInteger(nextSequence)) {
          throw new RangeError("Stock device sequence exceeded the safe integer range.");
        }
        rebased.push({
          ...queuedEvent,
          deviceSequence: nextSequence,
          lastError: null,
        });
        nextSequence += 1;
      }
      if (replacement && !Number.isSafeInteger(replacement.deviceSequence)) {
        throw new RangeError("Stock device sequence exceeded the safe integer range.");
      }

      const historyId = `resolution:${conflict.conflictId}`;
      const historyRecords = await this.listHistory();
      const expiredHistory = historyRecords
        .slice(MAX_HISTORY_RECORDS - 1)
        .map((item) => ({
          scope: this.scope,
          recordType: HISTORY_RECORD_TYPE,
          recordId: item.historyId,
        }));
      const history = {
        ...conflict,
        historyId,
        status: intent.resolution,
        occurredAt: new Date().toISOString(),
        replacementEventId: intent.replacementEventId,
      };
      const puts = [
        {
          scope: this.scope,
          recordType: HISTORY_RECORD_TYPE,
          recordId: historyId,
          value: history,
        },
        {
          scope: this.scope,
          recordType: STATE_RECORD_TYPE,
          recordId: this.deviceId,
          value: {
            ...state,
            lastAssignedSequence: nextSequence - 1,
            lastAcknowledgedSequence: Math.max(
              state.lastAcknowledgedSequence,
              intent.serverLastSequence,
            ),
          },
        },
        ...rebased.map((value) => ({
          scope: this.scope,
          recordType: OUTBOX_RECORD_TYPE,
          recordId: value.eventId,
          value,
        })),
      ];
      if (replacement) {
        puts.push({
          scope: this.scope,
          recordType: OUTBOX_RECORD_TYPE,
          recordId: replacement.eventId,
          value: replacement,
        });
      }
      await this.store.applyBatch({
        puts,
        deletes: [
          {
            scope: this.scope,
            recordType: OUTBOX_RECORD_TYPE,
            recordId: conflict.eventId,
          },
          ...expiredHistory,
        ],
      });
      this.lastServerSequence = Math.max(
        this.lastServerSequence,
        intent.serverLastSequence,
      );
      return { resolution: intent.resolution, replacement };
    });
  }
}
