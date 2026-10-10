/**
 * Antenatal HTTP contract tests.
 *
 * The §1.2 antenatal read route runs over the real router. The gate checks
 * assert the *group* decisions (anonymous → 401, wrong permission → 403, wrong
 * method → 405 + `Allow`, malformed `?patient=` → 422), which is what proves
 * no route registered itself outside `antenatal:read` or forgot its `validate`.
 * The wire tests then check only what the socket adds over the service suite:
 * that the shape the contract promises is the shape that leaves it, and that
 * another facility's list stays invisible.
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
  fakeAntenatalEnrollment,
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

const PATH = "/api/v1/antenatal";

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

/** Seeds the antenatal support cast at `FAC_1`: an `antenatal:read` user and the patient. */
function seedAntenatal() {
  const { user, session } = login(staffFor("antenatal:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe("GET /api/v1/antenatal", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(PATH);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without antenatal:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedAntenatal();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedAntenatal();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${PATH}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ------------------------------------------------------------------- wire */

describe("GET /api/v1/antenatal (wire)", () => {
  it("returns the enrollment list with date-only lmp/edd and no id", async () => {
    const { user, session } = seedAntenatal();
    db.state.antenatalEnrollments.push(fakeAntenatalEnrollment({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        bookedAt: "2016-05-02T11:30:00.000Z",
        reason: "Routine",
        obstetrician: "Dr. F. Lawal",
        lmp: "2015-11-06",
        lmpSource: "Scan",
        edd: "2016-08-13",
        fatherName: "Chidi Nwankwo",
        fatherPhone: "+234 803 226 1187",
        fatherBloodGroup: "O+",
        gravida: 2,
        para: 1,
        packagePlan: "Standard ANC package",
      },
    ]);
  });

  it("keeps another facility's enrollments off the list", async () => {
    const { user, session } = seedAntenatal();
    db.state.antenatalEnrollments.push(
      fakeAntenatalEnrollment({ facilityId: FAC_1 }),
      fakeAntenatalEnrollment({ id: "anc-2", facilityId: "fac-2" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ patientEmrId: string }>>(res).map((r) => r.patientEmrId)).toEqual([
      "EMR/16/05/0001",
    ]);
  });
});