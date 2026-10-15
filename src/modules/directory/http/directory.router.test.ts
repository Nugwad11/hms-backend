/**
 * Directory HTTP contract tests.
 *
 * Directory paths run over the real router: `/clinics`, `/departments`,
 * `/resources`,
 * `/medical-history` (with its required, "EMR id or UUID" `?patient=`),
 * `/referral-companies`, `/drugs/batches` and `/beds/occupancy`. The 422
 * boundary for a missing/garbage `?patient=` is asserted here, where the schema
 * actually runs, alongside the 401/403 gates each path demands.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { env } from "../../../config/env.js";
import { addDays, startOfDayInZone } from "../../../shared/datetime.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { body, data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeAppointment,
  fakeBed,
  fakeClinic,
  fakeDrug,
  fakeDrugBatch,
  fakeMedicalHistoryEntry,
  fakeMembership,
  fakePatient,
  fakeReferralCompany,
  fakeResource,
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

const CLINICS = "/api/v1/clinics";
const DEPARTMENTS = "/api/v1/departments";
const RESOURCES = "/api/v1/resources";
const MEDICAL_HISTORY = "/api/v1/medical-history";
const REFERRAL_COMPANIES = "/api/v1/referral-companies";
const DRUG_BATCHES = "/api/v1/drugs/batches";
const BEDS_OCCUPANCY = "/api/v1/beds/occupancy";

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

/** One minute into the facility's current calendar day (mirrors the service). */
function todayAt(minutes: number): Date {
  const from = startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
  return new Date(from.getTime() + minutes * 60_000);
}

/** Seeds the appointment support cast at `FAC_1` for the scheduling lists. */
function seedScheduling() {
  const { user, session } = login(staffFor("scheduling:read"));
  db.state.users.push(fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." }));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  db.state.clinics.push(fakeClinic({ facilityId: FAC_1 }));
  db.state.resources.push(fakeResource({ facilityId: FAC_1 }));
  return { user, session };
}

/* ----------------------------------------------------------------- clinics */

describe("GET /departments", () => {
  it("returns active, facility-scoped departments to scheduling readers", async () => {
    const { user, session } = seedScheduling();
    const now = new Date();
    db.state.departments.push(
      {
        id: "dept-2",
        facilityId: FAC_1,
        name: "Cardiology",
        code: null,
        description: null,
        active: true,
        sortOrder: 2,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
      {
        id: "dept-1",
        facilityId: FAC_1,
        name: "General Outpatient",
        code: null,
        description: null,
        active: true,
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
      {
        id: "dept-inactive",
        facilityId: FAC_1,
        name: "Inactive",
        code: null,
        description: null,
        active: false,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
      {
        id: "dept-other-facility",
        facilityId: "22222222-2222-4222-8222-222222222222",
        name: "Other facility",
        code: null,
        description: null,
        active: true,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(DEPARTMENTS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string; name: string }>>(res)).toEqual([
      { id: "dept-1", name: "General Outpatient" },
      { id: "dept-2", name: "Cardiology" },
    ]);
  });

  it("answers 403 for a user without scheduling:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(DEPARTMENTS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });
});

describe("GET /clinics", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(CLINICS);
    expect(res.status).toBe(401);
  });

  it("lists clinics with the departments of their live bookings", async () => {
    const { user, session } = seedScheduling();
    db.state.appointments.push(
      fakeAppointment({ facilityId: FAC_1, department: "GOPD" }),
      fakeAppointment({
        id: "a-2",
        facilityId: FAC_1,
        appointmentId: "APT/16/05/0102",
        department: "Internal Medicine",
        startsAt: new Date("2016-05-04T09:00:00Z"),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(CLINICS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    const clinics = data<Array<{ name: string; departments: string[] }>>(res);
    expect(clinics).toEqual([
      { name: "General Outpatient", departments: ["GOPD", "Internal Medicine"] },
    ]);
  });

  it("answers 403 for a user without scheduling:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(CLINICS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the resource does not expose", async () => {
    const { user, session } = login(staffFor("scheduling:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(CLINICS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });
});

/* -------------------------------------------------------------- resources */

describe("GET /resources", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(RESOURCES);
    expect(res.status).toBe(401);
  });

  it("reports each resource's bookings for today", async () => {
    const { user, session } = seedScheduling();
    db.state.appointments.push(
      fakeAppointment({
        facilityId: FAC_1,
        appointmentId: "APT/16/05/0101",
        startsAt: todayAt(5),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(RESOURCES).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<Array<{ id: string; name: string; kind: string; bookedToday: number }>>(res)).toEqual([
      { id: "res-1", name: "Consulting room 3", kind: "Location", bookedToday: 1 },
    ]);
  });
});

/* ---------------------------------------------------------- medical history */

describe("GET /medical-history", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(`${MEDICAL_HISTORY}?patient=EMR/16/05/0001`);
    expect(res.status).toBe(401);
  });

  it("returns one patient's conditions over the real route", async () => {
    const { user, session } = login(staffFor("patients:read"));
    db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
    db.state.medicalHistory.push(fakeMedicalHistoryEntry({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${MEDICAL_HISTORY}?patient=EMR/16/05/0001`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const entries = data<Array<{ id: string; patientEmrId: string; condition: string }>>(res);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ patientEmrId: "EMR/16/05/0001", condition: "Type 2 diabetes mellitus" });
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = login(staffFor("patients:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${MEDICAL_HISTORY}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });

  it("answers 422 when ?patient= is missing entirely", async () => {
    const { user, session } = login(staffFor("patients:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(MEDICAL_HISTORY).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
  });
});

/* ------------------------------------------------------- referral companies */

describe("GET /referral-companies", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(REFERRAL_COMPANIES);
    expect(res.status).toBe(401);
  });

  it("lists the active referral companies", async () => {
    const { user, session } = login(staffFor("referrals:read"));
    db.state.referralCompanies.push(fakeReferralCompany({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(REFERRAL_COMPANIES).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const companies = body<{ data: Array<{ name: string; contactPerson: string; id: string }> }>(res);
    expect(companies.data).toHaveLength(1);
    expect(companies.data[0]).toMatchObject({
      id: "ref-1",
      name: "Lakeside Medical Centre",
      contactPerson: "M. Bello",
    });
  });
});

/* ------------------------------------------------------------- drug batches */

describe("GET /drugs/batches", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(DRUG_BATCHES);
    expect(res.status).toBe(401);
  });

  it("lists dispenseable batches with brand and forceAvailable false", async () => {
    const { user, session } = login(staffFor("pharmacy:read"));
    db.state.drugs.push(fakeDrug({ facilityId: FAC_1 }));
    db.state.drugBatches.push(fakeDrugBatch({ facilityId: FAC_1, expiryDate: addDays(new Date(), 30) }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(DRUG_BATCHES).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const batches = data<
      Array<{ id: string; brand: string; batchNo: string; expiry: string; stock: number; unit: string; forceAvailable: boolean }>
    >(res);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      id: "batch-1",
      brand: "Lasix",
      batchNo: "FX-4471",
      stock: 240,
      unit: "tab",
      forceAvailable: false,
    });
    expect(batches[0]!.expiry).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

/* ------------------------------------------------------------ bed occupancy */

describe("GET /beds/occupancy", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(BEDS_OCCUPANCY);
    expect(res.status).toBe(401);
  });

  it("summarises the bed board", async () => {
    const { user, session } = login(staffFor("inpatient:read"));
    db.state.beds.push(
      fakeBed({ facilityId: FAC_1, id: "bed-1", status: "Occupied" }),
      fakeBed({ facilityId: FAC_1, id: "bed-2", status: "Available" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(BEDS_OCCUPANCY).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<{ total: number; occupied: number; available: number; cleaning: number; reserved: number; percentOccupied: number }>(res)).toEqual({
      total: 2,
      occupied: 1,
      available: 1,
      cleaning: 0,
      reserved: 0,
      percentOccupied: 50,
    });
  });
});