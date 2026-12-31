import assert from "node:assert/strict";
import test from "node:test";
import {
  createMtnMomoClient,
  normalizeGhanaMsisdn,
} from "../../apps/api/src/payments/mtnMomo.mjs";

const referenceId = "8d0a3df4-936d-42b3-8a6d-1b0cb1ac09d2";

function makeClient(fetchImpl, options = {}) {
  return createMtnMomoClient({
    env: {
      MTN_MOMO_API_KEY: "test-api-key",
      MTN_MOMO_API_USER: "test-api-user",
      MTN_MOMO_ENVIRONMENT: "sandbox",
      MTN_MOMO_SUBSCRIPTION_KEY: "test-subscription-key",
    },
    fetchImpl,
    ...options,
  });
}

test("normalizes Ghana phone numbers to the MTN MSISDN form", () => {
  assert.equal(normalizeGhanaMsisdn("024 123 4567"), "233241234567");
  assert.equal(normalizeGhanaMsisdn("+233 24-123-4567"), "233241234567");
  assert.throws(() => normalizeGhanaMsisdn("12345"), /Ghana mobile number/);
});

test("requests payment in GHS and polls status with the same reference id", async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/collection/token/")) {
      return Response.json({ access_token: "opaque-access-token", expires_in: 3600 });
    }
    if (options.method === "POST") {
      return new Response(null, { status: 202 });
    }
    return Response.json({
      amount: "18.50",
      currency: "GHS",
      externalId: "sale-123",
      status: "SUCCESSFUL",
    });
  });

  const accepted = await client.requestToPay({
    amount: "18.50",
    externalId: "sale-123",
    msisdn: "0241234567",
    referenceId,
  });
  assert.deepEqual(accepted, { referenceId, status: "PENDING" });

  const status = await client.getPaymentStatus(referenceId);
  assert.deepEqual(status, {
    amount: "18.50",
    currency: "GHS",
    externalId: "sale-123",
    referenceId,
    status: "SUCCESSFUL",
  });
  assert.equal(calls.length, 3, "The access token should be reused.");

  const paymentRequest = calls[1];
  assert.equal(
    paymentRequest.url,
    "https://sandbox.momodeveloper.mtn.com/collection/v1_0/requesttopay",
  );
  assert.equal(paymentRequest.options.headers["X-Target-Environment"], "sandbox");
  assert.equal(paymentRequest.options.headers["X-Reference-Id"], referenceId);
  assert.deepEqual(JSON.parse(paymentRequest.options.body), {
    amount: "18.50",
    currency: "GHS",
    externalId: "sale-123",
    payer: { partyIdType: "MSISDN", partyId: "233241234567" },
    payerMessage: "APEX POS payment",
    payeeNote: "APEX POS sale",
  });
  assert.equal(
    calls[2].url,
    `https://sandbox.momodeveloper.mtn.com/collection/v1_0/requesttopay/${referenceId}`,
  );
});

test("uses the Ghana production environment only when explicitly configured", async () => {
  const calls = [];
  const client = createMtnMomoClient({
    env: {
      MTN_MOMO_API_KEY: "api-key",
      MTN_MOMO_API_USER: "api-user",
      MTN_MOMO_ENVIRONMENT: "production",
      MTN_MOMO_SUBSCRIPTION_KEY: "subscription",
    },
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith("/collection/token/")) {
        return Response.json({ access_token: "token", expires_in: 3600 });
      }
      return new Response(null, { status: 503 });
    },
  });

  await client.getPaymentStatus(referenceId).catch((error) => {
    assert.match(error.message, /payment-status request failed with HTTP 503/);
  });
  assert.equal(
    calls[0],
    "https://proxy.momoapi.mtn.com/collection/token/",
  );
  assert.equal(
    calls[1],
    `https://proxy.momoapi.mtn.com/collection/v1_0/requesttopay/${referenceId}`,
  );
});

test("rejects invalid payment inputs before making a provider request", async () => {
  let callCount = 0;
  const client = makeClient(async () => {
    callCount += 1;
    return Response.json({ access_token: "token", expires_in: 3600 });
  });

  await assert.rejects(
    client.requestToPay({
      amount: "1.005",
      externalId: "sale-123",
      msisdn: "0241234567",
      referenceId,
    }),
    /at most two decimals/,
  );
  await assert.rejects(
    client.requestToPay({
      amount: "1.00",
      externalId: "sale-123",
      msisdn: "123",
      referenceId,
    }),
    /Ghana mobile number/,
  );
  await assert.rejects(
    client.requestToPay({
      amount: "1.00",
      externalId: "sale-123",
      msisdn: "0241234567",
      referenceId: "not-a-uuid",
    }),
    /UUID reference id/,
  );
  assert.equal(callCount, 0);
});

test("provider errors do not expose response bodies", async () => {
  const client = makeClient(async () => {
    return new Response("secret provider details", { status: 401 });
  });

  await assert.rejects(
    client.getPaymentStatus(referenceId),
    (error) => {
      assert.match(error.message, /HTTP 401/);
      assert.doesNotMatch(error.message, /secret provider details/);
      return true;
    },
  );
});

test("requires provider credentials and a supported environment", () => {
  assert.throws(
    () =>
      createMtnMomoClient({
        env: {},
        fetchImpl: async () => Response.json({}),
      }),
    /MTN_MOMO_API_KEY is required/,
  );
  assert.throws(
    () =>
      createMtnMomoClient({
        env: {
          MTN_MOMO_API_KEY: "key",
          MTN_MOMO_API_USER: "user",
          MTN_MOMO_ENVIRONMENT: "unknown",
          MTN_MOMO_SUBSCRIPTION_KEY: "subscription",
        },
        fetchImpl: async () => Response.json({}),
      }),
    /must be sandbox or production/,
  );
});
