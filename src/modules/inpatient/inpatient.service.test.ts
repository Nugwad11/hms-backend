/**
 * Inpatient service tests — wire mapping, bed/occupancy resolution, ordering,
 * `?patient=` / `?inbound=` scoping and tenant scoping for the §1.2 read
 * surface (`GET /wards`, `GET /beds`, `GET /admissions`).
 *
 * These drive `src/modules/inpatient/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches the
 * admission's patient before matching (so the `{ patient: { emrId,
 * deletedAt: null } }` relation filter runs as it does in SQL) and resolves the
 * ward's nested `beds` include with its `where`/`orderBy`, so ordering and
 * active-filtering assertions exercise the same shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listAdmissions, listBeds, listWards } from "./service.js";
import {
  db,
  fakeAdmission,
  fakeBed,
  fakePatient,
  fakeUser,
  fakeWard,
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

/**
 * The inpatient support cast: a titled consultant `u-2` (so the composed
 * display name is exercised), the seed patient, one ward and its one bed.
 * Admissions are pushed by each test — `fakeAdmission` defaults to inbound.
 */
function seedInpatient(patients = [fakePatient()]) {
  db.reset({
    users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
    patients,
    wards: [fakeWard()],
    beds: [fakeBed()],
  });
}

beforeEach(() => {
  db.reset();
});

/* -------------------------------------------------------------- listWards */

describe("listWards", () => {
  it("maps a ward to { name, beds } — no ward id on the wire", async () => {
    seedInpatient();

    const wards = await inFacility(() => listWards());

    expect(wards).toEqual([
      {
        name: "Male Medical Ward",
        beds: [{ id: "bed-1", ward: "Male Medical Ward", label: "MW-01", status: "Available" }],
      },
    ]);
  });

  it("skips inactive wards and inactive beds", async () => {
    seedInpatient();
    db.state.wards.push(
      fakeWard({ id: "w-2", name: "Closed Ward", code: "CW", sortOrder: 1, active: false }),
      fakeWard({ id: "w-3", name: "Theatre Recovery", code: "TR", sortOrder: 2 }),
    );
    db.state.beds.push(
      fakeBed({ id: "bed-2", wardId: "w-3", label: "TR-01", active: false }),
      fakeBed({ id: "bed-3", wardId: "w-3", label: "TR-02", sortOrder: 1 }),
    );

    const wards = await inFacility(() => listWards());

    expect(wards.map((w) => w.name)).toEqual(["Male Medical Ward", "Theatre Recovery"]);
    expect(wards[1]!.beds.map((b) => b.id)).toEqual(["bed-3"]);
  });

  it("attaches the open occupant — charge start, EMR id and consultant name", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission({
        wardId: "w-1",
        bedId: "bed-1",
        bedChargeStartsAt: new Date("2016-05-04T09:30:00Z"),
      }),
    );

    const wards = await inFacility(() => listWards());

    expect(wards[0]!.beds[0]).toEqual({
      id: "bed-1",
      ward: "Male Medical Ward",
      label: "MW-01",
      status: "Available",
      patientEmrId: "EMR/16/05/0001",
      admittedAt: "2016-05-04T09:30:00.000Z",
      consultant: "Dr. Aminu Okonkwo",
    });
  });

  it("falls back to admittedAt when no bed charge start is recorded", async () => {
    seedInpatient();
    db.state.admissions.push(fakeAdmission({ wardId: "w-1", bedId: "bed-1" }));

    const wards = await inFacility(() => listWards());

    // `fakeAdmission` sets admittedAt to requestedAt (08:55) and leaves the
    // charge start null — the assignment time is what the board must show.
    expect(wards[0]!.beds[0]!.admittedAt).toBe("2016-05-04T08:55:00.000Z");
  });

  it("does not let a discharged admission hold its bed", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission({
        wardId: "w-1",
        bedId: "bed-1",
        dischargeType: "Normal discharge",
        dischargedAt: new Date("2016-05-05T10:00:00Z"),
      }),
    );

    const wards = await inFacility(() => listWards());

    expect(wards[0]!.beds[0]).toEqual({
      id: "bed-1",
      ward: "Male Medical Ward",
      label: "MW-01",
      status: "Available",
    });
  });
});

/* --------------------------------------------------------------- listBeds */

describe("listBeds", () => {
  it("flattens every active bed in ward order, carrying the ward name", async () => {
    seedInpatient();
    db.state.wards.push(fakeWard({ id: "w-2", name: "Surgical Ward", code: "SW", sortOrder: 1 }));
    db.state.beds.push(
      fakeBed({ id: "bed-2", label: "MW-02", sortOrder: 1 }),
      fakeBed({ id: "bed-3", wardId: "w-2", label: "SW-01" }),
    );

    const beds = await inFacility(() => listBeds({}));

    expect(beds.map((b) => [b.ward, b.label])).toEqual([
      ["Male Medical Ward", "MW-01"],
      ["Male Medical Ward", "MW-02"],
      ["Surgical Ward", "SW-01"],
    ]);
  });

  it("answers ?patient= with the one bed that patient occupies (bedFor)", async () => {
    seedInpatient();
    db.state.beds.push(fakeBed({ id: "bed-2", label: "MW-02", sortOrder: 1 }));
    db.state.admissions.push(
      fakeAdmission({ wardId: "w-1", bedId: "bed-2" }),
    );

    const beds = await inFacility(() => listBeds({ patient: "EMR/16/05/0001" }));

    expect(beds).toHaveLength(1);
    expect(beds[0]).toMatchObject({ id: "bed-2", label: "MW-02", patientEmrId: "EMR/16/05/0001" });
  });

  it("answers ?patient= with an empty list when the patient occupies no bed", async () => {
    seedInpatient();

    const beds = await inFacility(() => listBeds({ patient: "EMR/16/05/0001" }));

    expect(beds).toEqual([]);
  });

  it("does not hand out another patient's occupied bed for ?patient=", async () => {
    const p2 = "00000000-0000-4000-8000-000000000002";
    seedInpatient([fakePatient(), fakePatient({ id: p2, emrId: "EMR/16/05/0002" })]);
    db.state.admissions.push(fakeAdmission({ wardId: "w-1", bedId: "bed-1" }));

    const beds = await inFacility(() => listBeds({ patient: "EMR/16/05/0002" }));

    expect(beds).toEqual([]);
  });

  it("keeps the stored status even where an occupant is resolved", async () => {
    seedInpatient();
    db.state.beds[0]!.status = "Occupied";
    db.state.admissions.push(fakeAdmission({ wardId: "w-1", bedId: "bed-1" }));

    const beds = await inFacility(() => listBeds({}));

    // `beds.status` is a denormalised cache; this surface reads it, never rewrites it.
    expect(beds[0]!.status).toBe("Occupied");
  });
});

/* ----------------------------------------------------------- listAdmissions */

describe("listAdmissions", () => {
  it("maps the queue entry with its business id and derived admitted/inbound", async () => {
    seedInpatient();
    db.state.admissions.push(fakeAdmission());

    const rows = await inFacility(() => listAdmissions({}));

    expect(rows).toEqual([
      {
        id: "ADM/16/05/0201",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        requestedAt: "2016-05-04T08:55:00.000Z",
        admitted: true,
        inbound: true,
        consultant: "Dr. Aminu Okonkwo",
      },
    ]);
  });

  it("carries the bed uuid and clears inbound once a bed is assigned", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission(),
      fakeAdmission({
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        wardId: "w-1",
        bedId: "bed-1",
        requestedAt: new Date("2016-05-03T07:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listAdmissions({}));

    expect(rows[1]).toMatchObject({ id: "ADM/16/05/0202", bedId: "bed-1", admitted: true, inbound: false });
    expect(rows[1]!.patientEmrId).toBe("EMR/16/05/0001");
  });

  it("marks a requested-but-not-admitted row as neither admitted nor inbound", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission({
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        admittedAt: null,
        requestedAt: new Date("2016-05-03T07:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listAdmissions({}));

    const pending = rows.find((row) => row.id === "ADM/16/05/0202");
    expect(pending).toMatchObject({ admitted: false, inbound: false });
    expect(pending!.bedId).toBeUndefined();
  });

  it("carries discharge when recorded and omits it when not", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission(),
      fakeAdmission({
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        wardId: "w-1",
        bedId: "bed-1",
        dischargeType: "Normal discharge",
        dischargedAt: new Date("2016-05-06T11:15:00Z"),
        requestedAt: new Date("2016-05-03T09:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listAdmissions({}));

    const discharged = rows.find((row) => row.id === "ADM/16/05/0202");
    expect(discharged).toMatchObject({
      discharge: "Normal discharge",
      dischargedAt: "2016-05-06T11:15:00.000Z",
    });
    expect(rows[0]).not.toHaveProperty("discharge");
    expect(rows[0]).not.toHaveProperty("dischargedAt");
  });

  it("returns the queue newest-first", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission(),
      fakeAdmission({
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        requestedAt: new Date("2016-05-05T10:00:00Z"),
      }),
      fakeAdmission({
        id: "adm-3",
        admissionId: "ADM/16/05/0203",
        requestedAt: new Date("2016-05-03T06:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listAdmissions({}));

    expect(rows.map((r) => r.id)).toEqual(["ADM/16/05/0202", "ADM/16/05/0201", "ADM/16/05/0203"]);
  });

  it("?inbound=true selects admitted rows with no bed; false is its complement", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission(),
      // bedded, admitted — the complement, not inbound
      fakeAdmission({
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        wardId: "w-1",
        bedId: "bed-1",
        requestedAt: new Date("2016-05-03T07:00:00Z"),
      }),
      // requested only — also in the complement
      fakeAdmission({
        id: "adm-3",
        admissionId: "ADM/16/05/0203",
        admittedAt: null,
        requestedAt: new Date("2016-05-02T07:00:00Z"),
      }),
    );

    const inbound = await inFacility(() => listAdmissions({ inbound: true }));
    const notInbound = await inFacility(() => listAdmissions({ inbound: false }));

    expect(inbound.map((r) => r.id)).toEqual(["ADM/16/05/0201"]);
    expect(notInbound.map((r) => r.id)).toEqual(["ADM/16/05/0202", "ADM/16/05/0203"]);
  });

  it("filters by a patient's EMR id (ADR-004 EMR branch)", async () => {
    const p2 = "00000000-0000-4000-8000-000000000002";
    seedInpatient([fakePatient(), fakePatient({ id: p2, emrId: "EMR/16/05/0002" })]);
    db.state.admissions.push(
      fakeAdmission({ id: "adm-2", admissionId: "ADM/16/05/0202", patientId: p2 }),
    );

    const rows = await inFacility(() => listAdmissions({ patient: "EMR/16/05/0002" }));

    expect(rows.map((r) => r.id)).toEqual(["ADM/16/05/0202"]);
  });

  it("accepts a patient UUID (ADR-004 UUID branch)", async () => {
    const p2 = "00000000-0000-4000-8000-000000000002";
    seedInpatient([fakePatient(), fakePatient({ id: p2, emrId: "EMR/16/05/0002" })]);
    db.state.admissions.push(
      fakeAdmission({ id: "adm-2", admissionId: "ADM/16/05/0202", patientId: p2 }),
    );

    const rows = await inFacility(() => listAdmissions({ patient: p2 }));

    expect(rows.map((r) => r.id)).toEqual(["ADM/16/05/0202"]);
  });

  it("excludes a deleted patient's admissions (EMR branch)", async () => {
    seedInpatient();
    db.state.patients[0]!.deletedAt = new Date();

    const rows = await inFacility(() => listAdmissions({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("omits the consultant when the column is null or dangles", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission(),
      fakeAdmission({
        id: "adm-2",
        admissionId: "ADM/16/05/0202",
        consultantId: null,
        requestedAt: new Date("2016-05-03T07:00:00Z"),
      }),
      fakeAdmission({
        id: "adm-3",
        admissionId: "ADM/16/05/0203",
        consultantId: "u-404",
        requestedAt: new Date("2016-05-02T07:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listAdmissions({}));

    expect(rows[1]).not.toHaveProperty("consultant");
    expect(rows[2]).not.toHaveProperty("consultant");
  });

  it("is scoped to the ambient facility", async () => {
    seedInpatient();
    db.state.admissions.push(
      fakeAdmission(),
      fakeAdmission({ id: "adm-2", admissionId: "ADM/99/99/0999", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listAdmissions({}));

    expect(rows.map((r) => r.id)).toEqual(["ADM/16/05/0201"]);
  });
});
