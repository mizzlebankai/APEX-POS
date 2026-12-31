const VAULT_VERSION = 1;
const KDF_NAME = "PBKDF2-SHA-256";
const KDF_ITERATIONS = 600_000;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const MIN_PASSPHRASE_LENGTH = 16;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function cryptoApi() {
  const crypto = globalThis.crypto;
  if (!crypto?.subtle || !crypto.getRandomValues) {
    throw new Error("Web Crypto is required for the local data vault.");
  }
  return crypto;
}

function validatePassphrase(passphrase) {
  if (
    typeof passphrase !== "string" ||
    Array.from(passphrase).length < MIN_PASSPHRASE_LENGTH ||
    passphrase.trim().length === 0
  ) {
    throw new RangeError(
      `Use a non-empty offline passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`,
    );
  }
}

function normalizeScope(scope) {
  if (!scope || typeof scope !== "object") {
    throw new TypeError("Vault scope is required.");
  }

  const normalized = {};
  for (const field of ["tenantId", "branchId", "deviceId"]) {
    const value = scope[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new TypeError(`Vault scope requires ${field}.`);
    }
    normalized[field] = value.trim();
  }
  return Object.freeze(normalized);
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value, expectedLength, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError(`${label} is malformed.`);
  }

  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (expectedLength !== undefined && bytes.length !== expectedLength) {
    throw new TypeError(`${label} has an invalid length.`);
  }
  return bytes;
}

function additionalData(purpose, scope, recordType, recordId) {
  return encoder.encode(
    JSON.stringify([
      "apex-pos",
      purpose,
      VAULT_VERSION,
      scope.tenantId,
      scope.branchId,
      scope.deviceId,
      recordType ?? null,
      recordId ?? null,
    ]),
  );
}

function scopedRecordAdditionalData(
  vaultScope,
  recordScope,
  recordType,
  recordId,
) {
  return encoder.encode(
    JSON.stringify([
      "apex-pos",
      "scoped-record",
      VAULT_VERSION,
      vaultScope.tenantId,
      vaultScope.branchId,
      vaultScope.deviceId,
      recordScope.tenantId,
      recordScope.branchId,
      recordScope.deviceId,
      recordType,
      recordId,
    ]),
  );
}

function validateRecordIdentity(recordType, recordId) {
  if (typeof recordType !== "string" || recordType.trim().length === 0) {
    throw new TypeError("Record type is required.");
  }
  if (typeof recordId !== "string" || recordId.trim().length === 0) {
    throw new TypeError("Record id is required.");
  }
  return { recordType: recordType.trim(), recordId: recordId.trim() };
}

async function deriveWrappingKey(passphrase, salt) {
  const crypto = cryptoApi();
  const passphraseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: KDF_ITERATIONS,
      hash: "SHA-256",
    },
    passphraseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function assertDescriptor(descriptor, expectedScope) {
  if (
    !descriptor ||
    descriptor.version !== VAULT_VERSION ||
    descriptor.kdf !== KDF_NAME ||
    descriptor.iterations !== KDF_ITERATIONS
  ) {
    throw new TypeError("Unsupported or malformed local vault metadata.");
  }

  const scope = normalizeScope(descriptor.scope);
  if (
    scope.tenantId !== expectedScope.tenantId ||
    scope.branchId !== expectedScope.branchId ||
    scope.deviceId !== expectedScope.deviceId
  ) {
    throw new Error("Local vault belongs to a different tenant, branch, or device.");
  }

  return {
    scope,
    salt: base64UrlToBytes(descriptor.salt, SALT_BYTES, "Vault salt"),
    wrappingIv: base64UrlToBytes(
      descriptor.wrappingIv,
      IV_BYTES,
      "Vault wrapping IV",
    ),
    wrappedKey: base64UrlToBytes(
      descriptor.wrappedKey,
      KEY_BYTES + 16,
      "Wrapped vault key",
    ),
  };
}

async function importContentKey(rawKey) {
  return cryptoApi().subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function createVault(passphrase, scopeInput) {
  validatePassphrase(passphrase);
  const scope = normalizeScope(scopeInput);
  const crypto = cryptoApi();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const wrappingIv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const rawKey = crypto.getRandomValues(new Uint8Array(KEY_BYTES));

  try {
    const wrappingKey = await deriveWrappingKey(passphrase, salt);
    const wrappedKey = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: wrappingIv,
        additionalData: additionalData("vault-key", scope),
      },
      wrappingKey,
      rawKey,
    );
    const key = await importContentKey(rawKey);

    return {
      descriptor: {
        version: VAULT_VERSION,
        kdf: KDF_NAME,
        iterations: KDF_ITERATIONS,
        scope,
        salt: bytesToBase64Url(salt),
        wrappingIv: bytesToBase64Url(wrappingIv),
        wrappedKey: bytesToBase64Url(new Uint8Array(wrappedKey)),
      },
      vault: Object.freeze({ version: VAULT_VERSION, scope, key }),
    };
  } finally {
    rawKey.fill(0);
  }
}

export async function unlockVault(passphrase, descriptorInput, scopeInput) {
  validatePassphrase(passphrase);
  const expectedScope = normalizeScope(scopeInput);
  const { scope, salt, wrappingIv, wrappedKey } = assertDescriptor(
    descriptorInput,
    expectedScope,
  );
  const wrappingKey = await deriveWrappingKey(passphrase, salt);
  let rawKey;

  try {
    rawKey = new Uint8Array(
      await cryptoApi().subtle.decrypt(
        {
          name: "AES-GCM",
          iv: wrappingIv,
          additionalData: additionalData("vault-key", scope),
        },
        wrappingKey,
        wrappedKey,
      ),
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "OperationError") {
      throw new Error(
        "Unable to unlock the local vault: the passphrase is incorrect or the vault metadata was changed.",
        { cause: error },
      );
    }
    throw error;
  }

  try {
    const key = await importContentKey(rawKey);
    return Object.freeze({ version: VAULT_VERSION, scope, key });
  } finally {
    rawKey.fill(0);
  }
}

export async function encryptRecord(vault, recordType, recordId, value) {
  if (!vault || vault.version !== VAULT_VERSION || !vault.key) {
    throw new TypeError("An unlocked local vault is required.");
  }
  const identity = validateRecordIdentity(recordType, recordId);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("Vault records must be JSON-serializable values.");
  }

  const crypto = cryptoApi();
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: additionalData(
        "record",
        vault.scope,
        identity.recordType,
        identity.recordId,
      ),
    },
    vault.key,
    encoder.encode(serialized),
  );

  return {
    version: VAULT_VERSION,
    ...identity,
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
  };
}

export async function decryptRecord(vault, envelope) {
  if (!vault || vault.version !== VAULT_VERSION || !vault.key) {
    throw new TypeError("An unlocked local vault is required.");
  }
  if (!envelope || envelope.version !== VAULT_VERSION) {
    throw new TypeError("Unsupported or malformed encrypted record.");
  }

  const identity = validateRecordIdentity(
    envelope.recordType,
    envelope.recordId,
  );
  const iv = base64UrlToBytes(envelope.iv, IV_BYTES, "Record IV");
  const ciphertext = base64UrlToBytes(envelope.ciphertext, undefined, "Ciphertext");
  if (ciphertext.length < 16) {
    throw new TypeError("Ciphertext is too short to contain an authentication tag.");
  }

  const plaintext = await cryptoApi().subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: additionalData(
        "record",
        vault.scope,
        identity.recordType,
        identity.recordId,
      ),
    },
    vault.key,
    ciphertext,
  );
  return JSON.parse(decoder.decode(plaintext));
}

export async function encryptScopedRecord(
  vault,
  scopeInput,
  recordType,
  recordId,
  value,
) {
  if (!vault || vault.version !== VAULT_VERSION || !vault.key) {
    throw new TypeError("An unlocked local vault is required.");
  }
  const scope = normalizeScope(scopeInput);
  if (scope.deviceId !== vault.scope.deviceId) {
    throw new Error("Local record belongs to a different device.");
  }
  const identity = validateRecordIdentity(recordType, recordId);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("Vault records must be JSON-serializable values.");
  }

  const crypto = cryptoApi();
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: scopedRecordAdditionalData(
        vault.scope,
        scope,
        identity.recordType,
        identity.recordId,
      ),
    },
    vault.key,
    encoder.encode(serialized),
  );

  return {
    version: VAULT_VERSION,
    ...identity,
    scope,
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
  };
}

export async function decryptScopedRecord(vault, envelope, scopeInput) {
  if (!vault || vault.version !== VAULT_VERSION || !vault.key) {
    throw new TypeError("An unlocked local vault is required.");
  }
  if (!envelope || envelope.version !== VAULT_VERSION) {
    throw new TypeError("Unsupported or malformed encrypted record.");
  }

  const expectedScope = normalizeScope(scopeInput);
  const recordScope = normalizeScope(envelope.scope);
  if (
    recordScope.tenantId !== expectedScope.tenantId ||
    recordScope.branchId !== expectedScope.branchId ||
    recordScope.deviceId !== expectedScope.deviceId ||
    recordScope.deviceId !== vault.scope.deviceId
  ) {
    throw new Error("Local record belongs to a different tenant, branch, or device.");
  }
  const identity = validateRecordIdentity(
    envelope.recordType,
    envelope.recordId,
  );
  const iv = base64UrlToBytes(envelope.iv, IV_BYTES, "Record IV");
  const ciphertext = base64UrlToBytes(envelope.ciphertext, undefined, "Ciphertext");
  if (ciphertext.length < 16) {
    throw new TypeError("Ciphertext is too short to contain an authentication tag.");
  }

  const plaintext = await cryptoApi().subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: scopedRecordAdditionalData(
        vault.scope,
        recordScope,
        identity.recordType,
        identity.recordId,
      ),
    },
    vault.key,
    ciphertext,
  );
  return JSON.parse(decoder.decode(plaintext));
}
