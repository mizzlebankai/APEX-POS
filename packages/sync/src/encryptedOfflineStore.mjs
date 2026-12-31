const DATABASE_NAME = "apex-pos-offline-v1";
const DATABASE_VERSION = 1;
const OBJECT_STORE = "records";

function scopeKey(scope) {
  return JSON.stringify([scope.tenantId, scope.branchId, scope.deviceId]);
}

function recordKey(scope, recordType, recordId) {
  return JSON.stringify([
    scope.tenantId,
    scope.branchId,
    scope.deviceId,
    recordType,
    recordId,
  ]);
}

function transactionResult(transaction, request) {
  return new Promise((resolve, reject) => {
    let result;
    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Offline storage transaction aborted."));
  });
}

function transactionComplete(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Offline storage transaction aborted."));
  });
}

export class IndexedDbRecordBackend {
  constructor(databaseName = DATABASE_NAME) {
    this.databaseName = databaseName;
    this.databasePromise = null;
  }

  open() {
    if (!globalThis.indexedDB) {
      return Promise.reject(new Error("IndexedDB is unavailable in this browser."));
    }
    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open(
          this.databaseName,
          DATABASE_VERSION,
        );
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(OBJECT_STORE)) {
            database.createObjectStore(OBJECT_STORE, { keyPath: "key" });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () =>
          reject(new Error("Offline storage upgrade is blocked by another tab."));
      });
    }
    return this.databasePromise;
  }

  async put(record) {
    await this.putMany([record]);
  }

  async putMany(records) {
    await this.applyBatch({ puts: records, deletes: [] });
  }

  async applyBatch({ puts, deletes }) {
    const database = await this.open();
    const transaction = database.transaction(OBJECT_STORE, "readwrite");
    const store = transaction.objectStore(OBJECT_STORE);
    for (const record of puts) {
      store.put(record);
    }
    for (const key of deletes) {
      store.delete(key);
    }
    await transactionComplete(transaction);
  }

  async get(key) {
    const database = await this.open();
    const transaction = database.transaction(OBJECT_STORE, "readonly");
    const request = transaction.objectStore(OBJECT_STORE).get(key);
    return transactionResult(transaction, request);
  }

  async list() {
    const database = await this.open();
    const transaction = database.transaction(OBJECT_STORE, "readonly");
    const request = transaction.objectStore(OBJECT_STORE).getAll();
    return transactionResult(transaction, request);
  }

  async delete(key) {
    const database = await this.open();
    const transaction = database.transaction(OBJECT_STORE, "readwrite");
    const request = transaction.objectStore(OBJECT_STORE).delete(key);
    await transactionResult(transaction, request);
  }

  async clearScope(targetScopeKey) {
    await this.clearMatching((record) => record.scopeKey === targetScopeKey);
  }

  async clearDevice(deviceId) {
    if (typeof deviceId !== "string" || deviceId.length === 0) {
      throw new TypeError("A local device id is required to clear offline data.");
    }
    await this.clearMatching((record) => record.deviceId === deviceId);
  }

  async clearMatching(matches) {
    const database = await this.open();
    const transaction = database.transaction(OBJECT_STORE, "readwrite");
    const store = transaction.objectStore(OBJECT_STORE);
    const request = store.getAll();

    await new Promise((resolve, reject) => {
      request.onsuccess = () => {
        for (const record of request.result) {
          if (matches(record)) {
            store.delete(record.key);
          }
        }
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Offline storage clear aborted."));
    });
  }
}

export class EncryptedOfflineStore {
  constructor({ vault, backend = new IndexedDbRecordBackend() }) {
    if (!vault || typeof vault.sealBusinessRecord !== "function") {
      throw new TypeError("A local vault is required.");
    }
    if (
      !backend ||
      typeof backend.get !== "function" ||
      typeof backend.put !== "function" ||
      typeof backend.putMany !== "function" ||
      typeof backend.applyBatch !== "function" ||
      typeof backend.list !== "function" ||
      typeof backend.delete !== "function" ||
      typeof backend.clearScope !== "function" ||
      typeof backend.clearDevice !== "function"
    ) {
      throw new TypeError("An offline record backend is required.");
    }
    this.vault = vault;
    this.backend = backend;
  }

  async put(scope, recordType, recordId, value) {
    await this.putMany([{ scope, recordType, recordId, value }]);
  }

  async putMany(items) {
    const records = await Promise.all(
      items.map(async ({ scope, recordType, recordId, value }) => ({
        key: recordKey(scope, recordType, recordId),
        scopeKey: scopeKey(scope),
        tenantId: scope.tenantId,
        branchId: scope.branchId,
        deviceId: scope.deviceId,
        recordType,
        recordId,
        envelope: await this.vault.sealBusinessRecord(
          scope,
          recordType,
          recordId,
          value,
        ),
      })),
    );
    await this.backend.applyBatch({ puts: records, deletes: [] });
  }

  async applyBatch({ puts = [], deletes = [] }) {
    const records = await Promise.all(
      puts.map(async ({ scope, recordType, recordId, value }) => ({
        key: recordKey(scope, recordType, recordId),
        scopeKey: scopeKey(scope),
        tenantId: scope.tenantId,
        branchId: scope.branchId,
        deviceId: scope.deviceId,
        recordType,
        recordId,
        envelope: await this.vault.sealBusinessRecord(
          scope,
          recordType,
          recordId,
          value,
        ),
      })),
    );
    const keys = deletes.map(({ scope, recordType, recordId }) =>
      recordKey(scope, recordType, recordId),
    );
    await this.backend.applyBatch({ puts: records, deletes: keys });
  }

  async get(scope, recordType, recordId) {
    const record = await this.backend.get(recordKey(scope, recordType, recordId));
    if (!record) {
      return null;
    }
    return this.vault.openBusinessRecord(scope, record.envelope);
  }

  async list(scope, recordType) {
    const records = await this.backend.list();
    const scopeId = scopeKey(scope);
    return Promise.all(
      records
        .filter(
          (record) =>
            record.scopeKey === scopeId && record.recordType === recordType,
        )
        .map(async (record) => ({
          id: record.recordId,
          value: await this.vault.openBusinessRecord(scope, record.envelope),
        })),
    );
  }

  async delete(scope, recordType, recordId) {
    await this.applyBatch({
      deletes: [{ scope, recordType, recordId }],
    });
  }

  async clearScope(scope) {
    await this.backend.clearScope(scopeKey(scope));
  }

  async clearDevice(deviceId) {
    if (typeof this.backend.clearDevice !== "function") {
      throw new TypeError("The offline record backend cannot clear device data.");
    }
    await this.backend.clearDevice(deviceId);
  }
}
