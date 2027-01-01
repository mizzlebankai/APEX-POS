import type { SupabaseClient } from "@supabase/supabase-js";

export type DeviceRegistration = {
  deviceId: string;
  deviceKey: string;
  lastSequence: number;
  status: "active" | "revoked";
};

function formatDeviceQueryError(error: { code?: string; message: string }) {
  const message = error.message.toLowerCase();
  if (
    (error.code === "42703" || message.includes("does not exist")) &&
    message.includes("last_device_sequence")
  ) {
    return new Error(
      "The Supabase project is missing the stock synchronization schema. Apply migrations 20261231000003, 20261231000004, and 20261231000005 in order before using device sync.",
    );
  }
  return new Error(error.message);
}

function registrationStorageKey(
  userId: string,
  tenantId: string,
  branchId: string,
) {
  return `apex-pos:registered-device:${JSON.stringify([
    userId,
    tenantId,
    branchId,
  ])}`;
}

function recoveryStorageKey(
  userId: string,
  tenantId: string,
  branchId: string,
) {
  return `${registrationStorageKey(userId, tenantId, branchId)}:recovery`;
}

function parseRecoveryAttempt(value: string | null) {
  if (value === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error("Saved device recovery metadata is malformed.", {
      cause: error,
    });
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as Record<string, unknown>).recoveryKey !== "string" ||
    typeof (parsed as Record<string, unknown>).deviceKey !== "string"
  ) {
    throw new Error("Saved device recovery metadata is malformed.");
  }
  return parsed as { recoveryKey: string; deviceKey: string };
}

function parseRegistration(value: string | null): DeviceRegistration | null {
  if (value === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error("Saved device registration metadata is malformed.", {
      cause: error,
    });
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Saved device registration metadata is malformed.");
  }
  const candidate = parsed as Record<string, unknown>;
  if (
    typeof candidate.deviceId !== "string" ||
    typeof candidate.deviceKey !== "string" ||
    typeof candidate.lastSequence !== "number" ||
    !Number.isSafeInteger(candidate.lastSequence) ||
    candidate.lastSequence < 0 ||
    (candidate.status !== undefined &&
      candidate.status !== "active" &&
      candidate.status !== "revoked")
  ) {
    throw new Error("Saved device registration metadata is malformed.");
  }
  return {
    deviceId: candidate.deviceId,
    deviceKey: candidate.deviceKey,
    lastSequence: candidate.lastSequence,
    status: candidate.status === "revoked" ? "revoked" : "active",
  };
}

function saveRegistration(
  key: string,
  registration: DeviceRegistration,
) {
  window.localStorage.setItem(key, JSON.stringify(registration));
}

export function saveCachedDeviceRegistration(
  userId: string,
  tenantId: string,
  branchId: string,
  registration: DeviceRegistration,
) {
  const normalized = parseRegistration(JSON.stringify(registration));
  if (!normalized) {
    throw new Error("Replacement device registration is malformed.");
  }
  saveRegistration(
    registrationStorageKey(userId, tenantId, branchId),
    normalized,
  );
}

export function clearDeviceRecoveryAttempt(
  userId: string,
  tenantId: string,
  branchId: string,
) {
  window.localStorage.removeItem(recoveryStorageKey(userId, tenantId, branchId));
}

export function getCachedDeviceRegistration(
  userId: string,
  tenantId: string,
  branchId: string,
) {
  const key = registrationStorageKey(userId, tenantId, branchId);
  return parseRegistration(window.localStorage.getItem(key));
}

export async function createReplacementDevice(
  client: SupabaseClient,
  userId: string,
  tenantId: string,
  branchId: string,
  revokedDeviceId: string,
) {
  const key = registrationStorageKey(userId, tenantId, branchId);
  if (!navigator.locks) {
    throw new Error(
      "Cross-tab locking is unavailable; this browser cannot safely recover a sync device.",
    );
  }

  return navigator.locks.request(
    `apex-pos:device-registration:${key}`,
    async () => {
      const cached = parseRegistration(window.localStorage.getItem(key));
      if (cached && cached.deviceId !== revokedDeviceId) {
        const { data, error } = await client
          .from("devices")
          .select("id, status, last_device_sequence")
          .eq("tenant_id", tenantId)
          .eq("branch_id", branchId)
          .eq("user_id", userId)
          .eq("device_key", cached.deviceKey)
          .maybeSingle();
        if (error) throw formatDeviceQueryError(error);
        if (!data || data.id !== cached.deviceId || data.status !== "active") {
          throw new Error("The cached replacement device is not active.");
        }
        const lastSequence = Number(data.last_device_sequence);
        if (!Number.isSafeInteger(lastSequence) || lastSequence < 0) {
          throw new Error("Replacement device returned an invalid sync sequence.");
        }
        return { ...cached, lastSequence, status: "active" as const };
      }

      const { data: oldDevice, error: oldDeviceError } = await client
        .from("devices")
        .select("id, status")
        .eq("id", revokedDeviceId)
        .eq("tenant_id", tenantId)
        .eq("branch_id", branchId)
        .eq("user_id", userId)
        .maybeSingle();
      if (oldDeviceError) throw oldDeviceError;
      if (!oldDevice || oldDevice.id !== revokedDeviceId) {
        throw new Error("The original sync device is not available for recovery.");
      }
      if (oldDevice.status !== "revoked") {
        throw new Error("Only a revoked sync device can be recovered.");
      }

      const pendingKey = recoveryStorageKey(userId, tenantId, branchId);
      let attempt = parseRecoveryAttempt(
        window.localStorage.getItem(pendingKey),
      );
      if (!attempt) {
        attempt = {
          recoveryKey: crypto.randomUUID(),
          deviceKey: crypto.randomUUID(),
        };
        window.localStorage.setItem(pendingKey, JSON.stringify(attempt));
      }

      const { data: replacementId, error } = await client.rpc(
        "recover_revoked_device",
        {
          p_revoked_device_id: revokedDeviceId,
          p_recovery_key: attempt.recoveryKey,
          p_device_key: attempt.deviceKey,
          p_label: "APEX POS web client · recovered",
          p_platform: "web",
        },
      );
      if (error) throw formatDeviceQueryError(error);
      if (typeof replacementId !== "string") {
        throw new Error("Device recovery returned an invalid result.");
      }

      const { data, error: replacementError } = await client
        .from("devices")
        .select("id, status, last_device_sequence")
        .eq("id", replacementId)
        .eq("tenant_id", tenantId)
        .eq("branch_id", branchId)
        .eq("user_id", userId)
        .eq("device_key", attempt.deviceKey)
        .maybeSingle();
      if (replacementError) throw formatDeviceQueryError(replacementError);
      if (!data || data.id !== replacementId || data.status !== "active") {
        throw new Error("The recovered sync device is not active.");
      }
      const lastSequence = Number(data.last_device_sequence);
      if (!Number.isSafeInteger(lastSequence) || lastSequence < 0) {
        throw new Error("Replacement device returned an invalid sync sequence.");
      }
      return {
        deviceId: replacementId,
        deviceKey: attempt.deviceKey,
        lastSequence,
        status: "active" as const,
      };
    },
  );
}

export async function ensureRegisteredDevice(
  client: SupabaseClient,
  userId: string,
  tenantId: string,
  branchId: string,
) {
  const key = registrationStorageKey(userId, tenantId, branchId);
  if (!navigator.locks) {
    throw new Error(
      "Cross-tab locking is unavailable; this browser cannot safely register a sync device.",
    );
  }

  return navigator.locks.request(
    `apex-pos:device-registration:${key}`,
    async () => {
      let registration = parseRegistration(window.localStorage.getItem(key));

      if (registration) {
        const { data, error } = await client
          .from("devices")
          .select("id, status, last_device_sequence")
          .eq("tenant_id", tenantId)
          .eq("branch_id", branchId)
          .eq("user_id", userId)
          .eq("device_key", registration.deviceKey)
          .maybeSingle();
        if (error) {
          throw formatDeviceQueryError(error);
        }
        if (data && data.id === registration.deviceId) {
          const lastSequence = Number(data.last_device_sequence);
          if (!Number.isSafeInteger(lastSequence) || lastSequence < 0) {
            throw new Error("Registered device returned an invalid sync sequence.");
          }
          if (data.status !== "active" && data.status !== "revoked") {
            throw new Error("Registered device returned an invalid status.");
          }
          registration = {
            ...registration,
            lastSequence,
            status: data.status,
          };
          saveRegistration(key, registration);
          return registration;
        }
        throw new Error(
          "The saved sync device was not found. Its encrypted queue was preserved; do not register a replacement until it has been recovered.",
        );
      }

      const deviceKey = crypto.randomUUID();
      const { data: deviceId, error } = await client.rpc("register_device", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_device_key: deviceKey,
        p_label: "APEX POS web client",
        p_platform: "web",
      });
      if (error) {
        throw new Error(error.message);
      }
      if (typeof deviceId !== "string") {
        throw new Error("Device registration returned an invalid result.");
      }

      const createdRegistration = {
        deviceId,
        deviceKey,
        lastSequence: 0,
        status: "active" as const,
      };
      saveRegistration(key, createdRegistration);
      return createdRegistration;
    },
  );
}
