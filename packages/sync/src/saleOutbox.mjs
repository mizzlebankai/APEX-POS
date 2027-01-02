const OUTBOX_RECORD_TYPE = "sale-outbox";
const HISTORY_RECORD_TYPE = "sale-sync-history";
const MAX_HISTORY_RECORDS = 50;

/**
 * @typedef {{ product_id: string, quantity: string, selling_unit_id?: string }} SaleLine
 */

/**
 * @typedef {{
 *   saleId: string,
 *   tenantId: string,
 *   branchId: string,
 *   currencyCode: string,
 *   lines: SaleLine[],
 *   payments: { method: "cash", amount: string }[],
 *   createdAt: string,
 *   attemptCount?: number,
 *   lastError?: string | null
 * }} SaleOutboxEntry
 */

/**
 * @typedef {Omit<SaleOutboxEntry, "createdAt" | "attemptCount" | "lastError"> & {
 *   createdAt?: string
 * }} SaleOutboxInput
 */

/**
 * @param {any} value
 * @returns {SaleOutboxEntry}
 */
function parseSale(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.saleId !== "string" ||
    typeof value.tenantId !== "string" ||
    typeof value.branchId !== "string" ||
    typeof value.currencyCode !== "string" ||
    !Array.isArray(value.lines) ||
    !Array.isArray(value.payments) ||
    typeof value.createdAt !== "string"
  ) {
    throw new TypeError("Encrypted offline sale entry is malformed.");
  }
  if (
    value.lines.length < 1 ||
    value.lines.length > 100 ||
    value.lines.some(
      (line) =>
        !line ||
        typeof line.product_id !== "string" ||
        typeof line.quantity !== "string" ||
        (line.selling_unit_id !== undefined &&
          (typeof line.selling_unit_id !== "string" ||
            line.selling_unit_id.length === 0 ||
            !/^[1-9][0-9]*$/.test(line.quantity))),
    ) ||
    value.payments.length < 1 ||
    value.payments.length > 10 ||
    value.payments.some(
      (payment) =>
        !payment ||
        payment.method !== "cash" ||
        typeof payment.amount !== "string",
    )
  ) {
    throw new TypeError("Encrypted offline sale lines or payments are malformed.");
  }
  return {
    ...value,
    attemptCount:
      Number.isSafeInteger(value.attemptCount) && value.attemptCount >= 0
        ? value.attemptCount
        : 0,
    lastError:
      typeof value.lastError === "string" || value.lastError === null
        ? value.lastError
        : null,
  };
}

function outboxLockName(scope) {
  return `apex-pos:sale-outbox:${JSON.stringify([
    scope.tenantId,
    scope.branchId,
    scope.deviceId,
  ])}`;
}

export class SaleOutbox {
  constructor({ store, scope, lockManager }) {
    if (!store || typeof store.putMany !== "function") {
      throw new TypeError("An encrypted offline store is required.");
    }
    this.store = store;
    this.scope = scope;
    this.lockManager = lockManager;
    this.lockName = outboxLockName(scope);
  }

  withLock(callback) {
    if (!this.lockManager || typeof this.lockManager.request !== "function") {
      throw new Error(
        "Cross-tab locking is required before offline sales can be queued or synced.",
      );
    }
    return this.lockManager.request(this.lockName, callback);
  }

  /** @returns {Promise<SaleOutboxEntry[]>} */
  async load() {
    const records = await this.store.list(this.scope, OUTBOX_RECORD_TYPE);
    return records
      .map(({ value }) => parseSale(value))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** @param {SaleOutboxInput} sale */
  async enqueue(sale) {
    const entry = parseSale({
      ...sale,
      attemptCount: 0,
      lastError: null,
      createdAt: sale.createdAt ?? new Date().toISOString(),
    });
    return this.withLock(async () => {
      await this.store.put(
        this.scope,
        OUTBOX_RECORD_TYPE,
        entry.saleId,
        entry,
      );
      return entry;
    });
  }

  async markError(saleId, errorMessage) {
    return this.withLock(async () => {
      const current = await this.store.get(
        this.scope,
        OUTBOX_RECORD_TYPE,
        saleId,
      );
      if (current === null) return null;
      const sale = parseSale(current);
      const updated = {
        ...sale,
        attemptCount: sale.attemptCount + 1,
        lastError: errorMessage,
      };
      await this.store.put(
        this.scope,
        OUTBOX_RECORD_TYPE,
        saleId,
        updated,
      );
      return updated;
    });
  }

  async remove(saleId) {
    return this.withLock(async () => {
      const sale = await this.store.get(
        this.scope,
        OUTBOX_RECORD_TYPE,
        saleId,
      );
      if (sale === null) return false;
      await this.store.delete(
        this.scope,
        OUTBOX_RECORD_TYPE,
        saleId,
      );
      await this.store.put(
        this.scope,
        HISTORY_RECORD_TYPE,
        saleId,
        {
          historyId: crypto.randomUUID(),
          saleId,
          tenantId: this.scope.tenantId,
          branchId: this.scope.branchId,
          status: "synced",
          occurredAt: new Date().toISOString(),
        },
      );
      const history = await this.store.list(this.scope, HISTORY_RECORD_TYPE);
      if (history.length > MAX_HISTORY_RECORDS) {
        const oldest = history
          .map(({ recordId, value }) => ({ recordId, value }))
          .sort((a, b) =>
            String(a.value?.occurredAt ?? "").localeCompare(
              String(b.value?.occurredAt ?? ""),
            ),
          )
          .slice(0, history.length - MAX_HISTORY_RECORDS);
        await Promise.all(
          oldest.map((entry) =>
            this.store.delete(
              this.scope,
              HISTORY_RECORD_TYPE,
              entry.recordId,
            ),
          ),
        );
      }
      return true;
    });
  }
}
