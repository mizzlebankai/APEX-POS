import { MtnMomoHttpError, normalizeGhanaMsisdn } from "./mtnMomo.mjs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 32 * 1024;
const CORS_HEADERS = {
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Origin": "*",
  "Content-Type": "application/json",
};

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: CORS_HEADERS,
  });
}

function validUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function minorUnits(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function databaseError(error) {
  const statusByCode = {
    "22023": 400,
    "23505": 409,
    "28000": 401,
    "42501": 403,
    P0002: 404,
  };
  const status = statusByCode[error?.code] ?? 500;
  return jsonResponse(status, {
    error: status === 500 ? "The payment operation could not be completed." : error.message,
  });
}

function requirePreparedPayment(data) {
  if (
    !data ||
    typeof data !== "object" ||
    !validUuid(data.reference_id) ||
    !validUuid(data.sale_id) ||
    minorUnits(data.amount) === null ||
    data.currency_code !== "GHS" ||
    !["pending", "successful", "failed"].includes(data.status) ||
    !["created", "accepted", "unknown"].includes(data.request_state) ||
    typeof data.created !== "boolean"
  ) {
    throw new Error("The payment service returned an invalid payment record.");
  }
  return data;
}

export function createMtnMomoHandler({
  createAuthenticatedClient,
  serviceClient,
  paymentClient,
  logger = console,
}) {
  if (typeof createAuthenticatedClient !== "function") {
    throw new TypeError("An authenticated Supabase client factory is required.");
  }
  if (!serviceClient || typeof serviceClient.rpc !== "function") {
    throw new TypeError("A privileged Supabase client is required.");
  }
  if (
    !paymentClient ||
    typeof paymentClient.requestToPay !== "function" ||
    typeof paymentClient.getPaymentStatus !== "function"
  ) {
    throw new TypeError("An MTN MoMo client is required.");
  }

  return async function handleMtnMomoRequest(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== "POST") {
      return jsonResponse(405, { error: "Use POST for payment operations." });
    }

    const authorization = request.headers.get("Authorization");
    const bearerMatch = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!bearerMatch) {
      return jsonResponse(401, { error: "Authentication is required." });
    }

    const authenticatedClient = createAuthenticatedClient(authorization);
    const {
      data: { user },
      error: authError,
    } = await authenticatedClient.auth.getUser(bearerMatch[1]);
    if (authError || !user) {
      return jsonResponse(401, { error: "A valid user session is required." });
    }

    try {
      paymentClient.ensureConfigured?.();
    } catch {
      return jsonResponse(503, {
        error: "MTN sandbox credentials are not configured on the server.",
      });
    }

    const contentLength = Number(request.headers.get("Content-Length") ?? 0);
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: "The payment request is too large." });
    }

    let body;
    try {
      const text = await request.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
        return jsonResponse(413, { error: "The payment request is too large." });
      }
      body = JSON.parse(text);
    } catch {
      return jsonResponse(400, { error: "A valid JSON request body is required." });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse(400, { error: "A payment operation is required." });
    }

    try {
      if (body.action === "start") {
        return await startPayment(body, authenticatedClient, serviceClient, paymentClient);
      }
      if (body.action === "status") {
        return await checkPayment(body, authenticatedClient, serviceClient, paymentClient);
      }
      return jsonResponse(400, { error: "Choose start or status as the payment action." });
    } catch (error) {
      logger.error("MTN MoMo handler failed.", error);
      return jsonResponse(500, {
        error: "The payment operation could not be completed. Check its status before retrying.",
      });
    }
  };
}

async function startPayment(body, authenticatedClient, serviceClient, paymentClient) {
  if (
    !validUuid(body.saleId) ||
    !validUuid(body.tenantId) ||
    !validUuid(body.branchId) ||
    !Array.isArray(body.lines)
  ) {
    return jsonResponse(400, { error: "A sale, business, branch, and cart are required." });
  }

  let msisdn;
  try {
    msisdn = normalizeGhanaMsisdn(body.msisdn);
  } catch (error) {
    return jsonResponse(400, { error: error.message });
  }

  const { data, error } = await authenticatedClient.rpc("prepare_momo_payment", {
    p_sale_id: body.saleId,
    p_tenant_id: body.tenantId,
    p_branch_id: body.branchId,
    p_lines: body.lines,
  });
  if (error) return databaseError(error);

  const payment = requirePreparedPayment(data);
  if (payment.status === "successful") {
    return jsonResponse(200, {
      referenceId: payment.reference_id,
      saleId: payment.sale_id,
      amount: payment.amount,
      currencyCode: payment.currency_code,
      status: "SUCCESSFUL",
    });
  }
  if (payment.status === "failed") {
    return jsonResponse(200, {
      referenceId: payment.reference_id,
      saleId: payment.sale_id,
      amount: payment.amount,
      currencyCode: payment.currency_code,
      status: "FAILED",
    });
  }

  let requestState = payment.request_state;
  if (payment.created || requestState === "created") {
    requestState = "accepted";
    try {
      await paymentClient.requestToPay({
        amount: payment.amount,
        externalId: payment.sale_id,
        msisdn,
        referenceId: payment.reference_id,
      });
    } catch (error) {
      if (
        error instanceof MtnMomoHttpError &&
        [400, 401, 403, 404, 422].includes(error.status)
      ) {
        const { error: rejectionError } = await serviceClient.rpc(
          "settle_momo_payment",
          {
            p_reference_id: payment.reference_id,
            p_provider_status: "FAILED",
            p_provider_amount: payment.amount,
            p_provider_currency: payment.currency_code,
            p_provider_external_id: payment.sale_id,
          },
        );
        if (rejectionError) {
          throw new Error("Unable to release stock after an MTN rejection.", {
            cause: rejectionError,
          });
        }
        return jsonResponse(200, {
          referenceId: payment.reference_id,
          saleId: payment.sale_id,
          status: "FAILED",
        });
      }
      requestState = "unknown";
    }
    const { error: stateError } = await serviceClient.rpc(
      "record_momo_request_state",
      {
        p_reference_id: payment.reference_id,
        p_request_state: requestState,
      },
    );
    if (stateError) {
      throw new Error("Unable to persist the MTN request state.", {
        cause: stateError,
      });
    }
  }

  return jsonResponse(202, {
    referenceId: payment.reference_id,
    saleId: payment.sale_id,
    amount: payment.amount,
    currencyCode: payment.currency_code,
    requestState,
    status: "PENDING",
  });
}

async function checkPayment(body, authenticatedClient, serviceClient, paymentClient) {
  if (!validUuid(body.referenceId)) {
    return jsonResponse(400, { error: "A valid payment reference is required." });
  }

  const { data, error } = await authenticatedClient.rpc("get_momo_payment", {
    p_reference_id: body.referenceId,
  });
  if (error) return databaseError(error);
  const payment = requirePreparedPayment({ ...data, created: false });

  if (payment.status === "successful" || payment.status === "failed") {
    return jsonResponse(200, {
      referenceId: payment.reference_id,
      saleId: payment.sale_id,
      status: payment.status === "successful" ? "SUCCESSFUL" : "FAILED",
    });
  }

  const providerStatus = await paymentClient.getPaymentStatus(payment.reference_id);
  if (providerStatus.referenceId !== payment.reference_id) {
    throw new Error("MTN payment reference did not match the pending payment.");
  }
  if (providerStatus.status === "PENDING") {
    return jsonResponse(200, {
      referenceId: payment.reference_id,
      saleId: payment.sale_id,
      status: "PENDING",
    });
  }

  if (
    providerStatus.currency !== payment.currency_code ||
    providerStatus.externalId !== payment.sale_id ||
    minorUnits(providerStatus.amount) === null ||
    minorUnits(providerStatus.amount) !== minorUnits(payment.amount)
  ) {
    throw new Error("MTN payment details did not match the pending sale.");
  }

  const { data: settlement, error: settlementError } = await serviceClient.rpc(
    "settle_momo_payment",
    {
      p_reference_id: payment.reference_id,
      p_provider_status: providerStatus.status,
      p_provider_amount: providerStatus.amount,
      p_provider_currency: providerStatus.currency,
      p_provider_external_id: providerStatus.externalId,
    },
  );
  if (settlementError) {
    throw new Error("Unable to settle the verified MTN payment.", {
      cause: settlementError,
    });
  }
  if (
    !settlement ||
    settlement.sale_id !== payment.sale_id ||
    !["successful", "failed"].includes(settlement.status)
  ) {
    throw new Error("The payment service returned an invalid settlement result.");
  }

  return jsonResponse(200, {
    referenceId: payment.reference_id,
    saleId: payment.sale_id,
    status: settlement.status === "successful" ? "SUCCESSFUL" : "FAILED",
  });
}
