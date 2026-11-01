/**
 * Referrals HTTP contract tests.
 *
 * The §1.2 referrals read route runs over the real router. The gate checks
 * assert the *group* decisions (anonymous → 401, wrong permission → 403, wrong
 * method → 405 + `Allow`), which is what proves no route registered itself
 * outside `referrals:read`. The wire tests then check only what the socket
 * adds over the service suite: that the shape the contract promises is the
 * shape that leaves it, and that another facility's ledger stays invisible.
 *
 * The route has no `?patient=` (the contract carries no patient identity), so
 * there is no 422 gate to assert — unknown query keys are stripped, not
 * rejected.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { data } from "../../../test-support/http.js";
import {
  db,
  fakeMembership,
  fakeReferral,
  fakeReferralCompany,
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

const PATH = "/api/v1/referrals";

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

/** Seeds the referrals support cast at `FAC_1`: a `referrals:read` user and the company. */
function seedReferrals() {
  const { user, session } = login(staffFor("referrals:read"));
  db.state.referralCompanies.push(fakeReferralCompany({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe("GET /api/v1/referrals", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(PATH);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without referrals:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedReferrals();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });
});

/* ------------------------------------------------------------------- wire */

describe("GET /api/v1/referrals (wire)", () => {
  it("returns the referral ledger with the row-UUID id and resolved company", async () => {
    const { user, session } = seedReferrals();
    db.state.referrals.push(fakeReferral({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "ref-1",
        companyId: "ref-1",
        companyName: "Lakeside Medical Centre",
        referrerName: "Dr. B. Adeyemi",
        phone: "+234 1 448 2200",
        createdAt: "2016-04-30T09:00:00.000Z",
        reason: null,
        responseDueAt: "2016-05-02T09:00:00.000Z",
        patient: null,
      },
    ]);
  });

  it("keeps another facility's referrals off the list", async () => {
    const { user, session } = seedReferrals();
    db.state.referrals.push(
      fakeReferral({ id: "ref-1", facilityId: FAC_1 }),
      fakeReferral({ id: "ref-2", facilityId: "fac-2" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["ref-1"]);
  });
});