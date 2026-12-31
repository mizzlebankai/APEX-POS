export type MtnMomoStatus = "PENDING" | "SUCCESSFUL" | "FAILED";

export type MtnMomoConfiguration = {
  apiKey: string;
  apiUser: string;
  baseUrl: string;
  subscriptionKey: string;
  targetEnvironment: string;
};

export type MtnMomoClientOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

export type MtnMomoRequest = {
  amount: string;
  externalId: string;
  payerMessage?: string;
  payeeNote?: string;
  referenceId: string;
  msisdn: string;
};

export type MtnMomoPaymentStatus = {
  amount: string;
  currency: "GHS";
  externalId: string;
  referenceId: string;
  status: MtnMomoStatus;
};

export class MtnMomoHttpError extends Error {
  operation: string;
  status: number;
}

export function createMtnMomoClient(
  options?: MtnMomoClientOptions,
): MtnMomoClient;
export function normalizeGhanaMsisdn(value: string): string;

export class MtnMomoClient {
  requestToPay(
    request: MtnMomoRequest,
  ): Promise<{ referenceId: string; status: "PENDING" }>;
  getPaymentStatus(referenceId: string): Promise<MtnMomoPaymentStatus>;
}
