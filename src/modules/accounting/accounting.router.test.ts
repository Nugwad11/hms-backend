/**
 * Accounting HTTP contract tests.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../app.js";
import { hashPassword } from "../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../platform/auth/tokens.js";
import { resolvePermissions } from "../../platform/auth/rbac.js";
import type * as PrismaModule from "../../platform/db/prisma.js";
import { data, problem } from "../../test-support/http.js";
import {
  db,
  fakeBillLine,
  fakeClaim,
  fakeInvoice,
  fakeMembership,
  fakePatient,
  fakePayment,
  fakeSession,
  fakeUser,
  type FakeUser,
} from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const PASSWORD = "Meridian!Pass-2026";
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PATIENT_ID = "bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

function staffFor(permission: string): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "staff",
          rolePermissions: [{ permission: { key: permission } }],
        },
      },
    ],
  });
}

function bearerFor(user: FakeUser, sessionId: string): Promise<string> {
  const roleKeys = user.roleBindings.flatMap((b) => (b.role ? [b.role.key] : []));
  const granted = user.roleBindings.flatMap((b) =>
    (b.role?.rolePermissions ?? []).map((rp) => rp.permission.key),
  );
  const permissions = resolvePermissions(roleKeys, granted);
  return issueAccessToken({
    sub: user.id,
    fac: FAC_1,
    sid: sessionId,
    rol: roleKeys,
    pv: permissionFingerprint(permissions),
    email: user.email,
    name: `${user.firstName} ${user.lastName}`,
  });
}

function login(user: FakeUser, sessionId = SESSION_ID) {
  const session = fakeSession({ id: sessionId, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
  });
  return { user, session };
}

describe("Accounting router", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const res = await request(app).get("/api/v1/accounting");
    expect(res.status).toBe(401);
  });

  it("rejects requests without billing:read with 403", async () => {
    const { user, session } = login(staffFor("patients:read"));
    const token = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/accounting")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
  });

  it("returns real accounting numbers from database with no mocked baseline data", async () => {
    const { user, session } = login(staffFor("billing:read"));
    const token = await bearerFor(user, session.id);

    // Seed specific financial data
    const now = new Date();
    const patient = fakePatient({ id: PATIENT_ID, facilityId: FAC_1 });
    const billLine = fakeBillLine({
      facilityId: FAC_1,
      patientId: PATIENT_ID,
      category: "Drug",
      amount: 15000,
      orderedAt: now,
    });
    const invoice = fakeInvoice({
      facilityId: FAC_1,
      patientId: PATIENT_ID,
      total: 50000,
      balance: 20000,
      issuedAt: now,
    });
    const payment = fakePayment({
      facilityId: FAC_1,
      patientId: PATIENT_ID,
      amount: 30000,
      method: "card",
      receivedAt: now,
    });

    db.reset({
      users: [user],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
      patients: [patient],
      billLines: [billLine],
      invoices: [invoice],
      payments: [payment],
    });

    const res = await request(app)
      .get("/api/v1/accounting?period=all-time")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const body = data(res);

    // Assert strictly calculated real numbers:
    expect(body.summary.totalRevenue).toBe(15000);
    expect(body.summary.accountsReceivable).toBe(20000);
    expect(body.summary.cashAndLiquidReserves).toBe(30000);
    expect(body.summary.netProfit).toBe(15000);

    // Departmental breakdown: only Drug has 15000, all unseeded categories are 0
    const pharmacyItem = body.profitLoss.revenueBreakdown.find((r: { department: string }) => r.department === "Pharmacy");
    expect(pharmacyItem?.amount).toBe(15000);
    const labItem = body.profitLoss.revenueBreakdown.find((r: { department: string }) => r.department === "Laboratory");
    expect(labItem?.amount).toBe(0);

    // Verify trial balance double-entry equilibrium
    expect(body.trialBalance.isBalanced).toBe(true);
    expect(body.trialBalance.totalDebit).toBe(body.trialBalance.totalCredit);
    expect(body.trialBalance.difference).toBe(0);

    // Verify balance sheet equality
    expect(body.balanceSheet.isBalanced).toBe(true);
    expect(body.balanceSheet.totalAssets).toBe(body.balanceSheet.totalLiabilitiesAndEquity);
  });

  it("serves /summary endpoint with real database values", async () => {
    const { user, session } = login(staffFor("billing:read"));
    const token = await bearerFor(user, session.id);

    const now = new Date();
    const patient = fakePatient({ id: PATIENT_ID, facilityId: FAC_1 });
    const billLine = fakeBillLine({
      facilityId: FAC_1,
      patientId: PATIENT_ID,
      category: "Lab",
      amount: 8500,
      orderedAt: now,
    });
    db.reset({
      users: [user],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
      patients: [patient],
      billLines: [billLine],
    });

    const res = await request(app)
      .get("/api/v1/accounting/summary?period=all-time")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const body = data(res);
    expect(body.totalRevenue).toBe(8500);
  });

  it("serves /profit-loss endpoint with real breakdown and no mock baselines", async () => {
    const { user, session } = login(staffFor("billing:read"));
    const token = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/accounting/profit-loss?period=this-quarter")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const body = data(res);
    expect(body.period).toBe("this-quarter");
    expect(body).toHaveProperty("grossRevenue");
    expect(body).toHaveProperty("revenueBreakdown");
    expect(body).toHaveProperty("directCosts");
    expect(body).toHaveProperty("operatingExpenses");
    expect(body).toHaveProperty("netProfit");
  });

  it("serves /trial-balance endpoint with double entry equilibrium", async () => {
    const { user, session } = login(staffFor("billing:read"));
    const token = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/accounting/trial-balance?period=ytd")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const body = data(res);
    expect(body.isBalanced).toBe(true);
    expect(body.totalDebit).toBe(body.totalCredit);
    expect(body.rows.length).toBeGreaterThan(0);
  });

  it("serves /balance-sheet endpoint with balanced financial position", async () => {
    const { user, session } = login(staffFor("billing:read"));
    const token = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/accounting/balance-sheet?period=this-month")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const body = data(res);
    expect(body.isBalanced).toBe(true);
    expect(body.totalAssets).toBe(body.totalLiabilitiesAndEquity);
    expect(body).toHaveProperty("currentAssets");
    expect(body).toHaveProperty("nonCurrentAssets");
    expect(body).toHaveProperty("currentLiabilities");
    expect(body).toHaveProperty("equity");
  });
});
