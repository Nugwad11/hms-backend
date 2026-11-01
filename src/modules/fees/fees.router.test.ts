/**
 * Fees HTTP contract tests.
 *
 * The routes run over the real router: `GET /fees` & `GET /fees/assignments`
 * behind `billing:read`, and `POST` / `PATCH` / `DELETE /fees` & `PUT /fees/assignments`
 * behind `billing:write`.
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
  fakeFacilityRow,
  fakeFeeItem,
  fakeMembership,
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

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FEE_ID = "22222222-2222-4222-8222-222222222222";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

/** A user whose grants are exactly `permissions`. */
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

async function bearerFor(user: FakeUser, sessionId = SESSION_ID): Promise<string> {
  const roleKeys = user.roleBindings.map((b) => b.role?.key ?? "staff");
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
    facilities: [fakeFacilityRow({ id: FAC_1, settings: {} })],
  });
  return { user, session };
}

/** Seeds a `billing:read` + `billing:write` user and one fee item at `FAC_1`. */
function seedWriter() {
  const { user, session } = login(staffFor("billing:read", "billing:write"));
  db.state.feeItems.push(fakeFeeItem({ id: FEE_ID, facilityId: FAC_1 }));
  return { user, session };
}

/* --------------------------------------------------------------------- gate */

describe("fees route guards", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get("/api/v1/fees");
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without billing:read", async () => {
    const { user, session } = login(staffFor("patients:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/fees")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
    expect(problem(res).code).toBe("forbidden");
  });

  it("answers 403 for a user without billing:write attempting POST", async () => {
    const { user, session } = login(staffFor("billing:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/fees")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "CONSULT", name: "Consultation", category: "Misc", unitPrice: 5000 });

    expect(res.status).toBe(403);
  });

  it("answers 422 for an invalid id parameter", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .delete("/api/v1/fees/not-a-uuid")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ----------------------------------------------------------------- list */

describe("GET /fees", () => {
  it("returns the price list in display order with no-store cache headers", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get("/api/v1/fees").set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: FEE_ID,
        code: "CONSULT",
        name: "General consultation",
        category: "Procedure",
        groupName: "Consultations",
        unitPrice: 5000,
        active: true,
        sortOrder: 0,
        createdAt: "2016-05-01T09:00:00.000Z",
        updatedAt: "2016-05-01T09:00:00.000Z",
      },
    ]);
  });

  it("filters by category and active status", async () => {
    const { user, session } = seedWriter();
    db.state.feeItems.push(
      fakeFeeItem({ id: "fee-2", facilityId: FAC_1, code: "BED", category: "Nursing", active: false }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/fees?category=Nursing&active=false")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ code: string }>>(res).map((r) => r.code)).toEqual(["BED"]);
  });

  it("excludes another facility's items", async () => {
    const { user, session } = seedWriter();
    db.state.feeItems.push(fakeFeeItem({ id: "fee-2", facilityId: "fac-2", code: "OTHER" }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get("/api/v1/fees").set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ code: string }>>(res).map((r) => r.code)).toEqual(["CONSULT"]);
  });
});

/* ------------------------------------------------------------- assignments */

describe("GET & PUT /fees/assignments", () => {
  it("retrieves and updates core fee assignments", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    // Initial read
    const getRes = await request(app)
      .get("/api/v1/fees/assignments")
      .set("Authorization", `Bearer ${bearer}`);

    expect(getRes.status).toBe(200);
    const getBody = data<{ assignments: Record<string, string | null> }>(getRes);
    expect(getBody.assignments.registrationFee).toBeNull();

    // Update assignment to FEE_ID
    const putRes = await request(app)
      .put("/api/v1/fees/assignments")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ registrationFeeId: FEE_ID });

    expect(putRes.status).toBe(200);
    const putBody = data<{ assignments: Record<string, string | null>; resolvedFees: Record<string, { id: string } | null> }>(putRes);
    expect(putBody.assignments.registrationFee).toBe(FEE_ID);
    expect(putBody.resolvedFees.registrationFee?.id).toBe(FEE_ID);

    // Verify GET /fees now annotates the fee item with assignedTo
    const listRes = await request(app)
      .get("/api/v1/fees")
      .set("Authorization", `Bearer ${bearer}`);

    expect(listRes.status).toBe(200);
    const listBody = data<Array<{ id: string; assignedTo?: string[] }>>(listRes);
    expect(listBody[0]?.assignedTo).toContain("registrationFee");
  });
});

/* ---------------------------------------------------------------- create */

describe("POST /fees", () => {
  it("creates an item and answers 201 with Location header", async () => {
    const { user, session } = login(staffFor("billing:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/fees")
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        code: "DRUG-PARA",
        name: "Paracetamol 500mg tab",
        category: "Drug",
        groupName: "Oral Analgesic",
        unitPrice: 150,
      });

    expect(res.status).toBe(201);
    expect(res.headers.location).toMatch(/\/api\/v1\/fees\/[0-9a-f-]{36}$/);
    const created = data<{ code: string; unitPrice: number; active: boolean }>(res);
    expect(created.code).toBe("DRUG-PARA");
    expect(created.unitPrice).toBe(150);
    expect(created.active).toBe(true);
  });

  it("answers 409 for a duplicate code in the same facility", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/fees")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "CONSULT", name: "Another", category: "Misc", unitPrice: 100 });

    expect(res.status).toBe(409);
    expect(problem(res).code).toBe("conflict");
  });

  it("answers 422 for an unknown category", async () => {
    const { user, session } = login(staffFor("billing:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/fees")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "X", name: "X", category: "NotACategory", unitPrice: 1 });

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ---------------------------------------------------------------- update */

describe("PATCH /fees/:id", () => {
  it("updates an item", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .patch(`/api/v1/fees/${FEE_ID}`)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ unitPrice: 7500, active: false });

    expect(res.status).toBe(200);
    const row = data<{ unitPrice: number; active: boolean }>(res);
    expect(row.unitPrice).toBe(7500);
    expect(row.active).toBe(false);
  });

  it("answers 404 for an id in another facility", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .patch("/api/v1/fees/33333333-3333-4333-8333-333333333333")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ unitPrice: 1 });

    expect(res.status).toBe(404);
  });
});

/* ---------------------------------------------------------------- delete */

describe("DELETE /fees/:id", () => {
  it("removes an item and answers 204", async () => {
    const { user, session } = seedWriter();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .delete(`/api/v1/fees/${FEE_ID}`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(204);
    expect(db.state.feeItems).toHaveLength(0);
  });
});
