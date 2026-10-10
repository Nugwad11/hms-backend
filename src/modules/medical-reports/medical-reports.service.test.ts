/**
 * Medical-reports service tests — wire mapping, the `reportId` business-id
 * `id`, the nested `notes` (row-UUID ids, `at` ascending), the resolved
 * `referralCompany` name, optional-field omission, `requestedAt` ordering,
 * `?patient=` scoping and tenant scoping for `GET /api/v1/medical-reports`.
 *
 * These drive `src/modules/medical-reports/service.ts` directly through the
 * real `runWithContext` → `withReadTransaction` chain. The fake attaches the
 * patient, the nested `notes` sub-query and the nullable `referralCompany`
 * **before** matching, so the relation filter and the sub-query's order run as
 * they do in SQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listMedicalReports } from "./service.js";
import {
  db,
  fakeMedicalReport,
  fakeMedicalReportNote,
  fakePatient,
  fakeReferralCompany,
} from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

/** The facility-context wrapper every service call runs inside. */
function inFacility<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: "test-request", startedAt: performance.now(), facilityId: "fac-1" },
    fn,
  );
}

/** The medical-reports support cast: the seed patient, or more when scoping needs them. */
function seedReports(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* ------------------------------------------------------- listMedicalReports */

describe("listMedicalReports", () => {
  it("maps a report to the wire — business-id id and embedded patient", async () => {
    seedReports();
    db.state.medicalReports.push(fakeMedicalReport());

    const rows = await inFacility(() => listMedicalReports({}));

    expect(rows).toEqual([
      {
        // The `MR/YY/MM/NNNN` business id — never the row UUID.
        id: "MR/16/05/0601",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        businessCentre: "Occupational Health",
        medicalExam: "Pre-employment medical examination",
        requestNote: "Employment clearance requested by employer",
        referredBy: "Human Resources, Lakeside",
        state: "Open",
        requestedAt: "2016-05-03T10:00:00.000Z",
      },
    ]);
    expect(rows[0]).not.toHaveProperty("notes");
    expect(rows[0]).not.toHaveProperty("referralCompany");
  });

  it("nests notes with the row UUID and ISO timestamp, oldest first", async () => {
    seedReports();
    db.state.medicalReports.push(fakeMedicalReport());
    db.state.medicalReportNotes.push(
      fakeMedicalReportNote({
        id: "mrn-2",
        body: "Second note",
        at: new Date("2016-05-02T16:00:00Z"),
      }),
      fakeMedicalReportNote({ body: "First note", at: new Date("2016-05-02T09:00:00Z") }),
    );

    const rows = await inFacility(() => listMedicalReports({}));

    expect(rows[0]!.notes).toEqual([
      { id: "mrn-1", body: "First note", at: "2016-05-02T09:00:00.000Z" },
      { id: "mrn-2", body: "Second note", at: "2016-05-02T16:00:00.000Z" },
    ]);
  });

  it("resolves referralCompany to the related company's name", async () => {
    seedReports();
    db.state.referralCompanies.push(fakeReferralCompany());
    db.state.medicalReports.push(fakeMedicalReport({ referralCompanyId: "ref-1" }));

    const rows = await inFacility(() => listMedicalReports({}));

    expect(rows[0]!.referralCompany).toBe("Lakeside Medical Centre");
  });

  it("omits optional fields when their columns are null — never null", async () => {
    seedReports();
    db.state.medicalReports.push(
      fakeMedicalReport({ requestNote: null, referredBy: null, referralCompanyId: null }),
    );

    const rows = await inFacility(() => listMedicalReports({}));

    expect(rows[0]).not.toHaveProperty("requestNote");
    expect(rows[0]).not.toHaveProperty("referredBy");
    expect(rows[0]).not.toHaveProperty("referralCompany");
  });

  it("returns reports newest-requested first, id breaking ties", async () => {
    seedReports();
    db.state.medicalReports.push(
      fakeMedicalReport({ id: "mr-1", reportId: "MR/16/05/0601", requestedAt: new Date("2016-05-01T08:00:00Z") }),
      fakeMedicalReport({ id: "mr-2", reportId: "MR/16/05/0602", requestedAt: new Date("2016-05-03T08:00:00Z") }),
      // Same instant as mr-2: the row UUID decides, so the order is total.
      fakeMedicalReport({ id: "mr-3", reportId: "MR/16/05/0603", requestedAt: new Date("2016-05-03T08:00:00Z") }),
    );

    const rows = await inFacility(() => listMedicalReports({}));

    // 05-03 ties broken by `id DESC` (mr-3 before mr-2), then the older 05-01.
    expect(rows.map((r) => r.id)).toEqual([
      "MR/16/05/0603",
      "MR/16/05/0602",
      "MR/16/05/0601",
    ]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedReports([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.medicalReports.push(
      fakeMedicalReport(),
      fakeMedicalReport({ id: "mr-2", reportId: "MR/16/05/0602", patientId: P2 }),
    );

    const byEmr = await inFacility(() =>
      listMedicalReports({ patient: "EMR/16/05/0002" }),
    );
    const byUuid = await inFacility(() => listMedicalReports({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["MR/16/05/0602"]);
    expect(byUuid.map((r) => r.id)).toEqual(["MR/16/05/0602"]);
  });

  it("keeps a deleted patient's reports off the list — the EMR branch requires a live patient", async () => {
    seedReports([fakePatient({ deletedAt: new Date("2016-06-01T00:00:00Z") })]);
    db.state.medicalReports.push(fakeMedicalReport());

    const rows = await inFacility(() =>
      listMedicalReports({ patient: "EMR/16/05/0001" }),
    );

    expect(rows).toEqual([]);
  });

  it("keeps another facility's reports off the list", async () => {
    seedReports();
    db.state.medicalReports.push(
      fakeMedicalReport(),
      fakeMedicalReport({ id: "mr-2", reportId: "MR/16/05/0602", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listMedicalReports({}));

    expect(rows.map((r) => r.id)).toEqual(["MR/16/05/0601"]);
  });
});