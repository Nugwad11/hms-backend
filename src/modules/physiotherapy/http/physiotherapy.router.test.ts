/**
 * Physiotherapy HTTP contract tests.
 *
 * The §1.2 physiotherapy read route runs over the real router. The gate checks
 * assert the *group* decisions (anonymous → 401, wrong permission → 403, wrong
 * method → 405 + `Allow`, malformed `?patient=` → 422), which is what proves
 * no route registered itself outside `physiotherapy:read` or forgot its
 * `validate`. The wire tests then check only what the socket adds over the
 * service suite: that the shape the contract promises is the shape that leaves
 * it, and that another facility's list stays invisible.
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
  fakeMembership,
  fakePatient,
  fakePhysiotherapySession,
  fakeSession,
  fakeUser,
  type FakeUser,
} from "../../../test-support/fake-db.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const PATH = "/api/v1/physiotherapy";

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

/** Seeds the physiotherapy support cast at `FAC_1`: a `physiotherapy:read` user and the patient. */
function seedPhysio() {
  const { user, session } = login(staffFor("physiotherapy:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe("GET /api/v1/physiotherapy", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(PATH);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without physiotherapy:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedPhysio();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedPhysio();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${PATH}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ------------------------------------------------------------------- wire */

describe("GET /api/v1/physiotherapy (wire)", () => {
  it("returns the registration list with the business-id id and embedded patient", async () => {
    const { user, session } = seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "PT/16/05/0001",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        bookedAt: "2016-05-04T13:00:00.000Z",
        sessionsAvailable: 6,
        notes: "Post-operative knee ROM. Continue active quadriceps strengthening.",
      },
    ]);
  });

  it("keeps another facility's registrations off the list", async () => {
    const { user, session } = seedPhysio();
    db.state.physiotherapySessions.push(
      fakePhysiotherapySession({ facilityId: FAC_1 }),
      fakePhysiotherapySession({ id: "phy-2", physiotherapyId: "PT/16/05/0002", facilityId: "fac-2" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["PT/16/05/0001"]);
  });
});