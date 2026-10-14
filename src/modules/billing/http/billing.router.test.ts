/**
 * Billing HTTP contract tests.
 *
 * The three §1.2 read routes run over the real router. The gate checks are one
 * table over all three paths — they assert the *group* decisions (anonymous →
 * 401, wrong permission → 403, wrong method → 405 + `Allow`, malformed
 * `?patient=` → 422), and running them per path is what proves no route
 * registered itself outside `billing:read` or forgot its `validate`. The
 * per-path tests then check only what the wire adds over the service suite: that
 * the shape the contract promises is the shape that leaves the socket.
 *
 * Borrows the auth scaffolding from the other module suites: `staffFor` grants
 * exactly one permission, `bearerFor` mints a token whose fingerprint matches
 * it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeBillLine,
  fakeClaim,
  fakeFeeItem,
  fakeInvoice,
  fakeMembership,
  fakePatient,
  fakeSession,
  fakeUser,
  type FakeUser,
} from "../../../test-support/fake-db.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PATIENT_ID = "bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb";
const FEE_ID = "cccccccc-cccc-7ccc-8ccc-cccccccccccc";
const SOURCE_ID = "dddddddd-dddd-7ddd-8ddd-dddddddddddd";

/** The three mounted prefixes — the gate table below runs over all of them. */
const PATHS = ["/api/v1/billing", "/api/v1/invoices", "/api/v1/claims"] as const;

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

/** A user whose only grant is `permission`. */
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

/** A bearer token for `user` at `FAC_1`, `pv` matching its seeded permissions. */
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

/** A valid logged-in session for a user at `FAC_1`. */
function login(user: FakeUser, sessionId = SESSION_ID) {
  const session = fakeSession({ id: sessionId, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
  });
  return { user, session };
}

/**
 * Seeds the billing support cast at `FAC_1`: a `billing:read` user and the seed
 * patient. Row factories default to `fac-1`, so every push stamps
 * `facilityId: FAC_1` — the tenant the token's `fac` claim carries.
 */
function seedBilling() {
  const { user, session } = login(staffFor("billing:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe.each(PATHS)("%s", (path) => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(path);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without billing:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(path).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedBilling();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).put(path).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedBilling();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${path}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ----------------------------------------------------------------- /billing */

describe("GET /billing", () => {
  it("returns the charge queue — seven-category BillLine with money as a number", async () => {
    const { user, session } = seedBilling();
    db.state.billLines.push(fakeBillLine({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[0]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "bl-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        description: "Urine microscopy",
        category: "Lab",
        serviceCentre: "Central Laboratory",
        amount: 8500,
        orderedAt: "2016-05-04T08:14:00.000Z",
        billed: false,
      },
    ]);
  });

  it("answers 422 for a ?tab= value outside the eight BILLING_TABS", async () => {
    const { user, session } = seedBilling();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${PATHS[0]}?tab=NotATab`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });

  it("keeps another facility's charges off the queue", async () => {
    const { user, session } = seedBilling();
    db.state.billLines.push(
      fakeBillLine({ facilityId: FAC_1 }),
      fakeBillLine({ id: "bl-2", facilityId: "fac-2", orderedAt: new Date("2016-05-04T08:00:00Z") }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[0]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["bl-1"]);
  });
});

describe("POST /billing/charge", () => {
  it("prices a charge from the active fee catalog and recomputes the total", async () => {
    const user = staffFor("billing:write");
    const { session } = login(user);
    db.state.patients.push(fakePatient({ id: PATIENT_ID, facilityId: FAC_1 }));
    db.state.feeItems.push(
      fakeFeeItem({
        id: FEE_ID,
        facilityId: FAC_1,
        name: "Clinic consultation",
        category: "Procedure",
        unitPrice: 123.45,
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const response = await request(app)
      .post("/api/v1/billing/charge")
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patientId: PATIENT_ID,
        feeItemId: FEE_ID,
        quantity: 3,
        discount: 1.05,
        serviceCentre: "Outpatient clinic",
        sourceType: "ClinicOrder",
        sourceId: SOURCE_ID,
      });

    expect(response.status).toBe(201);
    expect(data(response)).toMatchObject({
      patientEmrId: "EMR/16/05/0001",
      description: "Clinic consultation",
      category: "Procedure",
      amount: 369.3,
      billed: false,
    });
    expect(db.state.billLines).toHaveLength(1);
    expect(db.state.billLines[0]).toMatchObject({
      unitPrice: 123.45,
      quantity: 3,
      discount: 1.05,
      amount: 369.3,
      sourceType: "ClinicOrder",
      sourceId: SOURCE_ID,
    });
  });
});

/* ---------------------------------------------------------------- /invoices */

describe("GET /invoices", () => {
  it("returns the invoice ledger with id = invoiceNumber and numeric money", async () => {
    const { user, session } = seedBilling();
    db.state.invoices.push(fakeInvoice({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[1]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "INV-2016-0001",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        billingProfile: "Insurance",
        insurerName: "Zenith Health Assurance",
        policyNumber: "ZH/4471/88210",
        paCode: null,
        subtotal: 148250,
        discount: 0,
        vat: 0,
        total: 148250,
        amountPaid: 0,
        balance: 148250,
        issuedAt: "2016-05-04T10:00:00.000Z",
        voidedAt: null,
        voidReason: null,
      },
    ]);
  });
});

/* ------------------------------------------------------------------ /claims */

describe("GET /claims", () => {
  it("returns the exact Claim contract with the CLM/… business id", async () => {
    const { user, session } = seedBilling();
    db.state.claims.push(
      fakeClaim({
        facilityId: FAC_1,
        state: "Open",
        paidAt: new Date("2016-05-06T09:00:00Z"),
        paCode: "PA/ZH/884102",
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[2]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "CLM/16/05/0501",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        insurer: "Zenith Health Assurance",
        amount: 148250,
        state: "Open",
        lines: 4,
        raisedAt: "2016-05-04T08:40:00.000Z",
        paidAt: "2016-05-06T09:00:00.000Z",
        paCode: "PA/ZH/884102",
      },
    ]);
  });

  it("omits paidAt and paCode when the claim has neither (never null)", async () => {
    const { user, session } = seedBilling();
    db.state.claims.push(fakeClaim({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[2]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const row = data<Record<string, unknown>>(res)[0]!;
    expect(row).not.toHaveProperty("paidAt");
    expect(row).not.toHaveProperty("paCode");
  });
});