/**
 * Inpatient HTTP contract tests.
 *
 * The three §1.2 routes run over the real router: the 401/403 gates, the 422
 * boundary, and the wire shape of each list. The co-mount under `/beds` gets an
 * explicit test — directory's `/beds/occupancy` and inpatient's `/beds` share
 * one prefix, and both must answer through the same app.
 *
 * Borrows the auth scaffolding from the other module suites: `staffFor` grants
 * exactly one permission, `bearerFor` mints a token whose fingerprint matches it.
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
  fakeAdmission,
  fakeBed,
  fakeMembership,
  fakePatient,
  fakeSession,
  fakeUser,
  fakeWard,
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

const WARDS = "/api/v1/wards";
const BEDS = "/api/v1/beds";
const ADMISSIONS = "/api/v1/admissions";
const BEDS_OCCUPANCY = "/api/v1/beds/occupancy";
const AVAILABLE_BED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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

/** Seeds the inpatient support cast at `FAC_1`: consultant, patient, ward, bed. */
function seedInpatient() {
  const { user, session } = login(staffFor("inpatient:read"));
  db.state.users.push(fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." }));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  db.state.wards.push(fakeWard({ facilityId: FAC_1 }));
  db.state.beds.push(fakeBed({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------------ wards */

describe("GET /wards", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(WARDS);
    expect(res.status).toBe(401);
  });

  it("returns the board's ward groups over the real route", async () => {
    const { user, session } = seedInpatient();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(WARDS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    const wards = data<
      Array<{ name: string; beds: Array<{ id: string; ward: string; label: string; status: string }> }>
    >(res);
    expect(wards).toEqual([
      {
        name: "Male Medical Ward",
        beds: [{ id: "bed-1", ward: "Male Medical Ward", label: "MW-01", status: "Available" }],
      },
    ]);
  });

  it("answers 403 for a user without inpatient:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(WARDS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });
});

/* ------------------------------------------------------------------- beds */

describe("GET /beds", () => {
  it("returns every active bed with its occupant resolved", async () => {
    const { user, session } = seedInpatient();
    db.state.admissions.push(
      fakeAdmission({ facilityId: FAC_1, wardId: "w-1", bedId: "bed-1" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(BEDS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const beds = data<Array<{ id: string; label: string; patientEmrId?: string }>>(res);
    expect(beds).toHaveLength(1);
    expect(beds[0]).toMatchObject({ id: "bed-1", label: "MW-01", patientEmrId: "EMR/16/05/0001" });
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedInpatient();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${BEDS}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });

  it("keeps directory's /beds/occupancy answering on the shared prefix", async () => {
    const { user, session } = seedInpatient();
    db.state.beds.push(fakeBed({ facilityId: FAC_1, id: "bed-2", status: "Occupied" }));
    const bearer = await bearerFor(user, session.id);

    const list = await request(app).get(BEDS).set("Authorization", `Bearer ${bearer}`);
    const occupancy = await request(app).get(BEDS_OCCUPANCY).set("Authorization", `Bearer ${bearer}`);

    expect(list.status).toBe(200);
    expect(occupancy.status).toBe(200);
    expect(data<{ total: number; occupied: number }>(occupancy)).toEqual({
      total: 2,
      occupied: 1,
      available: 1,
      cleaning: 0,
      reserved: 0,
      percentOccupied: 50,
    });
  });

  it("answers 405 with Allow for a method neither mount exposes", async () => {
    const { user, session } = seedInpatient();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(BEDS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });
});

/* ------------------------------------------------------------- admissions */

describe("GET /admissions", () => {
  it("returns the queue newest-first with derived admitted/inbound", async () => {
    const { user, session } = seedInpatient();
    db.state.admissions.push(
      fakeAdmission({ facilityId: FAC_1, wardId: "w-1", bedId: "bed-1" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(ADMISSIONS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const rows = data<
      Array<{
        id: string;
        patientEmrId: string;
        patientName: string;
        requestedAt: string;
        admitted: boolean;
        inbound: boolean;
        bedId?: string;
        consultant?: string;
      }>
    >(res);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: "ADM/16/05/0201",
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
      requestedAt: "2016-05-04T08:55:00.000Z",
      admitted: true,
      inbound: false,
      bedId: "bed-1",
      consultant: "Dr. Aminu Okonkwo",
    });

  });

  it("filters the queue with ?inbound=true", async () => {
    const { user, session } = seedInpatient();
    db.state.admissions.push(
      fakeAdmission({ facilityId: FAC_1, wardId: "w-1", bedId: "bed-1" }),
      fakeAdmission({
        facilityId: FAC_1,
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        requestedAt: new Date("2016-05-03T07:00:00Z"),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${ADMISSIONS}?inbound=true`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const rows = data<Array<{ id: string }>>(res);
    expect(rows.map((r) => r.id)).toEqual(["ADM/16/05/0202"]);
  });

  it("answers 422 for an ?inbound= value that is not true/false", async () => {
    const { user, session } = seedInpatient();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${ADMISSIONS}?inbound=maybe`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });

  it("answers 403 for a user without inpatient:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(ADMISSIONS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });
});

describe("POST /admissions", () => {
  function seedAdmitRequest() {
    const { user, session } = login(staffFor("inpatient:admit"));
    db.state.users.push(fakeUser({
      id: "u-2",
      firstName: "Aminu",
      lastName: "Okonkwo",
      title: "Dr.",
    }));
    db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
    db.state.wards.push(fakeWard({ facilityId: FAC_1, consultantId: "u-2" }));
    db.state.beds.push(fakeBed({ id: AVAILABLE_BED_ID, facilityId: FAC_1 }));
    return { user, session };
  }

  it("admits the patient into an available bed and records the charge start", async () => {
    const { user, session } = seedAdmitRequest();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ADMISSIONS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patientEmrId: "EMR/16/05/0001",
        bedId: AVAILABLE_BED_ID,
        diagnosis: "Pneumonia",
      });

    expect(res.status).toBe(201);
    expect(data<{
      id: string;
      patientEmrId: string;
      admitted: boolean;
      inbound: boolean;
      bedId?: string;
      consultant?: string;
    }>(res)).toMatchObject({
      id: expect.stringMatching(/^ADM\/\d{2}\/\d{2}\/\d{4}$/),
      patientEmrId: "EMR/16/05/0001",
      admitted: true,
      inbound: false,
      bedId: AVAILABLE_BED_ID,
      consultant: "Dr. Aminu Okonkwo",
    });
    expect(db.state.beds[0]!.status).toBe("Occupied");
    expect(db.state.admissions[0]!.bedChargeStartsAt).toBeInstanceOf(Date);
    expect(db.state.audit[0]!.action).toBe("inpatient.admitted");
  });

  it("rejects an occupied bed without changing the state", async () => {
    const { user, session } = seedAdmitRequest();
    db.state.beds[0]!.status = "Occupied";
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ADMISSIONS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ patientEmrId: "EMR/16/05/0001", bedId: AVAILABLE_BED_ID });

    expect(res.status).toBe(409);
    expect(db.state.admissions).toHaveLength(0);
    expect(db.state.beds[0]!.status).toBe("Occupied");
  });

  it("answers 403 when the actor lacks inpatient:admit", async () => {
    const { user, session } = seedInpatient();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(ADMISSIONS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ patientEmrId: "EMR/16/05/0001", bedId: AVAILABLE_BED_ID });

    expect(res.status).toBe(403);
  });
});

/* ---------------------------------------------------- ward & bed management */

describe("POST /wards & ward details & bed management", () => {
  it("creates a ward, creates a bed in it, and discharges an admission", async () => {
    const user = staffFor("inpatient:write");
    // Add additional permissions to the user
    user.roleBindings[0]!.role!.rolePermissions.push(
      { permission: { key: "inpatient:read" } },
      { permission: { key: "inpatient:admit" } },
      { permission: { key: "inpatient:discharge" } },
    );
    const { session } = login(user);
    db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    // 1. Create a ward
    const createWardRes = await request(app)
      .post(WARDS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        name: "Surgical Ward",
        code: "SURG",
        dailyCharge: 5000,
      });

    expect(createWardRes.status).toBe(201);
    const createdWard = data<{ id: string; name: string; code: string }>(createWardRes);
    expect(createdWard.name).toBe("Surgical Ward");
    expect(createdWard.code).toBe("SURG");

    // 2. Create a bed in the ward
    const createBedRes = await request(app)
      .post(`${WARDS}/${createdWard.id}/beds`)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        label: "SURG-01",
        status: "Available",
      });

    expect(createBedRes.status).toBe(201);
    const createdBed = data<{ id: string; label: string; wardId: string }>(createBedRes);
    expect(createdBed.label).toBe("SURG-01");
    expect(createdBed.wardId).toBe(createdWard.id);

    // 3. View ward details
    const wardDetailRes = await request(app)
      .get(`${WARDS}/${createdWard.id}`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(wardDetailRes.status).toBe(200);
    const wardDetail = data<{ id: string; bedCount: number; beds: Array<{ id: string; label: string }> }>(wardDetailRes);
    expect(wardDetail.bedCount).toBe(1);
    expect(wardDetail.beds[0]?.label).toBe("SURG-01");

    // 4. Admit patient to the bed
    const admitRes = await request(app)
      .post(ADMISSIONS)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patientEmrId: "EMR/16/05/0001",
        bedId: createdBed.id,
      });

    expect(admitRes.status).toBe(201);
    const admission = data<{ id: string; admitted: boolean; bedId?: string }>(admitRes);
    expect(admission.admitted).toBe(true);

    // 5. Discharge patient and free bed
    const dischargeRes = await request(app)
      .post(`${ADMISSIONS}/discharge`)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        admissionId: admission.id,
        dischargeType: "Normal discharge",
        dischargeSummary: "Fully recovered and stable.",
        nextBedStatus: "Cleaning",
      });

    expect(dischargeRes.status).toBe(200);
    const dischargedAdmission = data<{ id: string; discharge?: string }>(dischargeRes);
    expect(dischargedAdmission.discharge).toBe("Normal discharge");

    // Bed status should now be Cleaning
    const freedBed = db.state.beds.find((b) => b.id === createdBed.id);
    expect(freedBed?.status).toBe("Cleaning");
  });
});

