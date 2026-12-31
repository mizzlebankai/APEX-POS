const ENVIRONMENTS = {
  sandbox: {
    baseUrl: "https://sandbox.momodeveloper.mtn.com",
    targetEnvironment: "sandbox",
  },
  production: {
    baseUrl: "https://proxy.momoapi.mtn.com",
    targetEnvironment: "mtnghana",
  },
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredValue(value, name) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${name} is required.`);
  }
  return value.trim();
}

function parseJson(response, operation) {
  return response.json().catch(() => {
    throw new Error(`MTN MoMo ${operation} returned invalid JSON.`);
  });
}

function encodeBasicCredentials(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function createMtnMomoClient({
  env = {},
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = 15_000,
} = {}) {
  const environment = env.MTN_MOMO_ENVIRONMENT ?? "sandbox";
  const endpoint = ENVIRONMENTS[environment];
  if (!endpoint) {
    throw new Error("MTN_MOMO_ENVIRONMENT must be sandbox or production.");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A Fetch-compatible implementation is required.");
  }
  if (typeof now !== "function") {
    throw new TypeError("A clock function is required.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("The provider timeout must be a positive integer.");
  }

  return new MtnMomoClient({
    ...endpoint,
    apiKey: requiredValue(env.MTN_MOMO_API_KEY, "MTN_MOMO_API_KEY"),
    apiUser: requiredValue(env.MTN_MOMO_API_USER, "MTN_MOMO_API_USER"),
    subscriptionKey: requiredValue(
      env.MTN_MOMO_SUBSCRIPTION_KEY,
      "MTN_MOMO_SUBSCRIPTION_KEY",
    ),
    fetchImpl,
    now,
    timeoutMs,
  });
}

export function normalizeGhanaMsisdn(value) {
  if (typeof value !== "string") {
    throw new TypeError("A Ghana mobile number is required.");
  }

  const input = value.trim();
  if (!/^[+0-9 ()-]+$/.test(input)) {
    throw new Error("Enter a valid Ghana mobile number.");
  }

  let digits = input.replace(/[ ()-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("0") && digits.length === 10) {
    digits = `233${digits.slice(1)}`;
  }
  if (!/^233\d{9}$/.test(digits)) {
    throw new Error("Enter a Ghana mobile number starting with 0 or +233.");
  }
  return digits;
}

export class MtnMomoHttpError extends Error {
  constructor(operation, status) {
    super(`MTN MoMo ${operation} failed with HTTP ${status}.`);
    this.name = "MtnMomoHttpError";
    this.operation = operation;
    this.status = status;
  }
}

export class MtnMomoClient {
  constructor({
    apiKey,
    apiUser,
    baseUrl,
    fetchImpl,
    now,
    subscriptionKey,
    targetEnvironment,
    timeoutMs,
  }) {
    this.apiKey = apiKey;
    this.apiUser = apiUser;
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.subscriptionKey = subscriptionKey;
    this.targetEnvironment = targetEnvironment;
    this.timeoutMs = timeoutMs;
    this.cachedToken = null;
    this.pendingToken = null;
  }

  async requestToPay({
    amount,
    externalId,
    payerMessage = "APEX POS payment",
    payeeNote = "APEX POS sale",
    referenceId,
    msisdn,
  }) {
    if (typeof referenceId !== "string" || !UUID_PATTERN.test(referenceId)) {
      throw new Error("A UUID reference id is required for an MTN MoMo request.");
    }
    if (
      typeof externalId !== "string" ||
      externalId.trim().length === 0 ||
      externalId.length > 128
    ) {
      throw new Error("An external transaction id of at most 128 characters is required.");
    }
    if (
      typeof amount !== "string" ||
      !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount) ||
      Number(amount) <= 0
    ) {
      throw new Error("MTN Ghana payment amounts must be positive GHS values with at most two decimals.");
    }
    for (const [value, name] of [
      [payerMessage, "Payer message"],
      [payeeNote, "Payee note"],
    ]) {
      if (typeof value !== "string" || value.length > 160) {
        throw new Error(`${name} must be at most 160 characters.`);
      }
    }

    const payerId = normalizeGhanaMsisdn(msisdn);
    const token = await this.#getAccessToken();
    const response = await this.#fetch(
      `${this.baseUrl}/collection/v1_0/requesttopay`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Ocp-Apim-Subscription-Key": this.subscriptionKey,
          "X-Reference-Id": referenceId,
          "X-Target-Environment": this.targetEnvironment,
        },
        body: JSON.stringify({
          amount,
          currency: "GHS",
          externalId: externalId.trim(),
          payer: { partyIdType: "MSISDN", partyId: payerId },
          payerMessage,
          payeeNote,
        }),
      },
    );

    if (response.status !== 202) {
      throw new MtnMomoHttpError("request-to-pay", response.status);
    }
    return { referenceId, status: "PENDING" };
  }

  async getPaymentStatus(referenceId) {
    if (typeof referenceId !== "string" || !UUID_PATTERN.test(referenceId)) {
      throw new Error("A UUID reference id is required to check payment status.");
    }

    const token = await this.#getAccessToken();
    const response = await this.#fetch(
      `${this.baseUrl}/collection/v1_0/requesttopay/${encodeURIComponent(referenceId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Ocp-Apim-Subscription-Key": this.subscriptionKey,
          "X-Target-Environment": this.targetEnvironment,
        },
      },
    );
    if (!response.ok) {
      throw new MtnMomoHttpError("payment-status request", response.status);
    }

    const result = await parseJson(response, "payment status");
    if (
      !result ||
      typeof result !== "object" ||
      !["PENDING", "SUCCESSFUL", "FAILED"].includes(result.status) ||
      typeof result.externalId !== "string" ||
      typeof result.amount !== "string" ||
      result.currency !== "GHS"
    ) {
      throw new Error("MTN MoMo returned an invalid payment-status response.");
    }
    return {
      amount: result.amount,
      currency: result.currency,
      externalId: result.externalId,
      referenceId,
      status: result.status,
    };
  }

  async #getAccessToken() {
    if (this.cachedToken && this.now() < this.cachedToken.expiresAt) {
      return this.cachedToken.value;
    }
    if (this.pendingToken) return this.pendingToken;

    this.pendingToken = this.#requestAccessToken();
    try {
      return await this.pendingToken;
    } finally {
      this.pendingToken = null;
    }
  }

  async #requestAccessToken() {
    const credentials = encodeBasicCredentials(`${this.apiUser}:${this.apiKey}`);
    const response = await this.#fetch(`${this.baseUrl}/collection/token/`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Ocp-Apim-Subscription-Key": this.subscriptionKey,
      },
    });
    if (!response.ok) {
      throw new MtnMomoHttpError("token request", response.status);
    }

    const result = await parseJson(response, "token request");
    const expiresIn = Number(result?.expires_in);
    if (
      !result ||
      typeof result.access_token !== "string" ||
      result.access_token.length === 0 ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new Error("MTN MoMo returned an invalid access token.");
    }

    const safetyWindowMs = Math.min(30_000, expiresIn * 100);
    this.cachedToken = {
      value: result.access_token,
      expiresAt: this.now() + expiresIn * 1000 - safetyWindowMs,
    };
    return result.access_token;
  }

  async #fetch(url, options) {
    try {
      return await this.fetchImpl(url, {
        ...options,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new Error("Unable to reach the MTN MoMo API.", { cause: error });
    }
  }
}
