export interface VaultScope {
  tenantId: string;
  branchId: string;
  deviceId: string;
}

export interface VaultDescriptor {
  version: number;
  kdf: string;
  iterations: number;
  scope: VaultScope;
  salt: string;
  wrappingIv: string;
  wrappedKey: string;
}

export interface UnlockedVault {
  readonly version: number;
  readonly scope: VaultScope;
  readonly key: CryptoKey;
}

export interface EncryptedRecord {
  version: number;
  recordType: string;
  recordId: string;
  iv: string;
  ciphertext: string;
}

export function createVault(
  passphrase: string,
  scope: VaultScope,
): Promise<{ descriptor: VaultDescriptor; vault: UnlockedVault }>;

export function unlockVault(
  passphrase: string,
  descriptor: VaultDescriptor,
  scope: VaultScope,
): Promise<UnlockedVault>;

export function encryptRecord(
  vault: UnlockedVault,
  recordType: string,
  recordId: string,
  value: unknown,
): Promise<EncryptedRecord>;

export function decryptRecord(
  vault: UnlockedVault,
  envelope: EncryptedRecord,
): Promise<unknown>;

export interface ScopedEncryptedRecord extends EncryptedRecord {
  scope: VaultScope;
}

export function encryptScopedRecord(
  vault: UnlockedVault,
  scope: VaultScope,
  recordType: string,
  recordId: string,
  value: unknown,
): Promise<ScopedEncryptedRecord>;

export function decryptScopedRecord(
  vault: UnlockedVault,
  envelope: ScopedEncryptedRecord,
  scope: VaultScope,
): Promise<unknown>;
