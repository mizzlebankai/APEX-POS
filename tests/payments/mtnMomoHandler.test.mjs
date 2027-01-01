import assert from "node:assert/strict";
import test from "node:test";
import { createMtnMomoHandler } from "../../apps/api/src/payments/mtnMomoHandler.mjs";
import { MtnMomoHttpError } from "../../apps/api/src/payments/mtnMomo.mjs";

const saleId = "8d0a3df4-936d-42b3-8a6d-1b0cb1ac09d2";
const tenantId = "7c35f29b-f888-4c50-8b66-6f19b23dc28b";
const branchId = "5efca2e5-56ca-4dbd-af20-984db5f66ecf";
const referenceId = "c03cc4c7-3510-45e6-91c5-31c7e639e513";

function makeHandler({
  preparedPayment = {
    created: true,
    reference_id: referenceId,
    sale_id: saleId,
    amount: "5.00",
    currency_code: "GHS",
    status: "pending",
    request_state: "created",
  },
  storedPayment,
  providerStatus = {
    amount: "5.00",
    currency: "GHS",
    externalId: saleId,
    referenceId,
    status: "PENDING",
  },
  requestError,
  configurationError,
} = {}) {
  const calls = [];
  const authenticatedClient = {
    auth: {
      async getUser(token) {
        calls.push({ method: "auth.getUser", token });
        return {
          data: { user: token === "valid-token" ? { id: "user-1" } : null },
          error: token === "valid-token" ? null : new Error("Invalid token"),
        };
      },
    },
    async rpc(name, args) {
      calls.push({ method: name, args });
      if (name === "prepare_momo_payment") {
        return { data: preparedPayment, error: null };
      }
      if (name === "get_momo_payment") {
        return { data: storedPayment, error: null };
      }
      throw new Error(`Unexpected authenticated RPC: ${name}`);
    },
  };
  const serviceClient = {
    async rpc(name, args) {
      calls.push({ method: name, args });
      return { data: { sale_id: saleId, status: "successful" }, error: null };
    },
  };
  const paymentClient = {
    ensureConfigured() {
      if (configurationError) throw configurationError;
    },
    async requestToPay(request) {
      calls.push({ method: "requestToPay", request });
      if (requestError) throw requestError;
      return { referenceId, status: "PENDING" };
    },
    async getPaymentStatus(id) {
      calls.push({ method: "getPaymentStatus", id });
      return providerStatus;
    },
  };
  const handler = createMtnMomoHandler({
    createAuthenticatedClient(authorization) {
      calls.push({ method: "createAuthenticatedClient", authorization });
      return authenticatedClient;
    },
    serviceClient,
    paymentClient,
    logger: { error() {} },
  });
  return { handler, calls };
}

function post(body, token = "valid-token") {
  return new Request("https://example.test/functions/v1/mtn-momo", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("requires a valid bearer token before handling payment data", async () => {
  const { handler, calls } = makeHandler();
  const missing = await handler(
    new Request("https://example.test/functions/v1/mtn-momo", { method: "POST" }),
  );
  assert.equal(missing.status, 401);
  const invalid = await handler(post({ action: "start" }, "invalid-token"));
  assert.equal(invalid.status, 401);
  assert.equal(calls.some((call) => call.method === "prepare_momo_payment"), false);
});

test("does not reserve stock before MTN sandbox secrets are configured", async () => {
  const { handler, calls } = makeHandler({
    configurationError: new Error("missing MTN credentials"),
  });
  const response = await handler(
    post({
      action: "start",
      saleId,
      tenantId,
      branchId,
      lines: [{ product_id: "a-product", quantity: "2.000" }],
      msisdn: "0241234567",
    }),
  );
  assert.equal(response.status, 503);
  assert.equal(
    (await response.json()).error,
    "MTN sandbox credentials are not configured on the server.",
  );
  assert.equal(calls.some((call) => call.method === "prepare_momo_payment"), false);
});

test("prepares a stock-backed payment and sends a normalized MSISDN once", async () => {
  const { handler, calls } = makeHandler();
  const response = await handler(
    post({
      action: "start",
      saleId,
      tenantId,
      branchId,
      lines: [{ product_id: "a-product", quantity: "2.000" }],
      msisdn: "024 123 4567",
    }),
  );
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), {
    referenceId,
    saleId,
    amount: "5.00",
    currencyCode: "GHS",
    requestState: "accepted",
    status: "PENDING",
  });
  const request = calls.find((call) => call.method === "requestToPay");
  assert.deepEqual(request.request, {
    amount: "5.00",
    externalId: saleId,
    msisdn: "233241234567",
    referenceId,
  });
  assert.deepEqual(
    calls.find((call) => call.method === "record_momo_request_state").args,
    { p_reference_id: referenceId, p_request_state: "accepted" },
  );
});

test("recovers an interrupted initiation with the same provider reference", async () => {
  const { handler, calls } = makeHandler({
    preparedPayment: {
      created: false,
      reference_id: referenceId,
      sale_id: saleId,
      amount: "5.00",
      currency_code: "GHS",
      status: "pending",
      request_state: "created",
    },
  });
  const response = await handler(
    post({
      action: "start",
      saleId,
      tenantId,
      branchId,
      lines: [{ product_id: "a-product", quantity: "2.000" }],
      msisdn: "0241234567",
    }),
  );
  assert.equal(response.status, 202);
  assert.equal((await response.json()).referenceId, referenceId);
  assert.equal(calls.filter((call) => call.method === "requestToPay").length, 1);
  assert.equal(
    calls.find((call) => call.method === "requestToPay").request.referenceId,
    referenceId,
  );
});

test("retains uncertain provider requests for status reconciliation", async () => {
  const { handler, calls } = makeHandler({
    requestError: new Error("Network timed out"),
  });
  const response = await handler(
    post({
      action: "start",
      saleId,
      tenantId,
      branchId,
      lines: [{ product_id: "a-product", quantity: "2.000" }],
      msisdn: "0241234567",
    }),
  );
  assert.equal(response.status, 202);
  assert.equal((await response.json()).requestState, "unknown");
  assert.equal(
    calls.find((call) => call.method === "record_momo_request_state").args
      .p_request_state,
    "unknown",
  );
});

test("releases the reservation when MTN definitively rejects the request", async () => {
  const { handler, calls } = makeHandler({
    requestError: new MtnMomoHttpError("request-to-pay", 400),
  });
  const response = await handler(
    post({
      action: "start",
      saleId,
      tenantId,
      branchId,
      lines: [{ product_id: "a-product", quantity: "2.000" }],
      msisdn: "0241234567",
    }),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "FAILED");
  assert.deepEqual(
    calls.find((call) => call.method === "settle_momo_payment").args,
    {
      p_reference_id: referenceId,
      p_provider_status: "FAILED",
      p_provider_amount: "5.00",
      p_provider_currency: "GHS",
      p_provider_external_id: saleId,
    },
  );
});

test("settles only an exact successful provider status", async () => {
  const { handler, calls } = makeHandler({
    storedPayment: {
      reference_id: referenceId,
      sale_id: saleId,
      amount: "5.00",
      currency_code: "GHS",
      status: "pending",
      request_state: "accepted",
    },
    providerStatus: {
      amount: "5.0",
      currency: "GHS",
      externalId: saleId,
      referenceId,
      status: "SUCCESSFUL",
    },
  });
  const response = await handler(post({ action: "status", referenceId }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    referenceId,
    saleId,
    status: "SUCCESSFUL",
  });
  assert.deepEqual(
    calls.find((call) => call.method === "settle_momo_payment").args,
    {
      p_reference_id: referenceId,
      p_provider_status: "SUCCESSFUL",
      p_provider_amount: "5.0",
      p_provider_currency: "GHS",
      p_provider_external_id: saleId,
    },
  );
});

test("does not settle a provider response with a mismatched amount", async () => {
  const { handler, calls } = makeHandler({
    storedPayment: {
      reference_id: referenceId,
      sale_id: saleId,
      amount: "5.00",
      currency_code: "GHS",
      status: "pending",
      request_state: "accepted",
    },
    providerStatus: {
      amount: "50.00",
      currency: "GHS",
      externalId: saleId,
      referenceId,
      status: "SUCCESSFUL",
    },
  });
  const response = await handler(post({ action: "status", referenceId }));
  assert.equal(response.status, 500);
  assert.equal(calls.some((call) => call.method === "settle_momo_payment"), false);
});
