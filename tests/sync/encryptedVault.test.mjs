import assert from "node:assert/strict";
import test from "node:test";
import {
  createVault,
  decryptRecord,
  decryptScopedRecord,
  encryptScopedRecord,
  encryptRecord,
  unlockVault,
} from "../../packages/sync/src/encryptedVault.mjs";
import { EncryptedSessionStorage } from "../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../packages/sync/src/encryptedOfflineStore.mjs";
import { StockAdjustmentOutbox } from "../../packages/sync/src/stockAdjustmentOutbox.mjs";

const passphrase = "four-random-words-plus-a-unique-number";
const scope = {
  tenantId: "tenant-1",
  branchId: "branch-1",
  deviceId: "device-1",
};
const payload = {
  productId: "product-1",
  quantityDelta: -2,
  reason: "damage",
};
const { descriptor, vault } = await createVault(passphrase, scope);
const record = await encryptRecord(vault, "stock-adjustment", "event-1", payload);

class MemoryStorage {
  values = new Map();

  getItem(key) {
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.values.set(key, value);
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

class MemoryRecordBackend {
  records = new Map();
  putManyCalls = 0;
  lastBatch = [];

  async put(record) {
    this.records.set(record.key, record);
  }

  async putMany(records) {
    this.putManyCalls += 1;
    this.lastBatch = records;
    for (const record of records) {
      this.records.set(record.key, record);
    }
  }

  async applyBatch({ puts, deletes }) {
    this.putManyCalls += 1;
    this.lastBatch = puts;
    for (const record of puts) {
      this.records.set(record.key, record);
    }
    for (const key of deletes) {
      this.records.delete(key);
    }
  }

  async get(key) {
    return this.records.get(key);
  }

  async list() {
    return [...this.records.values()];
  }

  async delete(key) {
    this.records.delete(key);
  }

  async clearScope(targetScopeKey) {
    for (const [key, record] of this.records) {
      if (record.scopeKey === targetScopeKey) {
        this.records.delete(key);
      }
    }
  }

  async clearDevice(deviceId) {
    for (const [key, record] of this.records) {
      if (record.deviceId === deviceId) {
        this.records.delete(key);
      }
    }
  }
}

test("vault descriptor and records do not expose plaintext values", () => {
  assert.equal(JSON.stringify(descriptor).includes(passphrase), false);
  assert.equal(JSON.stringify(record).includes("quantityDelta"), false);
  assert.equal(vault.key.extractable, false);
});

test("encrypted records decrypt after reopening with the same passphrase", async () => {
  const unlocked = await unlockVault(passphrase, descriptor, scope);
  assert.deepEqual(
    await decryptRecord(unlocked, record),
    payload,
  );
});

test("wrong passphrases cannot unlock the vault", async () => {
  await assert.rejects(
    unlockVault("another-long-offline-passphrase", descriptor, scope),
    /Unable to unlock the local vault/,
  );
});

test("vault keys cannot be moved between branch scopes", async () => {
  await assert.rejects(
    unlockVault(passphrase, descriptor, { ...scope, branchId: "branch-2" }),
    /different tenant, branch, or device/,
  );
});

test("record identity is authenticated as additional data", async () => {
  await assert.rejects(
    decryptRecord(vault, { ...record, recordId: "event-2" }),
  );
  await assert.rejects(
    decryptRecord(vault, { ...record, recordType: "sale" }),
  );
});

test("tampered ciphertext is rejected", async () => {
  const replacement = record.ciphertext[8] === "A" ? "B" : "A";
  const tampered = {
    ...record,
    ciphertext:
      record.ciphertext.slice(0, 8) +
      replacement +
      record.ciphertext.slice(9),
  };
  await assert.rejects(decryptRecord(vault, tampered));
});

test("malformed vault metadata and short passphrases are rejected", async () => {
  await assert.rejects(
    createVault("short", scope),
    /at least 16 characters/,
  );
  await assert.rejects(
    unlockVault(passphrase, { ...descriptor, iterations: 1 }, scope),
    /Unsupported or malformed local vault metadata/,
  );
});

test("non-JSON values cannot be stored in the vault", async () => {
  await assert.rejects(
    encryptRecord(vault, "stock-adjustment", "event-2", undefined),
    /JSON-serializable/,
  );
});

test("auth session storage encrypts sessions and requires an unlocked vault", async () => {
  const storage = new MemoryStorage();
  const sessionStorage = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "encrypted-session",
  });
  const session = JSON.stringify({ access_token: "sensitive-access-token" });

  await sessionStorage.initialize(passphrase);
  await sessionStorage.setItem("auth-key", session);
  assert.equal(storage.getItem("encrypted-session").includes("sensitive"), false);

  sessionStorage.lock();
  await assert.rejects(
    sessionStorage.getItem("auth-key"),
    /Unlock the local session vault/,
  );
  await sessionStorage.unlock(passphrase);
  assert.equal(await sessionStorage.getItem("auth-key"), session);
});

test("legacy plaintext auth sessions migrate only after encrypted storage succeeds", async () => {
  const storage = new MemoryStorage();
  const legacySession = JSON.stringify({ access_token: "legacy-secret" });
  storage.setItem("legacy-session", legacySession);
  const sessionStorage = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "encrypted-session",
    legacySessionKey: "legacy-session",
  });

  await sessionStorage.initialize(passphrase);
  assert.equal(await sessionStorage.getItem("auth-key"), legacySession);
  assert.equal(storage.getItem("legacy-session"), null);
  assert.equal(storage.getItem("encrypted-session").includes("legacy-secret"), false);
});

test("legacy plaintext auth session remains if encrypted migration fails", async () => {
  class FailingSessionStorage extends MemoryStorage {
    setItem(key, value) {
      if (key === "encrypted-session") {
        throw new Error("storage full");
      }
      super.setItem(key, value);
    }
  }

  const storage = new FailingSessionStorage();
  const legacySession = JSON.stringify({ access_token: "legacy-secret" });
  storage.setItem("legacy-session", legacySession);
  const sessionStorage = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "encrypted-session",
    legacySessionKey: "legacy-session",
  });

  await sessionStorage.initialize(passphrase);
  await assert.rejects(sessionStorage.getItem("auth-key"), /storage full/);
  assert.equal(storage.getItem("legacy-session"), legacySession);
});

test("legacy plaintext session is removed on retry after encrypted migration", async () => {
  class FailingLegacyRemovalStorage extends MemoryStorage {
    failedRemoval = false;

    removeItem(key) {
      if (key === "legacy-session" && !this.failedRemoval) {
        this.failedRemoval = true;
        throw new Error("legacy removal blocked");
      }
      super.removeItem(key);
    }
  }

  const storage = new FailingLegacyRemovalStorage();
  const legacySession = JSON.stringify({ access_token: "legacy-secret" });
  storage.setItem("legacy-session", legacySession);
  const sessionStorage = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "encrypted-session",
    legacySessionKey: "legacy-session",
  });
  await sessionStorage.initialize(passphrase);

  await assert.rejects(
    sessionStorage.getItem("auth-key"),
    /legacy removal blocked/,
  );
  assert.equal(await sessionStorage.getItem("auth-key"), legacySession);
  assert.equal(storage.getItem("legacy-session"), null);
});

test("auth session storage rejects a mismatched storage identity and clears only the session on sign-out", async () => {
  const storage = new MemoryStorage();
  const sessionStorage = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "encrypted-session",
  });
  await sessionStorage.initialize(passphrase);
  await sessionStorage.setItem("auth-key", "session");

  const envelope = JSON.parse(storage.getItem("encrypted-session"));
  envelope.recordId = "other-auth-key";
  storage.setItem("encrypted-session", JSON.stringify(envelope));
  await assert.rejects(
    sessionStorage.getItem("auth-key"),
    /identity does not match/,
  );

  await sessionStorage.removeItem("auth-key");
  assert.equal(storage.getItem("encrypted-session"), null);
  assert.notEqual(storage.getItem("vault"), null);
});

test("reset drops the key and deletes only auth-session material", async () => {
  const storage = new MemoryStorage();
  storage.setItem("device-id", "preserved-device");
  storage.setItem("legacy-session", "legacy");
  const sessionStorage = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "encrypted-session",
    legacySessionKey: "legacy-session",
  });
  await sessionStorage.initialize(passphrase);
  await sessionStorage.setItem("auth-key", "session");

  sessionStorage.reset();
  assert.equal(sessionStorage.isUnlocked, false);
  assert.equal(sessionStorage.hasVault, false);
  assert.equal(storage.getItem("encrypted-session"), null);
  assert.equal(storage.getItem("legacy-session"), null);
  assert.equal(storage.getItem("device-id"), "preserved-device");
});

test("business snapshots are authenticated to tenant, branch, and device", async () => {
  const { descriptor: scopedDescriptor, vault: scopedVault } =
    await createVault(passphrase, scope);
  const businessScope = {
    tenantId: "tenant-1",
    branchId: "branch-1",
    deviceId: "device-1",
  };
  const envelope = await encryptScopedRecord(
    scopedVault,
    businessScope,
    "inventory-snapshot",
    "current",
    { secret: "branch-private-data" },
  );
  const reopenedVault = await unlockVault(
    passphrase,
    scopedDescriptor,
    scope,
  );

  assert.deepEqual(
    await decryptScopedRecord(reopenedVault, envelope, businessScope),
    { secret: "branch-private-data" },
  );
  await assert.rejects(
    decryptScopedRecord(
      reopenedVault,
      envelope,
      { ...businessScope, branchId: "branch-2" },
    ),
    /different tenant, branch, or device/,
  );
  await assert.rejects(
    encryptScopedRecord(
      scopedVault,
      { ...businessScope, deviceId: "device-2" },
      "inventory-snapshot",
      "current",
      {},
    ),
    /different device/,
  );
});

test("encrypted offline store clears records by branch and device scope", async () => {
  const memoryStorage = new MemoryStorage();
  const sessionVault = new EncryptedSessionStorage({
    storage: memoryStorage,
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const backend = new MemoryRecordBackend();
  const offlineStore = new EncryptedOfflineStore({
    vault: sessionVault,
    backend,
  });
  const branchA = {
    tenantId: "tenant-1",
    branchId: "branch-1",
    deviceId: "device-1",
  };
  const branchB = { ...branchA, branchId: "branch-2" };

  await offlineStore.put(
    branchA,
    "inventory-snapshot",
    "current",
    [{ productId: "p1", quantity: 5 }],
  );
  await offlineStore.put(
    branchB,
    "inventory-snapshot",
    "current",
    [{ productId: "p2", quantity: 8 }],
  );

  const storedRows = await backend.list();
  assert.equal(JSON.stringify(storedRows).includes('"quantity":5'), false);
  assert.deepEqual(
    await offlineStore.get(branchA, "inventory-snapshot", "current"),
    [{ productId: "p1", quantity: 5 }],
  );
  assert.equal((await offlineStore.list(branchA, "inventory-snapshot")).length, 1);
  await offlineStore.clearScope(branchA);
  assert.equal(await offlineStore.get(branchA, "inventory-snapshot", "current"), null);
  assert.deepEqual(
    await offlineStore.get(branchB, "inventory-snapshot", "current"),
    [{ productId: "p2", quantity: 8 }],
  );
  await backend.put({
    key: "foreign-device-record",
    scopeKey: "foreign-scope",
    tenantId: "tenant-2",
    branchId: "branch-3",
    deviceId: "device-2",
    recordType: "inventory-snapshot",
    recordId: "current",
    envelope: {},
  });
  await offlineStore.clearDevice("device-1");
  assert.deepEqual(
    (await backend.list()).map((stored) => stored.deviceId),
    ["device-2"],
  );
});

test("stock outbox assigns durable ordered sequences and syncs idempotent events", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const backend = new MemoryRecordBackend();
  const offlineStore = new EncryptedOfflineStore({
    vault: sessionVault,
    backend,
  });
  let lockTail = Promise.resolve();
  const lockManager = {
    request: (_name, callback) => {
      const result = lockTail.then(callback);
      lockTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
  const outbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 4,
    lockManager,
  });

  const [first, second] = await Promise.all([
    outbox.enqueue({
      productId: "product-1",
      quantityDelta: 24,
      reason: "receipt",
      unitSold: "Case",
      unitFactor: 12,
      unitQty: 2,
    }),
    outbox.enqueue({
      productId: "product-1",
      quantityDelta: -1,
      reason: "correction",
    }),
  ]);
  assert.equal(first.deviceSequence, 5);
  assert.equal(second.deviceSequence, 6);
  assert.equal(backend.putManyCalls, 2);
  assert.equal(backend.lastBatch.length, 2);

  const sent = [];
  const result = await outbox.synchronize(
    {
      async rpc(name, parameters) {
        sent.push({ name, parameters });
        return {
          data: { status: "accepted", event_id: parameters.p_event_id },
          error: null,
        };
      },
    },
    () => true,
  );
  assert.equal(result.synced, 2);
  assert.equal((await outbox.list()).length, 0);
  assert.deepEqual(
    (await outbox.listHistory()).map(({ status }) => status),
    ["synced", "synced"],
  );
  assert.deepEqual(
    sent.map(({ parameters }) => parameters.p_device_sequence),
    [5, 6],
  );
  assert.equal(sent[0].name, "sync_stock_adjustment_units");
  assert.equal(sent[0].parameters.p_quantity_delta_base, 24);
  assert.equal(sent[0].parameters.p_unit_sold, "Case");
  assert.equal(sent[0].parameters.p_unit_factor, 12);
  assert.equal(sent[0].parameters.p_unit_qty, 2);
  assert.equal(sent[1].name, "sync_stock_adjustment");

  const nextOutbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 6,
    lockManager,
  });
  const third = await nextOutbox.enqueue({
    productId: "product-1",
    quantityDelta: 1,
    reason: "receipt",
  });
  assert.equal(third.deviceSequence, 7);
});

test("stock outbox retains and blocks after a recorded server conflict", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const offlineStore = new EncryptedOfflineStore({
    vault: sessionVault,
    backend: new MemoryRecordBackend(),
  });
  const outbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });
  const queued = await outbox.enqueue({
    productId: "product-1",
    quantityDelta: 1,
    reason: "receipt",
  });

  const result = await outbox.synchronize(
    {
      async rpc() {
        return {
          data: {
            status: "conflict",
            conflict_id: "conflict-1",
            conflict_type: "device_sequence_reused",
          },
          error: null,
        };
      },
    },
    () => true,
  );
  assert.equal(result.conflict.eventId, queued.eventId);
  assert.equal((await outbox.list())[0].status, "conflict");
  await assert.rejects(
    outbox.enqueue({
      productId: "product-1",
      quantityDelta: 1,
      reason: "receipt",
    }),
    /Resolve stock sync conflict/,
  );
});

test("stock outbox keeps the same event after RPC failure for idempotent retry", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const offlineStore = new EncryptedOfflineStore({
    vault: sessionVault,
    backend: new MemoryRecordBackend(),
  });
  const outbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });
  const queued = await outbox.enqueue({
    productId: "product-1",
    quantityDelta: 1,
    reason: "receipt",
  });

  await assert.rejects(
    outbox.synchronize(
      {
        async rpc() {
          return {
            data: null,
            error: { message: "temporary transport failure" },
          };
        },
      },
      () => true,
    ),
    /temporary transport failure/,
  );
  assert.deepEqual(
    (await outbox.list()).map((event) => event.eventId),
    [queued.eventId],
  );

  const retriedEventIds = [];
  const result = await outbox.synchronize(
    {
      async rpc(_name, parameters) {
        retriedEventIds.push(parameters.p_event_id);
        return {
          data: { status: "accepted", event_id: parameters.p_event_id },
          error: null,
        };
      },
    },
    () => true,
  );
  assert.equal(result.synced, 1);
  assert.deepEqual(retriedEventIds, [queued.eventId]);
  assert.deepEqual(await outbox.list(), []);
  const [history] = await outbox.listHistory();
  assert.equal(history.status, "synced");
  assert.equal(history.eventId, queued.eventId);
});

test("stock conflict resolution audits and re-sequences a replacement batch", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const offlineStore = new EncryptedOfflineStore({
    vault: sessionVault,
    backend: new MemoryRecordBackend(),
  });
  const outbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 6,
    lockManager: { request: (_name, callback) => callback() },
  });
  const [conflicted, later] = await Promise.all([
    outbox.enqueue({
      productId: "product-1",
      quantityDelta: 1,
      reason: "receipt",
    }),
    outbox.enqueue({
      productId: "product-2",
      quantityDelta: -1,
      reason: "correction",
    }),
  ]);
  const conflictResult = await outbox.synchronize(
    {
      async rpc() {
        return {
          data: {
            status: "conflict",
            event_id: conflicted.eventId,
            conflict_id: "conflict-1",
            conflict_type: "device_sequence_reused",
          },
          error: null,
        };
      },
    },
    () => true,
  );
  assert.equal(conflictResult.conflict.eventId, conflicted.eventId);

  const resolutions = [];
  const resolved = await outbox.resolveConflict(
    {
      async rpc(name, parameters) {
        resolutions.push({ name, parameters });
        return {
          data: {
            status: "resolved",
            conflict_id: parameters.p_conflict_id,
            resolution: parameters.p_resolution,
            replacement_event_id: parameters.p_replacement_event_id,
          },
          error: null,
        };
      },
    },
    conflicted.eventId,
    "requeued",
    8,
  );
  assert.equal(resolutions[0].name, "resolve_stock_sync_conflict");
  assert.equal(resolved.replacement.deviceSequence, 9);
  assert.notEqual(resolved.replacement.eventId, conflicted.eventId);
  assert.deepEqual(
    (await outbox.list()).map(({ eventId, deviceSequence }) => ({
      eventId,
      deviceSequence,
    })),
    [
      { eventId: resolved.replacement.eventId, deviceSequence: 9 },
      { eventId: later.eventId, deviceSequence: 10 },
    ],
  );
  assert.equal((await outbox.listHistory())[0].status, "requeued");
});

test("discarding a stock conflict is retained in encrypted history", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const outbox = new StockAdjustmentOutbox({
    store: new EncryptedOfflineStore({
      vault: sessionVault,
      backend: new MemoryRecordBackend(),
    }),
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });
  const event = await outbox.enqueue({
    productId: "product-1",
    quantityDelta: -1,
    reason: "correction",
  });
  await outbox.synchronize(
    {
      async rpc() {
        return {
          data: {
            status: "conflict",
            conflict_id: "conflict-discard",
            conflict_type: "event_id_reused",
          },
          error: null,
        };
      },
    },
    () => true,
  );
  const result = await outbox.resolveConflict(
    {
      async rpc(_name, parameters) {
        return {
          data: {
            status: "resolved",
            conflict_id: parameters.p_conflict_id,
          },
          error: null,
        };
      },
    },
    event.eventId,
    "discarded",
    0,
  );
  assert.equal(result.replacement, null);
  assert.deepEqual(await outbox.list(), []);
  const [history] = await outbox.listHistory();
  assert.equal(history.status, "discarded");
  assert.equal(history.eventId, event.eventId);
});

test("conflict resolution retries reuse the same audited replacement id", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const outbox = new StockAdjustmentOutbox({
    store: new EncryptedOfflineStore({
      vault: sessionVault,
      backend: new MemoryRecordBackend(),
    }),
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 2,
    lockManager: { request: (_name, callback) => callback() },
  });
  const event = await outbox.enqueue({
    productId: "product-1",
    quantityDelta: 1,
    reason: "receipt",
  });
  await outbox.synchronize(
    {
      async rpc() {
        return {
          data: {
            status: "conflict",
            conflict_id: "conflict-retry",
            conflict_type: "device_sequence_reused",
          },
          error: null,
        };
      },
    },
    () => true,
  );

  await assert.rejects(
    outbox.resolveConflict(
      {
        async rpc() {
          return {
            data: null,
            error: { message: "temporary connection failure" },
          };
        },
      },
      event.eventId,
      "requeued",
      4,
    ),
    /temporary connection failure/,
  );
  const [unresolved] = await outbox.list();
  const replacementEventId =
    unresolved.resolutionIntent.replacementEventId;

  const resolved = await outbox.resolveConflict(
    {
      async rpc(_name, parameters) {
        assert.equal(
          parameters.p_replacement_event_id,
          replacementEventId,
        );
        return {
          data: {
            status: "resolved",
            conflict_id: parameters.p_conflict_id,
          },
          error: null,
        };
      },
    },
    event.eventId,
    "requeued",
    99,
  );
  assert.equal(resolved.replacement.eventId, replacementEventId);
  assert.equal(resolved.replacement.deviceSequence, 5);
});

test("revoked-device recovery confirms accepted work and moves only unapplied events", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const offlineStore = new EncryptedOfflineStore({
    vault: sessionVault,
    backend: new MemoryRecordBackend(),
  });
  const lockManager = { request: (_name, callback) => callback() };
  const oldOutbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "revoked-device",
    lastServerSequence: 2,
    lockManager,
  });
  const accepted = await oldOutbox.enqueue({
    productId: "product-1",
    quantityDelta: 2,
    reason: "receipt",
  });
  const unapplied = await oldOutbox.enqueue({
    productId: "product-2",
    quantityDelta: -1,
    reason: "correction",
  });

  const result = await oldOutbox.recoverRevokedDevice({
    async registerReplacement() {
      return {
        deviceId: "replacement-device",
        deviceKey: "replacement-key",
        lastSequence: 0,
        status: "active",
      };
    },
    async lookupApplied(events) {
      assert.deepEqual(events.map(({ eventId }) => eventId), [
        accepted.eventId,
        unapplied.eventId,
      ]);
      return [
        {
          event_id: accepted.eventId,
          tenant_id: accepted.tenantId,
          branch_id: accepted.branchId,
          device_id: accepted.deviceId,
          device_sequence: accepted.deviceSequence,
          product_id: accepted.productId,
          quantity_delta: accepted.quantityDelta,
          reason: accepted.reason,
        },
      ];
    },
  });

  assert.equal(result.acknowledged, 1);
  assert.equal(result.moved, 1);
  const replacementOutbox = new StockAdjustmentOutbox({
    store: offlineStore,
    scope,
    deviceId: "replacement-device",
    lastServerSequence: 0,
    lockManager,
  });
  assert.deepEqual(
    (await replacementOutbox.list()).map(
      ({ eventId, deviceId, deviceSequence }) => ({
        eventId,
        deviceId,
        deviceSequence,
      }),
    ),
    [
      {
        eventId: unapplied.eventId,
        deviceId: "replacement-device",
        deviceSequence: 1,
      },
    ],
  );
  const recoveredHistory = await replacementOutbox.listHistory();
  assert.deepEqual(
    recoveredHistory.map(({ eventId, status }) => ({ eventId, status })),
    [
      { eventId: accepted.eventId, status: "synced" },
      { eventId: unapplied.eventId, status: "requeued" },
    ],
  );
  const repeatedRecovery = await oldOutbox.recoverRevokedDevice({
    async registerReplacement() {
      return result.registration;
    },
    async lookupApplied() {
      assert.fail("A completed recovery must not repeat the receipt lookup.");
    },
  });
  assert.equal(repeatedRecovery.moved, 1);
  assert.equal(repeatedRecovery.acknowledged, 0);

  const syncedIds = [];
  const syncResult = await replacementOutbox.synchronize(
    {
      async rpc(_name, parameters) {
        syncedIds.push(parameters.p_event_id);
        return {
          data: { status: "accepted", event_id: parameters.p_event_id },
          error: null,
        };
      },
    },
    () => true,
  );
  assert.equal(syncResult.synced, 1);
  assert.deepEqual(syncedIds, [unapplied.eventId]);
});

test("revoked-device recovery refuses unresolved conflicts without changing the queue", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const outbox = new StockAdjustmentOutbox({
    store: new EncryptedOfflineStore({
      vault: sessionVault,
      backend: new MemoryRecordBackend(),
    }),
    scope,
    deviceId: "revoked-device",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });
  const event = await outbox.enqueue({
    productId: "product-1",
    quantityDelta: 1,
    reason: "receipt",
  });
  await outbox.synchronize(
    {
      async rpc() {
        return {
          data: {
            status: "conflict",
            conflict_id: "recovery-conflict",
            conflict_type: "device_sequence_reused",
          },
          error: null,
        };
      },
    },
    () => true,
  );

  await assert.rejects(
    outbox.recoverRevokedDevice({
      async registerReplacement() {
        assert.fail("A replacement device must not be registered yet.");
      },
      async lookupApplied() {
        assert.fail("Conflicted events must not be reconciled as pending.");
      },
    }),
    /Resolve or discard every conflict/,
  );
  assert.equal((await outbox.list())[0].eventId, event.eventId);
  assert.equal((await outbox.list())[0].status, "conflict");
});

test("revoked-device recovery preserves queued events when a server receipt mismatches", async () => {
  const sessionVault = new EncryptedSessionStorage({
    storage: new MemoryStorage(),
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await sessionVault.initialize(passphrase);
  const outbox = new StockAdjustmentOutbox({
    store: new EncryptedOfflineStore({
      vault: sessionVault,
      backend: new MemoryRecordBackend(),
    }),
    scope,
    deviceId: "revoked-device",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });
  const event = await outbox.enqueue({
    productId: "product-1",
    quantityDelta: 2,
    reason: "receipt",
  });

  await assert.rejects(
    outbox.recoverRevokedDevice({
      async registerReplacement() {
        return {
          deviceId: "replacement-device",
          deviceKey: "replacement-key",
          lastSequence: 0,
          status: "active",
        };
      },
      async lookupApplied() {
        return [
          {
            event_id: event.eventId,
            tenant_id: event.tenantId,
            branch_id: event.branchId,
            device_id: event.deviceId,
            device_sequence: event.deviceSequence,
            product_id: event.productId,
            quantity_delta: 99,
            reason: event.reason,
          },
        ];
      },
    }),
    /does not match the queued adjustment/,
  );
  assert.deepEqual(
    (await outbox.list()).map(({ eventId, deviceId, deviceSequence }) => ({
      eventId,
      deviceId,
      deviceSequence,
    })),
    [
      {
        eventId: event.eventId,
        deviceId: "revoked-device",
        deviceSequence: 1,
      },
    ],
  );
});

test("aged encrypted queue survives a simulated restart and stays syncable offline", async () => {
  const storage = new MemoryStorage();
  const backend = new MemoryRecordBackend();
  const firstSession = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await firstSession.initialize(passphrase);
  await firstSession.setItem("auth-key", JSON.stringify({ access_token: "session" }));
  const firstStore = new EncryptedOfflineStore({
    vault: firstSession,
    backend,
  });
  const firstOutbox = new StockAdjustmentOutbox({
    store: firstStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });
  const queued = await firstOutbox.enqueue({
    productId: "product-1",
    quantityDelta: 3,
    reason: "receipt",
  });
  const agedEvent = {
    ...queued,
    createdAt: new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString(),
  };
  await firstStore.put(
    scope,
    "stock-adjustment-outbox",
    queued.eventId,
    agedEvent,
  );

  firstSession.lock();
  const reopenedSession = new EncryptedSessionStorage({
    storage,
    scope,
    descriptorKey: "vault",
    sessionKey: "session",
  });
  await reopenedSession.unlock(passphrase);
  const reopenedStore = new EncryptedOfflineStore({
    vault: reopenedSession,
    backend,
  });
  const reopenedOutbox = new StockAdjustmentOutbox({
    store: reopenedStore,
    scope,
    deviceId: "server-device-1",
    lastServerSequence: 0,
    lockManager: { request: (_name, callback) => callback() },
  });

  assert.ok(Date.now() - Date.parse(agedEvent.createdAt) >= 72 * 60 * 60 * 1000);
  assert.equal(
    await reopenedSession.getItem("auth-key"),
    JSON.stringify({ access_token: "session" }),
  );
  const offlineResult = await reopenedOutbox.synchronize(
    { async rpc() { assert.fail("Offline recovery must not call the server."); } },
    () => false,
  );
  assert.equal(offlineResult.offline, true);
  assert.equal((await reopenedOutbox.list())[0].eventId, queued.eventId);

  const syncedIds = [];
  const onlineResult = await reopenedOutbox.synchronize(
    {
      async rpc(_name, parameters) {
        syncedIds.push(parameters.p_event_id);
        return {
          data: { status: "accepted", event_id: parameters.p_event_id },
          error: null,
        };
      },
    },
    () => true,
  );
  assert.equal(onlineResult.synced, 1);
  assert.deepEqual(syncedIds, [queued.eventId]);
  assert.equal((await reopenedOutbox.list()).length, 0);
});
