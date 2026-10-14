import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../app.js";
import { hashPassword } from "../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../platform/auth/tokens.js";
import { resolvePermissions } from "../../platform/auth/rbac.js";
import type * as PrismaModule from "../../platform/db/prisma.js";
import { data } from "../../test-support/http.js";
import {
  db,
  fakeFacilityRow,
  fakeInvoice,
  fakeMembership,
  fakePatient,
  fakePaymentTransaction,
  fakeSession,
  fakeUser,
  type FakeUser,
} from "../../test-support/fake-db.js";

const gateway = vi.hoisted(() => ({
  enabled: vi.fn(() => true),
  initiate: vi.fn(),
  parseWebhook: vi.fn(),
}));

vi.mock("./gateways/index.js", () => ({
  gatewayEnabled: gateway.enabled,
  getGateway: vi.fn(() => ({
    provider: "Paystack",
    initiate: gateway.initiate,
    parseWebhook: gateway.parseWebhook,
  })),
  GatewayError: class GatewayError extends Error {},
}));

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

const app: Express = createApp();
const PASSWORD = "Meridian!Pass-2026";
const FACILITY_ID = "11111111-1111-7111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PATIENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INVOICE_ONE = "22222222-2222-7222-8222-222222222222";
const INVOICE_TWO = "33333333-3333-7333-8333-333333333333";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
  gateway.enabled.mockReturnValue(true);
  gateway.initiate.mockReset();
  gateway.parseWebhook.mockReset();
});

function staffFor(...permissions: string[]): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "staff",
          rolePermissions: permissions.map((key) => ({ permission: { key } })),
        },
      },
    ],
  });
}

async function loginWith(...permissions: string[]): Promise<string> {
  const user = staffFor(...permissions);
  const session = fakeSession({ id: SESSION_ID, userId: user.id, facilityId: FACILITY_ID });
  db.reset({
    users: [user],
    memberships: [fakeMembership(user.id, FACILITY_ID, { isDefault: true })],
    sessions: [session],
    patients: [fakePatient({ id: PATIENT_ID, facilityId: FACILITY_ID })],
    facilities: [
      fakeFacilityRow({
        id: FACILITY_ID,
        settings: { payments: { activeProvider: "Paystack" } },
      }),
    ],
    invoices: [
      fakeInvoice({
        id: INVOICE_ONE,
        facilityId: FACILITY_ID,
        patientId: PATIENT_ID,
        invoiceNumber: "INV-2026-0001",
        total: 300,
        balance: 300,
      }),
      fakeInvoice({
        id: INVOICE_TWO,
        facilityId: FACILITY_ID,
        patientId: PATIENT_ID,
        invoiceNumber: "INV-2026-0002",
        total: 500,
        balance: 500,
      }),
    ],
  });
  const roleKeys = user.roleBindings.flatMap((binding) =>
    binding.role === null ? [] : [binding.role.key],
  );
  const granted = user.roleBindings.flatMap((binding) =>
    (binding.role?.rolePermissions ?? []).map((entry) => entry.permission.key),
  );
  const permissionsResolved = resolvePermissions(roleKeys, granted);
  return issueAccessToken({
    sub: user.id,
    fac: FACILITY_ID,
    sid: session.id,
    rol: roleKeys,
    pv: permissionFingerprint(permissionsResolved),
    email: user.email,
    name: `${user.firstName} ${user.lastName}`,
  });
}

describe("POST /payments", () => {
  it("records one receipt, allocates it across invoices, and updates their balances", async () => {
    const bearer = await loginWith("billing:write");
    expect(
      await db.client.invoice.findFirst({
        where: { id: INVOICE_ONE, facilityId: FACILITY_ID },
      }),
    ).not.toBeNull();

    const response = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        amount: 625,
        method: "Transfer",
        reference: "bank-ref-42",
        allocations: [
          { invoiceId: INVOICE_ONE, amount: 250 },
          { invoiceId: INVOICE_TWO, amount: 375 },
        ],
      });

    expect(response.status).toBe(201);
    expect(data(response)).toMatchObject({
      invoiceNumber: null,
      allocations: [
        { invoiceNumber: "INV-2026-0001", amount: 250 },
        { invoiceNumber: "INV-2026-0002", amount: 375 },
      ],
      patientEmrId: "EMR/16/05/0001",
      amount: 625,
      method: "Transfer",
      reference: "bank-ref-42",
    });
    expect(db.state.payments).toHaveLength(1);
    expect(db.state.payments[0]?.invoiceId).toBeNull();
    expect(db.state.paymentAllocations.map((allocation) => allocation.amount)).toEqual([250, 375]);
    expect(db.state.invoices.map((invoice) => invoice.balance)).toEqual([50, 125]);
    expect(db.state.invoices.map((invoice) => invoice.amountPaid)).toEqual([250, 375]);
  });

  it("rejects allocations that do not equal the receipt amount without writing", async () => {
    const bearer = await loginWith("billing:write");

    const response = await request(app)
      .post("/api/v1/payments")
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        amount: 100,
        method: "Cash",
        allocations: [{ invoiceId: INVOICE_ONE, amount: 99 }],
      });

    expect(response.status).toBe(422);
    expect(db.state.payments).toHaveLength(0);
    expect(db.state.paymentAllocations).toHaveLength(0);
    expect(db.state.invoices[0]?.balance).toBe(300);
  });
});

describe("online payment gateways", () => {
  it("starts checkout through the facility's active provider and persists the attempt", async () => {
    const bearer = await loginWith("billing:write");
    gateway.initiate.mockResolvedValue({
      providerTransactionId: "provider-txn-1",
      authorizationUrl: "https://checkout.example.test/pay/1",
      accessCode: "access-1",
      raw: { status: true },
    });

    const response = await request(app)
      .post("/api/v1/payments/gateway/initiate")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ invoiceId: INVOICE_ONE, email: "payer@example.test", amount: 125 });

    expect(response.status).toBe(201);
    expect(data(response)).toMatchObject({
      provider: "Paystack",
      authorizationUrl: "https://checkout.example.test/pay/1",
      amount: 125,
      currency: "NGN",
      status: "Initiated",
    });
    expect(gateway.initiate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 125,
        currency: "NGN",
        email: "payer@example.test",
        metadata: { invoiceId: INVOICE_ONE, facilityId: FACILITY_ID },
      }),
    );
    expect(db.state.paymentTransactions).toHaveLength(1);
    expect(db.state.paymentTransactions[0]?.status).toBe("Initiated");
  });

  it("settles a signed callback into a payment and invoice allocation", async () => {
    const reference = `${FACILITY_ID}_settle-1`;
    await loginWith();
    db.state.paymentTransactions.push(
      fakePaymentTransaction({
        id: "payment-transaction-1",
        facilityId: FACILITY_ID,
        invoiceId: INVOICE_ONE,
        patientId: PATIENT_ID,
        providerReference: reference,
        amount: 100,
        status: "Initiated",
      }),
    );
    gateway.parseWebhook.mockReturnValue({
      reference,
      providerTransactionId: "provider-txn-1",
      outcome: "succeeded",
      amount: 100,
      currency: "NGN",
      channel: "card",
      gatewayResponse: "Approved",
      failureReason: null,
      raw: { event: "charge.success" },
    });

    const response = await request(app)
      .post("/api/v1/payments/gateway/webhook/Paystack")
      .set("x-paystack-signature", "verified-by-adapter")
      .send({ event: "charge.success" });

    expect(response.status).toBe(200);
    expect(data(response)).toEqual({ received: true, matched: true });
    expect(db.state.payments).toHaveLength(1);
    expect(db.state.paymentAllocations).toHaveLength(1);
    expect(db.state.paymentAllocations[0]?.amount).toBe(100);
    expect(db.state.invoices[0]?.balance).toBe(200);
    expect(db.state.invoices[0]?.amountPaid).toBe(100);
    expect(db.state.paymentTransactions[0]?.status).toBe("Succeeded");
  });

  it("does not settle a callback that omits the transaction currency", async () => {
    const reference = `${FACILITY_ID}_missing-currency`;
    await loginWith();
    db.state.paymentTransactions.push(
      fakePaymentTransaction({
        id: "payment-transaction-2",
        facilityId: FACILITY_ID,
        invoiceId: INVOICE_ONE,
        patientId: PATIENT_ID,
        providerReference: reference,
        amount: 100,
        status: "Initiated",
      }),
    );
    gateway.parseWebhook.mockReturnValue({
      reference,
      providerTransactionId: "provider-txn-2",
      outcome: "succeeded",
      amount: 100,
      currency: null,
      channel: "card",
      gatewayResponse: "Approved",
      failureReason: null,
      raw: { event: "charge.success" },
    });

    const response = await request(app)
      .post("/api/v1/payments/gateway/webhook/Paystack")
      .set("x-paystack-signature", "verified-by-adapter")
      .send({ event: "charge.success" });

    expect(response.status).toBe(200);
    expect(data(response)).toEqual({ received: true, matched: true });
    expect(db.state.payments).toHaveLength(0);
    expect(db.state.paymentTransactions[0]?.status).toBe("Failed");
  });

  it("allows only the gateway manager to change the facility provider", async () => {
    const bearer = await loginWith("billing:manage_gateway");

    const response = await request(app)
      .put("/api/v1/payments/gateway/settings")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ activeProvider: "Moniepoint" });

    expect(response.status).toBe(200);
    expect(data(response)).toMatchObject({ activeProvider: "Moniepoint", enabled: true });
    expect(db.state.facilities[0]?.settings).toMatchObject({
      payments: { activeProvider: "Moniepoint" },
    });
  });
});
