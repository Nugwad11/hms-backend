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
});

/* -------------------------------------------------------------------- POST */

describe("POST /encounters", () => {
  /** A `encounters:write` actor with one patient and one clinic seeded. */
  function seedForWrite() {
    const { user, session } = login(staffFor("encounters:write"));
    db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
    db.state.clinics.push(fakeClinic({ facilityId: FAC_1 }));
    return { user, session };
  }

  const validBody = {
    patient: "EMR/16/05/0001",
    encounterType: "Regular visit",
    clinic: "General Outpatient",
  };

  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).post(ENCOUNTERS).send(validBody);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without encounters:write", async () => {
    const { user, session } = login(staffFor("encounters:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send(validBody);

    expect(res.status).toBe(403);
  });

  it("opens an encounter in Scheduled, addresses it by its ENC id, and audits it", async () => {
    const { user, session } = seedForWrite();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send(validBody);

    expect(res.status).toBe(201);
    const row = data<{
      id: string;
      patientEmrId: string;
      patientName: string;
      clinic: string | null;
      type: string;
      state: string;
    }>(res);
    expect(row).toMatchObject({
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
      clinic: "General Outpatient",
      type: "Regular visit",
      state: "Scheduled",
    });
    // `ENC/YY/MM/0001` — the first encounter of the month, from the counter, not
    // the row UUID. Asserted by shape so the test does not pin the wall clock.
    expect(row.id).toMatch(/^ENC\/\d{2}\/\d{2}\/0001$/);
    expect(res.get("Location")).toMatch(/^\/api\/v1\/encounters\/ENC%2F\d{2}%2F\d{2}%2F0001$/);

    const audit = db.state.audit.at(-1);
    expect(audit?.action).toBe("encounter.created");
    expect(audit?.businessId).toBe(row.id);
    expect(audit?.facilityId).toBe(FAC_1);
  });

  it("resolves a patient UUID, a clinic UUID, and a member clinician", async () => {
    const { user, session } = login(staffFor("encounters:write"));
    const patientId = "22222222-2222-7222-8222-222222222222";
    const clinicId = "33333333-3333-7333-8333-333333333333";
    const clinicianId = "44444444-4444-7444-8444-444444444444";
    db.reset({
      users: [user, fakeUser({ id: clinicianId, firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true }), fakeMembership(clinicianId, FAC_1)],
      sessions: [session],
      patients: [fakePatient({ id: patientId, facilityId: FAC_1 })],
      clinics: [fakeClinic({ id: clinicId, facilityId: FAC_1, name: "Cardiology" })],
    });
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ patient: patientId, encounterType: "Follow up visit", clinic: clinicId, clinicianId });

    expect(res.status).toBe(201);
    expect(data<{ clinic: string | null; clinician: string | null; type: string }>(res)).toMatchObject({
      clinic: "Cardiology",
      clinician: "Dr. Aminu Okonkwo",
      type: "Follow up visit",
    });
  });

  it("answers 404 when the patient does not exist", async () => {
    const { user, session } = seedForWrite();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ patient: "EMR/16/05/9999", encounterType: "Regular visit" });

    expect(res.status).toBe(404);
    expect(problem(res).code).toBe("not_found");
  });

  it("answers 422 when the clinic name is not known to the facility", async () => {
    const { user, session } = seedForWrite();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ ...validBody, clinic: "Nowhere Clinic" });

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("unprocessable");
  });

  it("answers 422 when the clinician is not a member of the facility", async () => {
    const { user, session } = seedForWrite();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ ...validBody, clinicianId: "55555555-5555-4555-8555-555555555555" });

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("unprocessable");
  });

  it("answers 422 for a body that fails the schema", async () => {
    const { user, session } = seedForWrite();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ENCOUNTERS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ patient: "not-a-patient", encounterType: "Home visit" });

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});