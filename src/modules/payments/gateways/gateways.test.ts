import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMoniepointGateway } from "./moniepoint.js";
import { createPaystackGateway } from "./paystack.js";

function parseBody(options: RequestInit | undefined): unknown {
  if (typeof options?.body !== "string") throw new Error("expected a string request body");
  return JSON.parse(options.body) as unknown;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Paystack gateway", () => {
  it("initializes a hosted checkout using kobo", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: true,
          data: {
            authorization_url: "https://checkout.paystack.com/demo",
            access_code: "access-123",
            reference: "ref-123",
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const gateway = createPaystackGateway({
      baseUrl: "https://api.paystack.test",
      secretKey: "test-secret",
      webhookSecret: "hook-secret",
      defaultCurrency: "NGN",
    });

    const result = await gateway.initiate({
      reference: "ref-123",
      amount: 123.45,
      currency: "NGN",
      email: "payer@example.test",
      callbackUrl: "https://clinic.example.test/return",
    });

    expect(result).toMatchObject({
      providerTransactionId: "ref-123",
      authorizationUrl: "https://checkout.paystack.com/demo",
      accessCode: "access-123",
    });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.paystack.test/transaction/initialize");
    expect(parseBody(options)).toMatchObject({
      amount: 12345,
      currency: "NGN",
      reference: "ref-123",
      callback_url: "https://clinic.example.test/return",
    });
  });

  it("verifies the raw-body signature and parses a successful callback", () => {
    const gateway = createPaystackGateway({
      baseUrl: "https://api.paystack.test",
      secretKey: "test-secret",
      webhookSecret: "hook-secret",
      defaultCurrency: "NGN",
    });
    const rawBody = Buffer.from(
      '{"event":"charge.success","data":{"reference":"ref-123","id":17,"amount":12345,"currency":"NGN"}}',
    );
    const signature = createHmac("sha512", "hook-secret").update(rawBody).digest("hex");

    expect(gateway.parseWebhook({ rawBody, headers: { "x-paystack-signature": signature } })).toMatchObject({
      reference: "ref-123",
      providerTransactionId: "17",
      outcome: "succeeded",
      amount: 123.45,
      currency: "NGN",
    });
    expect(gateway.parseWebhook({ rawBody, headers: { "x-paystack-signature": "invalid" } })).toBeNull();
  });
});

describe("Moniepoint gateway", () => {
  it("initializes a hosted checkout using kobo", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            checkoutUrl: "https://checkout.moniepoint.test/demo",
            accessCode: "access-456",
            transactionReference: "txn-456",
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const gateway = createMoniepointGateway({
      baseUrl: "https://api.moniepoint.test",
      secretKey: "test-secret",
      webhookSecret: "hook-secret",
      defaultCurrency: "NGN",
    });

    const result = await gateway.initiate({
      reference: "ref-456",
      amount: 67.89,
      currency: "NGN",
      email: "payer@example.test",
    });

    expect(result).toMatchObject({
      providerTransactionId: "txn-456",
      authorizationUrl: "https://checkout.moniepoint.test/demo",
      accessCode: "access-456",
    });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.moniepoint.test/v1/collections");
    expect(parseBody(options)).toMatchObject({
      amount: 6789,
      currency: "NGN",
      reference: "ref-456",
      customer: { email: "payer@example.test" },
    });
  });

  it("verifies the raw-body signature and parses a successful callback", () => {
    const gateway = createMoniepointGateway({
      baseUrl: "https://api.moniepoint.test",
      secretKey: "test-secret",
      webhookSecret: "hook-secret",
      defaultCurrency: "NGN",
    });
    const rawBody = Buffer.from(
      '{"event":"payment.successful","data":{"reference":"ref-456","transactionReference":"txn-456","amount":6789,"currency":"NGN"}}',
    );
    const signature = createHmac("sha256", "hook-secret").update(rawBody).digest("hex");

    expect(gateway.parseWebhook({ rawBody, headers: { "x-moniepoint-signature": signature } })).toMatchObject({
      reference: "ref-456",
      providerTransactionId: "txn-456",
      outcome: "succeeded",
      amount: 67.89,
      currency: "NGN",
    });
    expect(gateway.parseWebhook({ rawBody, headers: { "x-moniepoint-signature": "invalid" } })).toBeNull();
  });
});
