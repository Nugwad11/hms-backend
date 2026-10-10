/**
 * Encounters HTTP contract tests.
 *
 * `GET /api/v1/encounters` runs over the real router: the 401/403 gates, the
 * 422 boundary for a garbage `?patient=`, and the wire shape with `currentStep`
 * present on the in-progress chart. Borrows the auth scaffolding from the other
 * module suites: `staffFor` grants exactly one permission, `bearerFor` mints a
 * token whose fingerprint matches it.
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
  fakeClinic,
  fakeEncounter,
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

const ENCOUNTERS = "/api/v1/encounters";

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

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

/** Seeds the encounter support cast at `FAC_1` plus one checked-in encounter. */
function seedEncounters() {
  const { user, session } = login(staffFor("encounters:read"));
  db.state.users.push(fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." }));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  db.state.clinics.push(fakeClinic({ facilityId: FAC_1 }));
  db.state.encounters.push(fakeEncounter({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------------ routes */

describe("GET /encounters", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(ENCOUNTERS);
    expect(res.status).toBe(401);
  });

  it("returns the clinic queue over the real route", async () => {
    const { user, session } = seedEncounters();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(ENCOUNTERS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    const rows = data<Array<{ id: string; patientEmrId: string; state: string; currentStep?: number }>>(res);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "ENC/16/05/0041",
      patientEmrId: "EMR/16/05/0001",
      state: "Checked in",
      currentStep: 7,
    });
  });

  it("answers 403 for a user without encounters:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(ENCOUNTERS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = login(staffFor("encounters:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${ENCOUNTERS}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });

  it("answers 405 with Allow for a method the resource does not expose", async () => {
    const { user, session } = login(staffFor("encounters:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(ENCOUNTERS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });
});