import type { EncryptedOfflineStore } from "./encryptedOfflineStore.mjs";
import type { VaultScope } from "./encryptedVault.mjs";

export interface StockAdjustmentOutboxEntry {
  eventId: string;
  deviceId: string;
  deviceSequence: number;
  tenantId: string;
  branchId: string;
  productId: string;
  quantityDelta: number;
  unitSold?: string;
  unitFactor?: number;
  unitQty?: number;
  reason: string;
  createdAt: string;
  status: "pending" | "conflict";
  conflictId?: string;
  conflictType?: string;
  attemptCount: number;
  lastAttemptAt?: string | null;
  lastError: string | null;
  resolutionIntent?: {
    resolution: "requeued" | "discarded";
    serverLastSequence: number;
    replacementEventId: string | null;
    createdAt: string;
  };
}

export interface StockAdjustmentSyncHistoryEntry
  extends Omit<StockAdjustmentOutboxEntry, "status"> {
  historyId: string;
  status: "synced" | "requeued" | "discarded";
  occurredAt: string;
  replacementEventId?: string | null;
}

export interface RecoveredDeviceRegistration {
  deviceId: string;
  deviceKey: string;
  lastSequence: number;
  status: "active";
}

export class StockAdjustmentOutbox {
  constructor(options: {
    store: EncryptedOfflineStore;
    scope: VaultScope;
    deviceId: string;
    lastServerSequence: number;
    lockManager?: {
      request<T>(name: string, callback: () => Promise<T>): Promise<T>;
    };
  });
  enqueue(adjustment: {
    productId: string;
    quantityDelta: number;
    reason: string;
    unitSold?: string;
    unitFactor?: number;
    unitQty?: number;
  }): Promise<StockAdjustmentOutboxEntry>;
  list(): Promise<StockAdjustmentOutboxEntry[]>;
  listHistory(): Promise<StockAdjustmentSyncHistoryEntry[]>;
  recoverRevokedDevice(options: {
    registerReplacement: () => Promise<RecoveredDeviceRegistration>;
    lookupApplied: (
      events: StockAdjustmentOutboxEntry[],
    ) => Promise<Array<Record<string, unknown>>>;
  }): Promise<{
    registration: RecoveredDeviceRegistration;
    moved: number;
    acknowledged: number;
  }>;
  synchronize(
    client: {
      rpc(
        name: string,
        parameters: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
    },
    isOnline?: () => boolean,
  ): Promise<{
    synced: number;
    offline: boolean;
    conflict: StockAdjustmentOutboxEntry | null;
  }>;
  resolveConflict(
    client: {
      rpc(
        name: string,
        parameters: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
    },
    eventId: string,
    resolution: "requeued" | "discarded",
    serverLastSequence: number,
  ): Promise<{
    resolution: "requeued" | "discarded";
    replacement: StockAdjustmentOutboxEntry | null;
  }>;
}
