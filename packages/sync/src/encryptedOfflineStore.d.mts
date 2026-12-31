import type {
  ScopedEncryptedRecord,
  VaultScope,
} from "./encryptedVault.mjs";
import type { EncryptedSessionStorage } from "./encryptedSessionStorage.mjs";

interface StoredRecord {
  key: string;
  scopeKey: string;
  tenantId: string;
  branchId: string;
  deviceId: string;
  recordType: string;
  recordId: string;
  envelope: ScopedEncryptedRecord;
}

export interface OfflineRecordBackend {
  put(record: StoredRecord): Promise<void>;
  putMany(records: StoredRecord[]): Promise<void>;
  applyBatch(input: { puts: StoredRecord[]; deletes: string[] }): Promise<void>;
  get(key: string): Promise<StoredRecord | undefined>;
  list(): Promise<StoredRecord[]>;
  delete(key: string): Promise<void>;
  clearScope(scopeKey: string): Promise<void>;
  clearDevice(deviceId: string): Promise<void>;
}

export class IndexedDbRecordBackend implements OfflineRecordBackend {
  constructor(databaseName?: string);
  open(): Promise<IDBDatabase>;
  put(record: StoredRecord): Promise<void>;
  putMany(records: StoredRecord[]): Promise<void>;
  applyBatch(input: { puts: StoredRecord[]; deletes: string[] }): Promise<void>;
  get(key: string): Promise<StoredRecord | undefined>;
  list(): Promise<StoredRecord[]>;
  delete(key: string): Promise<void>;
  clearScope(scopeKey: string): Promise<void>;
  clearDevice(deviceId: string): Promise<void>;
}

export class EncryptedOfflineStore {
  constructor(options: {
    vault: EncryptedSessionStorage;
    backend?: OfflineRecordBackend;
  });
  put(
    scope: VaultScope,
    recordType: string,
    recordId: string,
    value: unknown,
  ): Promise<void>;
  putMany(
    items: Array<{
      scope: VaultScope;
      recordType: string;
      recordId: string;
      value: unknown;
    }>,
  ): Promise<void>;
  applyBatch(input: {
    puts?: Array<{
      scope: VaultScope;
      recordType: string;
      recordId: string;
      value: unknown;
    }>;
    deletes?: Array<{
      scope: VaultScope;
      recordType: string;
      recordId: string;
    }>;
  }): Promise<void>;
  get(
    scope: VaultScope,
    recordType: string,
    recordId: string,
  ): Promise<unknown | null>;
  list(
    scope: VaultScope,
    recordType: string,
  ): Promise<Array<{ id: string; value: unknown }>>;
  delete(scope: VaultScope, recordType: string, recordId: string): Promise<void>;
  clearScope(scope: VaultScope): Promise<void>;
  clearDevice(deviceId: string): Promise<void>;
}
