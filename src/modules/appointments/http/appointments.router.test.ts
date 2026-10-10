/**
 * Appointments HTTP contract tests.
 *
 * Both §1.2 endpoints are exercised over the real router: the booking grid
 * (`GET /api/v1/appointments`, `?patient=` filter) and the loss-follow-ups
 * surface (`GET /api/v1/appointments/loss-follow-ups`). The filter's "accept
 * either identifier" rule and the 422 boundary for garbage are asserted here,
 * where the schema actually runs.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import type { Paginated } from "../../../shared/pagination.js";
import { body, problem } from "../../../test-support/http.js";
import {
  db,
  fakeAppointment,
  fakeClinic,
  fakeMembership,
  fakePatient,
  fakeResource,
  fakeSession,
  fakeUser,
  type FakeAppointmentRow,
  type FakeUser,
} from "../../../test-support/fake-db.js";
import type { AppointmentWire } from "../schemas.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const BASE = "/api/v1/appointments";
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

/** A user whose only grant is `scheduling:read`. */
function receptionist(overrides: Partial<FakeUser> = {}): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "receptionist",
          rolePermissions: [{ permission: { key: "scheduling:read" } }],
        },
      },
    ],
    ...overrides,
  });
}

function receptionistWithWrite(overrides: Partial<FakeUser> = {}): FakeUser {
  return receptionist({
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "receptionist",
          rolePermissions: [
            { permission: { key: "scheduling:read" } },
            { permission: { key: "scheduling:write" } },
          ],
        },
      },
    ],
    ...overrides,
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

/**
 * Seeds the live session, the appointment support cast and the booking rows,
 * all at `FAC_1` (the token's facility, and therefore the ambient one). Returns
 * what a test needs to mint its own token.
 */
function seedReady(appointments: FakeAppointmentRow[] = []) {
  const user = receptionist();
  const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user, fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
    patients: [fakePatient({ facilityId: FAC_1 })],
    clinics: [fakeClinic({ facilityId: FAC_1 })],
    resources: [fakeResource({ facilityId: FAC_1 })],
    appointments: appointments.map((a) => ({ ...a, facilityId: FAC_1 })),
  });
  return { user, session };
}

/* --------------------------------------------------------------- the list */

describe("GET /appointments", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(401);
  });

  it("paginates the booking grid chronologically", async () => {
    const { user, session } = seedReady([
      fakeAppointment({ id: "a-1" }),
      fakeAppointment({ id: "a-2", appointmentId: "APT/16/05/0102", startsAt: new Date("2016-05-04T08:30:00Z") }),
      fakeAppointment({ id: "a-3", appointmentId: "APT/16/05/0103", startsAt: new Date("2016-05-04T09:15:00Z") }),
    ]);
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(`${BASE}?limit=2`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    const page = body<Paginated<AppointmentWire>>(res);
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0101", "APT/16/05/0102"]);
    expect(page.meta.limit).toBe(2);
    expect(page.meta.hasMore).toBe(true);
    expect(page.meta.nextCursor).toBeTypeOf("string");
  });

  it("narrows by ?patient= to one patient's appointments", async () => {
    const { user, session } = seedReady([
      fakeAppointment({ id: "a-1", patientId: "p-1" }),
      fakeAppointment({
        id: "a-2",
        appointmentId: "APT/16/05/0102",
        patientId: "00000000-0000-4000-8000-00000000000b",
        startsAt: new Date("2016-05-04T09:00:00Z"),
      }),
    ]);
    db.state.patients.push(
      fakePatient({
        id: "00000000-0000-4000-8000-00000000000b",
        facilityId: FAC_1,
        emrId: "EMR/16/05/0002",
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${BASE}?patient=EMR/16/05/0002`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const page = body<Paginated<AppointmentWire>>(res);
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0102"]);
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedReady();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${BASE}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });

  it("answers 403 for a user without scheduling:read", async () => {
    const user = receptionist({ roleBindings: [] });
    const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
    db.reset({
      users: [user],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
    });
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(`${BASE}?limit=1`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 400 when the POST body is empty", async () => {
    const { user, session } = seedReady([fakeAppointment({ id: "a-1" })]);
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(BASE).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(400);
    expect(problem(res).code).toBe("bad_request");
  });
});

/* --------------------------------------------------------- loss follow-ups */

describe("GET /appointments/loss-follow-ups", () => {
  it("returns only missed appointments, over the real route", async () => {
    const { user, session } = seedReady([
      fakeAppointment({ id: "a-1", state: "Missed" }),
      fakeAppointment({
        id: "a-2",
        appointmentId: "APT/16/05/0102",
        state: "Confirmed",
        startsAt: new Date("2016-05-04T09:00:00Z"),
      }),
      fakeAppointment({
        id: "a-3",
        appointmentId: "APT/16/05/0103",
        state: "Missed",
        startsAt: new Date("2016-05-04T10:00:00Z"),
      }),
    ]);
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(`${BASE}/loss-follow-ups`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const page = body<Paginated<AppointmentWire>>(res);
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0101", "APT/16/05/0103"]);
  });
});

/* ----------------------------------------------------------- create booking */

describe("POST /appointments", () => {
  it("creates a confirmed appointment and returns the created wire record", async () => {
    const user = receptionistWithWrite();
    const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
    db.reset({
      users: [user, fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
      patients: [fakePatient({ facilityId: FAC_1, emrId: "EMR/16/05/0002" })],
      clinics: [fakeClinic({ facilityId: FAC_1, id: "cl-1", name: "General Outpatient" })],
      resources: [fakeResource({ facilityId: FAC_1, id: "res-1", name: "Consulting room 3" })],
    });
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(BASE)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patientEmrId: "EMR/16/05/0002",
        clinicId: "cl-1",
        clinicianId: "u-2",
        roomResourceId: "res-1",
        department: "GOPD",
        appointmentType: "Follow up visit",
        state: "Confirmed",
        startsAt: "2016-05-04T10:00:00.000Z",
        durationMinutes: 20,
        walkIn: false,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.patientEmrId).toBe("EMR/16/05/0002");
    expect(res.body.data.clinic).toBe("General Outpatient");
    expect(res.body.data.state).toBe("Confirmed");
    expect(res.body.data.id).toMatch(/^APT\/16\/05\//);
  });

  it("answers 403 when the actor lacks scheduling:write", async () => {
    const user = receptionist({
      roleBindings: [
        {
          role: {
            id: "role-nurse",
            key: "nurse",
            rolePermissions: [{ permission: { key: "scheduling:read" } }],
          },
        },
      ],
    });
    const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
    db.reset({
      users: [user],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
      patients: [fakePatient({ facilityId: FAC_1 })],
    });
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(BASE)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patientEmrId: "EMR/16/05/0001",
        appointmentType: "Regular visit",
        startsAt: "2016-05-04T11:00:00.000Z",
      });

    expect(res.status).toBe(403);
  });
});