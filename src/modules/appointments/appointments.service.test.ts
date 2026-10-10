/**
 * Appointments service tests — wire mapping, filtering, and tenant scoping.
 *
 * These drive `src/modules/appointments/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake resolves the five
 * relations (patient/clinic/clinician/room/referralCompany) before matching, so
 * a `?patient=` filter over a relation works the same way it does in SQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listAppointments, listMissedAppointments } from "./service.js";
import {
  db,
  fakeAppointment,
  fakeClinic,
  fakePatient,
  fakeReferralCompany,
  fakeResource,
  fakeUser,
} from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

/** `T("08:30")` → `2016-05-04T08:30:00Z` (hhmm already carries HH:MM). */
const T = (hhmm: string): Date => new Date(`2016-05-04T${hhmm}:00Z`);

function inFacility<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: "test-request", startedAt: performance.now(), facilityId: "fac-1" },
    fn,
  );
}

/** The mock's supporting cast: the clinician `u-2`, `cl-1`, `res-1`, `ref-1`. */
function seedCast(patients = [fakePatient()]) {
  db.reset({
    users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
    patients,
    clinics: [fakeClinic()],
    resources: [fakeResource()],
    referralCompanies: [fakeReferralCompany()],
  });
}

beforeEach(() => {
  db.reset();
});

/* ---------------------------------------------------------------- mapping */

describe("listAppointments wire mapping", () => {
  it("resolves the five relations and the appointment row onto the wire shape", async () => {
    seedCast();
    db.state.appointments.push(
      fakeAppointment({ referredBy: "Dr. B. Adeyemi", referralCompanyId: "ref-1" }),
    );

    const page = await inFacility(() => listAppointments({ limit: 10 }));

    expect(page.data).toHaveLength(1);
    const a = page.data[0]!;
    expect(a.id).toBe("APT/16/05/0101");
    expect(a.patientEmrId).toBe("EMR/16/05/0001");
    expect(a.patientName).toBe("Amara Okonkwo");
    expect(a.clinic).toBe("General Outpatient");
    expect(a.department).toBe("GOPD");
    expect(a.clinician).toBe("Dr. Aminu Okonkwo");
    expect(a.room).toBe("Consulting room 3");
    expect(a.type).toBe("Follow up visit");
    expect(a.state).toBe("Confirmed");
    expect(a.start).toBe("2016-05-04T08:00:00.000Z");
    expect(a.durationMinutes).toBe(20);
    expect(a.walkIn).toBe(false);
    expect(a.referredBy).toBe("Dr. B. Adeyemi");
    expect(a.referralCompany).toBe("Lakeside Medical Centre");
    expect(a.checkedIn).toBe(true);
  });

  it("sends null for unset clinic/department/clinician and omits absent optionals", async () => {
    db.reset({
      users: [fakeUser()],
      patients: [fakePatient()],
      appointments: [
        fakeAppointment({
          clinicId: null,
          clinicianId: null,
          roomResourceId: null,
          department: null,
          referredBy: null,
          referralCompanyId: null,
        }),
      ],
    });

    const a = (await inFacility(() => listAppointments({ limit: 1 }))).data[0]!;

    expect(a.clinic).toBeNull();
    expect(a.department).toBeNull();
    expect(a.clinician).toBeNull();
    expect(a.room).toBeUndefined();
    expect(a.referredBy).toBeUndefined();
    expect(a.referralCompany).toBeUndefined();
  });
});

/* ---------------------------------------------------------------- list */

describe("listAppointments", () => {
  it("orders chronologically and paginates by keyset cursor", async () => {
    db.reset({
      users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      patients: [fakePatient(), fakePatient({ id: "p-2", emrId: "EMR/16/05/0002" })],
      appointments: [
        fakeAppointment({ id: "a-1", patientId: "p-1", startsAt: T("08:00") }),
        fakeAppointment({ id: "a-2", appointmentId: "APT/16/05/0102", patientId: "p-2", startsAt: T("08:30") }),
        fakeAppointment({ id: "a-3", appointmentId: "APT/16/05/0103", patientId: "p-1", startsAt: T("09:15") }),
      ],
    });

    const first = await inFacility(() => listAppointments({ limit: 2 }));

    expect(first.data.map((a) => a.id)).toEqual(["APT/16/05/0101", "APT/16/05/0102"]);
    expect(first.meta.hasMore).toBe(true);
    expect(first.meta.nextCursor).toBeTypeOf("string");

    const second = await inFacility(() =>
      listAppointments({ limit: 2, cursor: first.meta.nextCursor ?? undefined }),
    );

    expect(second.data.map((a) => a.id)).toEqual(["APT/16/05/0103"]);
    expect(second.meta.hasMore).toBe(false);
    expect(second.meta.nextCursor).toBeNull();
  });

  it("never surfaces a cancelled booking", async () => {
    db.reset({
      users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      patients: [fakePatient()],
      appointments: [
        fakeAppointment({ id: "a-1" }),
        fakeAppointment({
          id: "a-2",
          appointmentId: "APT/16/05/0102",
          cancelledAt: new Date("2016-05-03T10:00:00Z"),
        }),
      ],
    });

    const page = await inFacility(() => listAppointments({ limit: 10 }));

    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0101"]);
  });

  it("filters by patient EMR id, excluding a deleted patient's rows", async () => {
    db.reset({
      users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      patients: [fakePatient(), fakePatient({ id: "p-2", emrId: "EMR/16/05/0002" })],
      appointments: [
        fakeAppointment({ id: "a-1", patientId: "p-1" }),
        fakeAppointment({ id: "a-2", appointmentId: "APT/16/05/0102", patientId: "p-2", startsAt: T("09:00") }),
      ],
    });

    const page = await inFacility(() => listAppointments({ limit: 10, patient: "EMR/16/05/0002" }));
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0102"]);

    // The same id after a soft delete must not resolve.
    const deleted =
      db.state.patients.find((p) => p.id === "p-2") ?? fakePatient({ id: "p-2", emrId: "EMR/16/05/0002" });
    deleted.deletedAt = new Date();
    const empty = await inFacility(() => listAppointments({ limit: 10, patient: "EMR/16/05/0002" }));
    expect(empty.data.map((a) => a.id)).toEqual([]);
  });

  it("filters by patient UUID (ADR-004: accept either identifier on input)", async () => {
    const patientUuid = "00000000-0000-4000-8000-000000000001";
    seedCast();
    db.state.appointments.push(
      fakeAppointment({ id: "a-1" }),
      fakeAppointment({ id: "a-2", appointmentId: "APT/16/05/0102", patientId: patientUuid, startsAt: T("09:00") }),
      fakeAppointment({ id: "a-3", appointmentId: "APT/16/05/0103", patientId: patientUuid, startsAt: T("09:30") }),
    );
    db.state.patients.push(fakePatient({ id: patientUuid, emrId: "EMR/16/05/0009" }));

    const page = await inFacility(() => listAppointments({ limit: 10, patient: patientUuid }));
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0102", "APT/16/05/0103"]);
  });

  it("is scoped to the ambient facility", async () => {
    db.reset({
      users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      patients: [fakePatient()],
      appointments: [
        fakeAppointment({ id: "a-1" }),
        fakeAppointment({ id: "a-2", facilityId: "fac-2", appointmentId: "APT/99/99/0999", startsAt: T("09:00") }),
      ],
    });

    const page = await inFacility(() => listAppointments({ limit: 10 }));
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0101"]);
  });
});

/* -------------------------------------------------------- loss follow-ups */

describe("listMissedAppointments", () => {
  it("returns only missed, non-cancelled appointments", async () => {
    db.reset({
      users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
      patients: [fakePatient()],
      appointments: [
        fakeAppointment({ id: "a-1", state: "Missed" }),
        fakeAppointment({ id: "a-2", appointmentId: "APT/16/05/0102", state: "Confirmed", startsAt: T("09:00") }),
        fakeAppointment({ id: "a-3", appointmentId: "APT/16/05/0103", state: "Unconfirmed", startsAt: T("10:00") }),
        fakeAppointment({
          id: "a-4",
          appointmentId: "APT/16/05/0104",
          state: "Missed",
          startsAt: T("11:00"),
          cancelledAt: new Date("2016-05-04T06:00:00Z"),
        }),
      ],
    });

    const page = await inFacility(() => listMissedAppointments({ limit: 10 }));
    expect(page.data.map((a) => a.id)).toEqual(["APT/16/05/0101"]);
  });
});