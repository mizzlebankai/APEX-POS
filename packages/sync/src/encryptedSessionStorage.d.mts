import type { VaultScope } from "./encryptedVault.mjs";
import type { ScopedEncryptedRecord } from "./encryptedVault.mjs";

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface EncryptedSessionStorageOptions {
  storage: KeyValueStorage;
  scope: VaultScope;
  descriptorKey: string;
  sessionKey: string;
  legacySessionKey?: string;
}

export class EncryptedSessionStorage {
  constructor(options: EncryptedSessionStorageOptions);
  readonly isUnlocked: boolean;
  readonly hasVault: boolean;
  readonly deviceId: string;
  initialize(passphrase: string): Promise<void>;
  unlock(passphrase: string): Promise<void>;
  lock(): void;
  reset(): void;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  sealBusinessRecord(
    scope: VaultScope,
    recordType: string,
    recordId: string,
    value: unknown,
  ): Promise<ScopedEncryptedRecord>;
  openBusinessRecord(
    scope: VaultScope,
    envelope: ScopedEncryptedRecord,
  ): Promise<unknown>;
}
