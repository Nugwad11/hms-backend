/**
 * Directory service tests — wire mapping, filters, and tenant scoping for the
 * six §1.2 reference endpoints.
 *
 * These drive `src/modules/directory/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches the `drug`
 * (for a batch) and the `patient` (for a medical-history row) before matching,
 * so relation filters like `drug: { active: true }` and
 * `patient: { emrId, deletedAt: null }` run the same way they do in SQL.
 *
 * "Today" comes from the shared definition (`startOfDayInZone` in the facility
 * timezone), and the tests derive the same bounds, so `bookedToday` and the
 * batch expiry floor are deterministic at any wall-clock time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { env } from "../../config/env.js";
import { addDays, startOfDayInZone, toDateKey } from "../../shared/datetime.js";
import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import {
  bedOccupancy,
  listClinics,
  listDrugBatches,
  listMedicalHistory,
  listReferralCompanies,
  listResources,
} from "./service.js";
import {
  db,
  fakeAppointment,
  fakeBed,
  fakeClinic,
  fakeDrug,
  fakeDrugBatch,
  fakeMedicalHistoryEntry,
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

/** The facility calendar day, as UTC instants — mirrors service's `todayBounds`. */
function todayBounds(): { from: Date; to: Date } {
  const from = startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
  return { from, to: addDays(from, 1) };
}

/** One minute into the current business day, for booking seeds. */
function todayAt(minutes: number): Date {
  return new Date(todayBounds().from.getTime() + minutes * 60_000);
}

function inFacility<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: "test-request", startedAt: performance.now(), facilityId: "fac-1" },
    fn,
  );
}

/** The appointment support cast for anything that queries `appointments`. */
function seedAppointmentCast(patients = [fakePatient()]) {
  db.reset({
    users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
    patients,
    clinics: [fakeClinic()],
    resources: [fakeResource()],
  });
}

beforeEach(() => {
  db.reset();
});

/* ----------------------------------------------------------------- clinics */

describe("listClinics", () => {
  it("maps name and the distinct, sorted departments of its live bookings", async () => {
    seedAppointmentCast([fakePatient(), fakePatient({ id: "p-2", emrId: "EMR/16/05/0002" })]);
    db.state.appointments.push(
      fakeAppointment({ id: "a-1", department: "GOPD" }),
      fakeAppointment({
        id: "a-2",
        appointmentId: "APT/16/05/0102",
        patientId: "p-2",
        department: "Cardiology",
        startsAt: new Date("2016-05-04T09:00:00Z"),
      }),
      fakeAppointment({
        id: "a-3",
        appointmentId: "APT/16/05/0103",
        patientId: "p-2",
        department: "GOPD",
        startsAt: new Date("2016-05-04T10:00:00Z"),
      }),
    );

    const clinics = await inFacility(() => listClinics());

    expect(clinics).toEqual([{ name: "General Outpatient", departments: ["Cardiology", "GOPD"] }]);
  });

  it("excludes an inactive clinic and a cancelled booking's department", async () => {
    seedAppointmentCast();
    db.state.clinics.push(fakeClinic({ id: "cl-2", name: "Specialist Clinic", active: false }));
    db.state.appointments.push(
      fakeAppointment({ id: "a-1", department: "GOPD" }),
      fakeAppointment({
        id: "a-2",
        appointmentId: "APT/16/05/0102",
        clinicId: "cl-2",
        department: "Cardiology",
        startsAt: new Date("2016-05-04T09:00:00Z"),
      }),
      fakeAppointment({
        id: "a-3",
        appointmentId: "APT/16/05/0103",
        department: "Oncology",
        startsAt: new Date("2016-05-04T10:00:00Z"),
        cancelledAt: new Date("2016-05-04T11:00:00Z"),
      }),
    );

    const clinics = await inFacility(() => listClinics());

    expect(clinics).toEqual([{ name: "General Outpatient", departments: ["GOPD"] }]);
  });

  it("is scoped to the ambient facility", async () => {
    seedAppointmentCast();
    db.state.appointments.push(
      fakeAppointment({ id: "a-1", department: "GOPD" }),
      fakeAppointment({ id: "a-2", facilityId: "fac-2", appointmentId: "APT/99/99/0999", department: "Cardiology" }),
    );

    const clinics = await inFacility(() => listClinics());

    expect(clinics).toEqual([{ name: "General Outpatient", departments: ["GOPD"] }]);
  });
});

/* --------------------------------------------------------------- resources */

describe("listResources", () => {
  it("counts today's non-cancelled bookings per resource, ordered by sortOrder", async () => {
    seedAppointmentCast([
      fakePatient(),
      fakePatient({ id: "p-2", emrId: "EMR/16/05/0002" }),
      fakePatient({ id: "p-3", emrId: "EMR/16/05/0003" }),
    ]);
    db.state.resources.push(fakeResource({ id: "res-2", name: "MRI Machine", kind: "Device", sortOrder: 1 }));
    db.state.appointments.push(
      fakeAppointment({ id: "a-1", startsAt: todayAt(0) }),
      fakeAppointment({
        id: "a-2",
        appointmentId: "APT/16/05/0102",
        patientId: "p-2",
        startsAt: todayAt(30),
      }),
      fakeAppointment({
        id: "a-3",
        appointmentId: "APT/16/05/0103",
        patientId: "p-3",
        roomResourceId: "res-2",
        startsAt: todayAt(60),
      }),
      // Cancelled the same day: must not count.
      fakeAppointment({
        id: "a-4",
        appointmentId: "APT/16/05/0104",
        patientId: "p-3",
        startsAt: todayAt(90),
        cancelledAt: todayAt(120),
      }),
      // A previous day's booking: must not count.
      fakeAppointment({
        id: "a-5",
        appointmentId: "APT/16/05/0105",
        patientId: "p-3",
        startsAt: new Date(todayBounds().from.getTime() - 60_000),
      }),
    );

    const resources = await inFacility(() => listResources());

    expect(resources).toEqual([
      { id: "res-1", name: "Consulting room 3", kind: "Location", bookedToday: 2 },
      { id: "res-2", name: "MRI Machine", kind: "Device", bookedToday: 1 },
    ]);
  });

  it("excludes resources that are not available", async () => {
    seedAppointmentCast();
    db.state.resources.push(fakeResource({ id: "res-2", name: "CT Scanner", kind: "Device", available: false, sortOrder: 1 }));

    const resources = await inFacility(() => listResources());

    expect(resources.map((r) => r.id)).toEqual(["res-1"]);
  });
});

/* ---------------------------------------------------------- medical history */

describe("listMedicalHistory", () => {
  const p2 = "00000000-0000-4000-8000-000000000002";

  function seedHistory() {
    db.reset({
      users: [fakeUser()],
      patients: [fakePatient(), fakePatient({ id: p2, emrId: "EMR/16/05/0002" })],
      medicalHistory: [
        fakeMedicalHistoryEntry({ id: "mh-1", since: "2012-06-10", status: "Chronic" }),
        fakeMedicalHistoryEntry({ id: "mh-2", since: "2014-02-18", status: "Active", notes: null }),
      ],
    });
  }

  it("maps the wire shape, onset-first, and omits a null note", async () => {
    seedHistory();

    const entries = await inFacility(() => listMedicalHistory({ patient: "EMR/16/05/0001" }));

    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      id: "mh-1",
      patientEmrId: "EMR/16/05/0001",
      condition: "Type 2 diabetes mellitus",
      since: "2012-06-10",
      status: "Chronic",
      notes: "Poorly controlled on oral hypoglycaemics.",
      recordedAt: "2012-06-10T10:00:00.000Z",
    });
    expect(entries[1]!.notes).toBeUndefined();
  });

  it("accepts a patient UUID and never surfaces a retired superseded version", async () => {
    seedHistory();
    db.state.medicalHistory.push(
      fakeMedicalHistoryEntry({
        id: "mh-3",
        retiredAt: new Date("2016-04-01T00:00:00Z"),
        retiredReason: "duplicate",
      }),
      fakeMedicalHistoryEntry({
        id: "mh-4",
        effectiveTo: new Date("2016-04-01T00:00:00Z"),
      }),
    );

    const entries = await inFacility(() => listMedicalHistory({ patient: p2 }));

    expect(entries.map((e) => e.id)).toEqual([]);
  });

  it("excludes a deleted patient's history (EMR branch)", async () => {
    seedHistory();
    const patient = db.state.patients.find((p) => p.id === "p-1") ?? fakePatient();
    patient.deletedAt = new Date();

    const entries = await inFacility(() => listMedicalHistory({ patient: "EMR/16/05/0001" }));

    expect(entries).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedHistory();
    db.state.patients.push(fakePatient({ id: "p-9", facilityId: "fac-2", emrId: "EMR/99/99/9999" }));
    db.state.medicalHistory.push(
      fakeMedicalHistoryEntry({ id: "mh-9", facilityId: "fac-2", patientId: "p-9" }),
    );

    const entries = await inFacility(() => listMedicalHistory({ patient: "EMR/16/05/0001" }));

    expect(entries.map((e) => e.id)).toEqual(["mh-1", "mh-2"]);
  });
});

/* ------------------------------------------------------- referral companies */

describe("listReferralCompanies", () => {
  it("maps active companies by name and omits a null address", async () => {
    db.reset({
      referralCompanies: [
        fakeReferralCompany({ id: "ref-1", name: "Lakeside Medical Centre" }),
        fakeReferralCompany({
          id: "ref-2",
          name: "Alpha Health Partners",
          contactPerson: "Dr. N. Obi",
          phone: "+234 1 555 0199",
          email: "partners@alpha.example",
        }),
        fakeReferralCompany({ id: "ref-3", name: "Retired Referrer", active: false }),
        fakeReferralCompany({ id: "ref-4", name: "Other Branch", facilityId: "fac-2" }),
      ],
    });

    const companies = await inFacility(() => listReferralCompanies());

    expect(companies).toEqual([
      {
        id: "ref-2",
        name: "Alpha Health Partners",
        contactPerson: "Dr. N. Obi",
        phone: "+234 1 555 0199",
        email: "partners@alpha.example",
      },
      {
        id: "ref-1",
        name: "Lakeside Medical Centre",
        contactPerson: "M. Bello",
        phone: "+234 800 000 0000",
        email: "referrals@lakeside.example",
      },
    ]);
  });
});

/* ------------------------------------------------------------- drug batches */

describe("listDrugBatches", () => {
  const expiry = (daysFromNow: number): Date => {
    const { from } = todayBounds();
    return new Date(from.getTime() + daysFromNow * 86_400_000);
  };

  it("lists only unexpired, stocked, active-formulary batches, FEFO first", async () => {
    db.reset({
      drugs: [
        fakeDrug({ id: "drug-1" }),
        fakeDrug({ id: "drug-2", generic: "Ceftriaxone", brand: "Rocephin", unit: "vial" }),
        fakeDrug({ id: "drug-3", brand: "Retired Drug", active: false }),
      ],
      drugBatches: [
        fakeDrugBatch({ id: "batch-1", drugId: "drug-1", batchNo: "FX-4471", expiryDate: expiry(700), stock: 240 }),
        fakeDrugBatch({ id: "batch-2", drugId: "drug-1", batchNo: "FX-4502", expiryDate: expiry(100), stock: 18 }),
        fakeDrugBatch({ id: "batch-3", drugId: "drug-1", batchNo: "FX-0", expiryDate: expiry(200), stock: 0 }),
        fakeDrugBatch({ id: "batch-4", drugId: "drug-1", batchNo: "FX-PAST", expiryDate: expiry(-5), stock: 300 }),
        fakeDrugBatch({ id: "batch-5", drugId: "drug-2", batchNo: "RC-3391", expiryDate: expiry(900), stock: 62 }),
        fakeDrugBatch({ id: "batch-6", drugId: "drug-3", batchNo: "RD-1", expiryDate: expiry(300), stock: 50 }),
        fakeDrugBatch({ id: "batch-7", facilityId: "fac-2", drugId: "drug-1", batchNo: "FX-OTHER", expiryDate: expiry(50), stock: 5 }),
      ],
    });

    const batches = await inFacility(() => listDrugBatches());

    expect(batches.map((b) => b.batchNo)).toEqual(["FX-4502", "FX-4471", "RC-3391"]);
    expect(batches[0]).toEqual({
      id: "batch-2",
      brand: "Lasix",
      batchNo: "FX-4502",
      expiry: toDateKey(expiry(100)),
      stock: 18,
      unit: "tab",
      forceAvailable: false,
    });
    expect(batches[2]!.brand).toBe("Rocephin");
    expect(batches[2]!.unit).toBe("vial");
  });

  it("treats a batch expiring at the start of today as still dispenseable", async () => {
    const { from } = todayBounds();
    db.reset({
      drugs: [fakeDrug()],
      drugBatches: [fakeDrugBatch({ id: "batch-1", expiryDate: from })],
    });

    const batches = await inFacility(() => listDrugBatches());

    expect(batches.map((b) => b.batchNo)).toEqual(["FX-4471"]);
  });
});

/* ------------------------------------------------------------ bed occupancy */

describe("bedOccupancy", () => {
  it("sums the four statuses and rounds the occupied percentage", async () => {
    db.reset({
      beds: [
        fakeBed({ id: "bed-1", label: "MW-01", status: "Occupied" }),
        fakeBed({ id: "bed-2", label: "MW-02", status: "Occupied" }),
        fakeBed({ id: "bed-3", label: "MW-03", status: "Available" }),
        fakeBed({ id: "bed-4", label: "MW-04", status: "Cleaning" }),
        fakeBed({ id: "bed-5", label: "MW-05", status: "Reserved" }),
        fakeBed({ id: "bed-6", label: "MW-06", status: "Occupied", active: false }),
        fakeBed({ id: "bed-7", label: "SW-01", status: "Occupied", facilityId: "fac-2" }),
      ],
    });

    const occupancy = await inFacility(() => bedOccupancy());

    expect(occupancy).toEqual({
      total: 5,
      occupied: 2,
      available: 1,
      cleaning: 1,
      reserved: 1,
      percentOccupied: 40,
    });
  });

  it("reads zero rather than dividing by zero on an empty ward", async () => {
    const occupancy = await inFacility(() => bedOccupancy());

    expect(occupancy).toEqual({
      total: 0,
      occupied: 0,
      available: 0,
      cleaning: 0,
      reserved: 0,
      percentOccupied: 0,
    });
  });
});