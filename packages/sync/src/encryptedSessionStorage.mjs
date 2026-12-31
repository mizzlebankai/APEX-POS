import {
  createVault,
  decryptRecord,
  decryptScopedRecord,
  encryptRecord,
  encryptScopedRecord,
  unlockVault,
} from "./encryptedVault.mjs";

export class EncryptedSessionStorage {
  constructor({
    storage,
    scope,
    descriptorKey,
    sessionKey,
    legacySessionKey,
  }) {
    if (
      !storage ||
      typeof storage.getItem !== "function" ||
      typeof storage.setItem !== "function" ||
      typeof storage.removeItem !== "function"
    ) {
      throw new TypeError("A browser-compatible key-value storage is required.");
    }
    if (
      typeof descriptorKey !== "string" ||
      descriptorKey.length === 0 ||
      typeof sessionKey !== "string" ||
      sessionKey.length === 0
    ) {
      throw new TypeError("Encrypted session storage keys are required.");
    }

    this.storage = storage;
    this.scope = scope;
    this.descriptorKey = descriptorKey;
    this.sessionKey = sessionKey;
    this.legacySessionKey = legacySessionKey;
    this.vault = null;
  }

  get isUnlocked() {
    return this.vault !== null;
  }

  get hasVault() {
    return this.storage.getItem(this.descriptorKey) !== null;
  }

  get deviceId() {
    return this.scope.deviceId;
  }

  async initialize(passphrase) {
    if (this.hasVault) {
      throw new Error("An encrypted session vault already exists on this device.");
    }

    const { descriptor, vault } = await createVault(passphrase, this.scope);
    this.storage.setItem(this.descriptorKey, JSON.stringify(descriptor));
    this.vault = vault;
  }

  async unlock(passphrase) {
    this.vault = null;
    const serializedDescriptor = this.storage.getItem(this.descriptorKey);
    if (serializedDescriptor === null) {
      throw new Error("No encrypted session vault exists on this device.");
    }

    let descriptor;
    try {
      descriptor = JSON.parse(serializedDescriptor);
    } catch (error) {
      throw new Error("Encrypted session metadata is malformed.", { cause: error });
    }

    this.vault = await unlockVault(passphrase, descriptor, this.scope);
  }

  lock() {
    this.vault = null;
  }

  reset() {
    this.lock();
    this.storage.removeItem(this.descriptorKey);
    this.storage.removeItem(this.sessionKey);
    if (this.legacySessionKey) {
      this.storage.removeItem(this.legacySessionKey);
    }
  }

  async getItem(key) {
    const vault = this.requireUnlockedVault();
    const serializedEnvelope = this.storage.getItem(this.sessionKey);

    if (serializedEnvelope !== null) {
      let envelope;
      try {
        envelope = JSON.parse(serializedEnvelope);
      } catch (error) {
        throw new Error("Encrypted auth session is malformed.", { cause: error });
      }
      if (
        envelope?.recordType !== "supabase-auth-session" ||
        envelope.recordId !== key
      ) {
        throw new TypeError("Encrypted auth session identity does not match.");
      }
      const value = await decryptRecord(vault, envelope);
      if (typeof value !== "string") {
        throw new TypeError("Encrypted auth session must contain a string.");
      }
      if (this.legacySessionKey) {
        this.storage.removeItem(this.legacySessionKey);
      }
      return value;
    }

    if (!this.legacySessionKey) {
      return null;
    }

    const legacyValue = this.storage.getItem(this.legacySessionKey);
    if (legacyValue === null) {
      return null;
    }

    await this.setItem(key, legacyValue);
    this.storage.removeItem(this.legacySessionKey);
    return legacyValue;
  }

  async setItem(key, value) {
    if (typeof key !== "string" || typeof value !== "string") {
      throw new TypeError("Supabase auth storage keys and values must be strings.");
    }

    const envelope = await encryptRecord(
      this.requireUnlockedVault(),
      "supabase-auth-session",
      key,
      value,
    );
    this.storage.setItem(this.sessionKey, JSON.stringify(envelope));
  }

  async removeItem() {
    this.requireUnlockedVault();
    this.storage.removeItem(this.sessionKey);
    if (this.legacySessionKey) {
      this.storage.removeItem(this.legacySessionKey);
    }
  }

  async sealBusinessRecord(scope, recordType, recordId, value) {
    return encryptScopedRecord(
      this.requireUnlockedVault(),
      scope,
      recordType,
      recordId,
      value,
    );
  }

  async openBusinessRecord(scope, envelope) {
    return decryptScopedRecord(
      this.requireUnlockedVault(),
      envelope,
      scope,
    );
  }

  requireUnlockedVault() {
    if (!this.vault) {
      throw new Error("Unlock the local session vault before accessing auth storage.");
    }
    return this.vault;
  }
}
