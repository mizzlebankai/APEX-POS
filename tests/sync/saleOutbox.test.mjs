import test from "node:test";
import assert from "node:assert/strict";
import { SaleOutbox } from "../../packages/sync/src/saleOutbox.mjs";

class MemoryStore {
  constructor() {
    this.records = new Map();
  }

  key(scope, recordType, recordId) {
    return JSON.stringify([scope.tenantId, scope.branchId, scope.deviceId, recordType, recordId]);
  }

  async put(scope, recordType, recordId, value) {
    this.records.set(this.key(scope, recordType, recordId), value);
  }

  async putMany(entries) {
    for (const entry of entries) {
      await this.put(
        entry.scope,
        entry.recordType,
        entry.recordId,
        entry.value,
      );
    }
  }

  async get(scope, recordType, recordId) {
    return this.records.get(this.key(scope, recordType, recordId)) ?? null;
  }

  async list(scope, recordType) {
    return [...this.records.entries()]
      .filter(([key]) => key.includes(`"${recordType}"`))
      .map(([key, value]) => ({
        recordId: key,
        value,
      }));
  }

  async delete(scope, recordType, recordId) {
    this.records.delete(this.key(scope, recordType, recordId));
  }
}

const lockManager = {
  async request(_name, callback) {
    return callback();
  },
};

test("encrypted sale outbox preserves and removes an idempotent sale", async () => {
  const store = new MemoryStore();
  const scope = {
    tenantId: "11111111-1111-4111-8111-111111111111",
    branchId: "22222222-2222-4222-8222-222222222222",
    deviceId: "33333333-3333-4333-8333-333333333333",
  };
  const outbox = new SaleOutbox({ store, scope, lockManager });
  const sale = await outbox.enqueue({
    saleId: "44444444-4444-4444-8444-444444444444",
    tenantId: scope.tenantId,
    branchId: scope.branchId,
    currencyCode: "GHS",
    lines: [{ product_id: "55555555-5555-4555-8555-555555555555", quantity: "2.000" }],
    payments: [{ method: "cash", amount: "12.5000" }],
  });

  assert.equal(sale.lastError, null);
  assert.equal((await outbox.load()).length, 1);
  await outbox.markError(sale.saleId, "temporary network failure");
  assert.equal((await outbox.load())[0].attemptCount, 1);
  assert.equal(await outbox.remove(sale.saleId), true);
  assert.equal((await outbox.load()).length, 0);
});

test("sale outbox rejects malformed sale lines", async () => {
  const outbox = new SaleOutbox({
    store: new MemoryStore(),
    scope: {
      tenantId: "tenant",
      branchId: "branch",
      deviceId: "device",
    },
    lockManager,
  });

  await assert.rejects(
    () =>
      outbox.enqueue({
        saleId: "sale",
        tenantId: "tenant",
        branchId: "branch",
        currencyCode: "GHS",
        lines: [],
        payments: [{ method: "cash", amount: "10.0000" }],
      }),
    /malformed/,
  );
});
