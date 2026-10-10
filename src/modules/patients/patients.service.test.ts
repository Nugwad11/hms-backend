/**
 * Patients service tests — wire mapping and tenant-scoped reads.
 *
 * These drive `src/modules/patients/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain, so `SET LOCAL app.current_facility`
 * and the read-only transaction are platform behaviour exercised for real; the
 * fake DB supplies the data the policies would otherwise filter.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { getPatient, listPatients, searchPatients } from "./service.js";
import { db, fakeAllergen, fakePatient } from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

function inFacility<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: "test-request", startedAt: performance.now(), facilityId: "fac-1" },
    fn,
  );
}

beforeEach(() => {
  db.reset();
});

/* ---------------------------------------------------------------- getPatient */

describe("getPatient", () => {
  it("maps the row to the wire profile: money as numbers, dates as ISO/date-only, current allergens only", async () => {
    const p = fakePatient();
    db.reset({
      patients: [p],
      allergens: [
        fakeAllergen(p.id, { allergen: "Penicillin", enteredAt: new Date("2016-01-18T09:30:00Z") }),
        fakeAllergen(p.id, {
          allergen: "Aspirin",
          retiredAt: new Date("2017-01-01T00:00:00Z"),
        }),
        fakeAllergen(p.id, {
          allergen: "Pollen",
          effectiveFrom: new Date("2028-01-01T00:00:00Z"),
        }),
      ],
    });

    const patient = await inFacility(() => getPatient("EMR/16/05/0001"));

    expect(patient.emrId).toBe("EMR/16/05/0001");
    expect(patient.firstName).toBe("Amara");
    expect(patient.dateOfBirth).toBe("1984-03-12");
    expect(patient.sex).toBe("Female");
    expect(patient.phone).toBe("+234 803 441 2287");
    expect(patient.billingProfile).toBe("Insurance");
    expect(patient.outstandingBalance).toBe(148250);
    expect(patient.creditLimit).toBe(0);
    expect(patient.insurer).toBe("Zenith Health Assurance");
    expect(patient.policyNumber).toBe("ZH/4471/88210");
    expect(patient.registeredAt).toBe("2015-11-02T10:14:00.000Z");
    expect(patient.lastVisit).toBe("2026-10-04T11:20:00.000Z");

    // Only the one current, unretired allergen survives the ADR-014 filter.
    expect(patient.allergens).toHaveLength(1);
    expect(patient.allergens[0]).toMatchObject({
      id: expect.any(String),
      category: "Drug",
      allergen: "Penicillin",
      reaction: "Urticaria",
      severity: "Severe",
      recordedAt: "2016-01-18T09:30:00.000Z",
    });
  });

  it("sends null for uncaptured contact fields and omits absent optional fields", async () => {
    db.reset({
      patients: [
        fakePatient({
          phone: null,
          email: null,
          insurerName: null,
          policyNumber: null,
          lastVisitAt: null,
        }),
      ],
    });

    const patient = await inFacility(() => getPatient("EMR/16/05/0001"));

    expect(patient.phone).toBeNull();
    expect(patient.email).toBeNull();
    expect(patient.bloodGroup).toBe("O+");
    expect(patient.insurer).toBeUndefined();
    expect(patient.policyNumber).toBeUndefined();
    expect(patient.lastVisit).toBeUndefined();
  });

  it("answers not_found for an unknown EMR id", async () => {
    db.reset({ patients: [fakePatient()] });

    await expect(inFacility(() => getPatient("EMR/99/99/9999"))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("never returns a deleted patient", async () => {
    db.reset({ patients: [fakePatient({ deletedAt: new Date("2026-01-01T00:00:00Z") })] });

    await expect(inFacility(() => getPatient("EMR/16/05/0001"))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("is scoped to the ambient facility", async () => {
    db.reset({
      patients: [fakePatient({ facilityId: "fac-2", emrId: "EMR/16/05/0002" })],
    });

    await expect(inFacility(() => getPatient("EMR/16/05/0002"))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });
});

/* --------------------------------------------------------------- listPatients */

describe("listPatients", () => {
  it("returns live patients newest-registered first, cursor-paginated", async () => {
    db.reset({
      patients: [
        fakePatient({ id: "p-1", emrId: "EMR/16/05/0001", registeredAt: new Date("2015-11-02T10:14:00Z") }),
        fakePatient({ id: "p-2", emrId: "EMR/16/05/0002", registeredAt: new Date("2016-02-19T08:55:00Z") }),
        fakePatient({ id: "p-3", emrId: "EMR/16/05/0003", registeredAt: new Date("2016-04-28T12:02:00Z") }),
        fakePatient({ id: "p-4", emrId: "EMR/16/05/0004", registeredAt: new Date("2016-05-01T00:00:00Z"), deletedAt: new Date() }),
      ],
    });

    const first = await inFacility(() => listPatients({ limit: 2 }));

    expect(first.data.map((p) => p.emrId)).toEqual(["EMR/16/05/0003", "EMR/16/05/0002"]);
    expect(first.meta.hasMore).toBe(true);
    expect(first.meta.nextCursor).toBeTypeOf("string");

    const second = await inFacility(() =>
      listPatients({ limit: 2, cursor: first.meta.nextCursor ?? undefined }),
    );

    expect(second.data.map((p) => p.emrId)).toEqual(["EMR/16/05/0001"]);
    expect(second.meta.hasMore).toBe(false);
    expect(second.meta.nextCursor).toBeNull();
  });
});

/* -------------------------------------------------------------- searchPatients */

/** Whole completed years — mirrors the service's documented age formula. */
function expectedAge(dob: Date, on: Date): number {
  let years = on.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday =
    on.getUTCMonth() < dob.getUTCMonth() ||
    (on.getUTCMonth() === dob.getUTCMonth() && on.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) years -= 1;
  return Math.max(0, years);
}

describe("searchPatients", () => {
  it("scores an exact EMR id hit (100) and maps the combobox wire", async () => {
    db.reset({
      patients: [
        fakePatient(),
        fakePatient({ id: "p-2", emrId: "EMR/16/05/0002" }),
      ],
    });

    const hits = await inFacility(() => searchPatients({ q: "EMR/16/05/0001" }));

    expect(hits).toHaveLength(1);
    expect(hits[0]).toEqual({
      emrId: "EMR/16/05/0001",
      name: "Amara Okonkwo",
      sex: "Female",
      age: expectedAge(new Date("1984-03-12T00:00:00Z"), new Date()),
      phone: "+234 803 441 2287",
      billingProfile: "Insurance",
      outstandingBalance: 148250,
    });
  });

  it("ranks tier 60 (name starts) above tier 50 (name contains) for one query", async () => {
    db.reset({
      patients: [
        // "mara brandon" — starts with the query → 60.
        fakePatient({ id: "p-2", firstName: "Mara", lastName: "Brandon", emrId: "EMR/16/05/0002" }),
        // "amara okonkwo" — contains the query → 50.
        fakePatient(),
      ],
    });

    const hits = await inFacility(() => searchPatients({ q: "mara" }));

    expect(hits.map((h) => h.emrId)).toEqual(["EMR/16/05/0002", "EMR/16/05/0001"]);
  });

  it("matches a phone tail (70) whatever the stored formatting, with a 4-digit floor", async () => {
    db.reset({ patients: [fakePatient()] });

    const bySuffix = await inFacility(() => searchPatients({ q: "2287" }));
    expect(bySuffix.map((h) => h.emrId)).toEqual(["EMR/16/05/0001"]);

    const withSpaces = await inFacility(() => searchPatients({ q: "441 2287" }));
    expect(withSpaces.map((h) => h.emrId)).toEqual(["EMR/16/05/0001"]);

    // Two digits are too noisy to be a phone query — and nothing else matches.
    const tooShort = await inFacility(() => searchPatients({ q: "87" }));
    expect(tooShort).toEqual([]);
  });

  it("caps at eight results, ties broken by name then EMR id", async () => {
    db.reset({
      patients: Array.from({ length: 10 }, (_, i) =>
        fakePatient({
          id: `p-${i}`,
          firstName: "Match",
          lastName: String(i + 1).padStart(2, "0"),
          emrId: `EMR/16/05/${String(i + 1).padStart(4, "0")}`,
        }),
      ),
    });

    const hits = await inFacility(() => searchPatients({ q: "match" }));

    expect(hits).toHaveLength(8);
    expect(hits[0]?.name).toBe("Match 01");
    expect(hits[7]?.name).toBe("Match 08");
  });

  it("is scoped to the ambient facility and never returns deleted patients", async () => {
    db.reset({
      patients: [
        fakePatient({ facilityId: "fac-2" }),
        fakePatient({ id: "p-2", emrId: "EMR/16/05/0002", deletedAt: new Date("2026-01-01T00:00:00Z") }),
      ],
    });

    const hits = await inFacility(() => searchPatients({ q: "0001" }));

    expect(hits).toEqual([]);
  });

  it("answers an empty list for a query that matches nothing", async () => {
    db.reset({ patients: [fakePatient()] });

    const hits = await inFacility(() => searchPatients({ q: "ZQXR-000-zzz" }));

    expect(hits).toEqual([]);
  });

  it("computes whole completed years from dateOfBirth, clamped at 0", async () => {
    // Born "now": age is 0 now, and even a clock running over midnight cannot
    // push the wire age below 0.
    db.reset({ patients: [fakePatient({ dateOfBirth: new Date() })] });

    const hits = await inFacility(() => searchPatients({ q: "EMR/16/05/0001" }));

    expect(hits[0]?.age).toBe(0);
  });
});