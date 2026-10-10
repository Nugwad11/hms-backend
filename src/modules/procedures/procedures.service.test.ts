/**
 * Procedures service tests — wire mapping, business-id `id`, the five nested
 * child lists (resources, consumables, medications, notes, attachments), the
 * status-rank ordering the page uses, `?patient=` scoping and tenant scoping
 * for `GET /api/v1/procedures`.
 *
 * These drive `src/modules/procedures/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each row's
 * patient and resolves every nested sub-query (honouring each `where` and
 * `orderBy`) **before** matching, so the `{ patient: { emrId, deletedAt: null } }`
 * relation filter runs as it does in SQL and the assertions exercise the same
 * shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listProcedureRequests } from "./service.js";
import {
  db,
  fakeAttachment,
  fakePatient,
  fakeProcedureConsumable,
  fakeProcedureMedication,
  fakeProcedureNote,
  fakeProcedureRequest,
  fakeProcedureResource,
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

/** The procedure support cast: the seed patient, or two when scoping needs one. */
function seedProcedures(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* -------------------------------------------------- listProcedureRequests */

describe("listProcedureRequests", () => {
  it("maps a request to the wire — business-id id, embedded patient, every child list", async () => {
    seedProcedures();
    db.state.procedureRequests.push(
      fakeProcedureRequest({
        requestNote: "From accident and emergency",
        referredBy: "Dr. B. Adeyemi",
        attachmentIds: ["att-1"],
      }),
    );
    db.state.procedureResources.push(fakeProcedureResource());
    db.state.procedureConsumables.push(fakeProcedureConsumable());
    db.state.procedureMedications.push(fakeProcedureMedication());
    db.state.procedureNotes.push(fakeProcedureNote());
    db.state.attachments.push(fakeAttachment({ id: "att-1", fileName: "Consent form.pdf" }));

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows).toEqual([
      {
        // The `RQYY/MM/NNNN` business id — never the row UUID.
        id: "RQ16/05/0112",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        location: "Operating Theatre 2",
        businessUnit: "Surgery",
        category: "Major / surgical",
        procedureName: "Laparoscopic cholecystectomy",
        primaryDiagnosis: "Acute cholecystitis",
        requestNote: "From accident and emergency",
        referredBy: "Dr. B. Adeyemi",
        status: "Open",
        billing: "Bill Later",
        orderedVia: "Procedure module",
        requestedAt: "2016-05-04T11:00:00.000Z",
        resources: [{ role: "Surgeon", staff: "Dr. T. Abubakar" }],
        consumables: [{ name: "Surgicel", quantity: 4 }],
        medicationsUsed: ["Cefuroxime 1.5 g IV"],
        notes: [
          {
            // The note's row UUID — `procedure_notes` has no business id.
            id: "pn-1",
            specialty: "Surgeon",
            type: "Pre-procedure",
            body: "Consent obtained and signed. Nil by mouth since 22:00.",
            at: "2016-05-04T18:30:00.000Z",
          },
        ],
        attachments: ["Consent form.pdf"],
      },
    ]);
  });

  it("omits every optional field when absent — never null", async () => {
    seedProcedures();
    db.state.procedureRequests.push(fakeProcedureRequest());

    const rows = await inFacility(() => listProcedureRequests({}));
    const procedure = rows[0]!;

    // The defaults carry the diagnosis and category; only the truly empty
    // optional fields drop out.
    expect(procedure).toHaveProperty("category");
    expect(procedure).not.toHaveProperty("requestNote");
    expect(procedure).not.toHaveProperty("referredBy");
    expect(procedure).not.toHaveProperty("resources");
    expect(procedure).not.toHaveProperty("consumables");
    expect(procedure).not.toHaveProperty("medicationsUsed");
    expect(procedure).not.toHaveProperty("notes");
    expect(procedure).not.toHaveProperty("attachments");
  });

  it("omits category and primaryDiagnosis when their columns are null", async () => {
    seedProcedures();
    db.state.procedureRequests.push(
      fakeProcedureRequest({ category: null, primaryDiagnosis: null }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows[0]).not.toHaveProperty("category");
    expect(rows[0]).not.toHaveProperty("primaryDiagnosis");
  });

  it("maps the resource's staffName to the contract's staff", async () => {
    seedProcedures();
    db.state.procedureRequests.push(fakeProcedureRequest());
    db.state.procedureResources.push(
      fakeProcedureResource({ role: "Anaesthetist", staffName: "Dr. R. Bello" }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows[0]!.resources).toEqual([{ role: "Anaesthetist", staff: "Dr. R. Bello" }]);
  });

  it("composes medicationsUsed from drug / dose / route, dropping absent parts", async () => {
    seedProcedures();
    db.state.procedureRequests.push(fakeProcedureRequest());
    db.state.procedureMedications.push(
      fakeProcedureMedication(),
      fakeProcedureMedication({ id: "pm-2", drug: "Propofol", dose: null, route: null }),
      fakeProcedureMedication({ id: "pm-3", drug: "Fentanyl", dose: "100 mcg", route: null }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows[0]!.medicationsUsed).toEqual([
      "Cefuroxime 1.5 g IV",
      "Propofol",
      "Fentanyl 100 mcg",
    ]);
  });

  it("orders notes by at ascending, the others by createdAt ascending", async () => {
    seedProcedures();
    db.state.procedureRequests.push(fakeProcedureRequest());
    db.state.procedureResources.push(
      fakeProcedureResource({ id: "pres-2", role: "Second", staffName: "Second", createdAt: new Date("2016-05-04T12:00:00Z") }),
      fakeProcedureResource({ id: "pres-0", role: "First", staffName: "First", createdAt: new Date("2016-05-04T10:00:00Z") }),
    );
    db.state.procedureNotes.push(
      fakeProcedureNote({ id: "pn-late", at: new Date("2016-05-04T19:00:00Z") }),
      fakeProcedureNote({ id: "pn-early", at: new Date("2016-05-04T18:00:00Z") }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows[0]!.resources!.map((r) => r.staff)).toEqual(["First", "Second"]);
    expect(rows[0]!.notes!.map((n) => n.id)).toEqual(["pn-early", "pn-late"]);
  });

  it("drops a soft-deleted attachment", async () => {
    seedProcedures();
    db.state.procedureRequests.push(fakeProcedureRequest({ attachmentIds: ["att-1", "att-2"] }));
    db.state.attachments.push(
      fakeAttachment({ id: "att-1", fileName: "Consent form.pdf" }),
      fakeAttachment({
        id: "att-2",
        fileName: "Withdrawn.pdf",
        deletedAt: new Date("2016-05-05T00:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows[0]!.attachments).toEqual(["Consent form.pdf"]);
  });

  it("returns requests Started → Open → closed, newest-first within each rank", async () => {
    seedProcedures();
    db.state.procedureRequests.push(
      fakeProcedureRequest({ id: "pr-open-new", procedureId: "RQ16/05/0112", status: "Open", requestedAt: new Date("2016-05-04T11:00:00Z") }),
      fakeProcedureRequest({ id: "pr-started", procedureId: "RQ16/05/0111", status: "Started", requestedAt: new Date("2016-05-04T07:00:00Z") }),
      fakeProcedureRequest({ id: "pr-cancelled", procedureId: "RQ16/05/0113", status: "Cancelled", requestedAt: new Date("2016-05-04T12:00:00Z") }),
      fakeProcedureRequest({ id: "pr-open-old", procedureId: "RQ16/05/0109", status: "Open", requestedAt: new Date("2016-05-04T09:00:00Z") }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows.map((r) => r.id)).toEqual([
      "RQ16/05/0111",
      "RQ16/05/0112",
      "RQ16/05/0109",
      "RQ16/05/0113",
    ]);
  });

  it("passes the contract's status and billing through verbatim", async () => {
    seedProcedures();
    db.state.procedureRequests.push(
      fakeProcedureRequest({ status: "Concluded", billing: "Bill Now", orderedVia: "Patient profile" }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows[0]!.status).toBe("Concluded");
    expect(rows[0]!.billing).toBe("Bill Now");
    expect(rows[0]!.orderedVia).toBe("Patient profile");
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedProcedures([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.procedureRequests.push(
      fakeProcedureRequest(),
      fakeProcedureRequest({
        id: "pr-2",
        procedureId: "RQ16/05/0111",
        patientId: P2,
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const byEmr = await inFacility(() => listProcedureRequests({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listProcedureRequests({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["RQ16/05/0111"]);
    expect(byUuid.map((r) => r.id)).toEqual(["RQ16/05/0111"]);
  });

  it("excludes a deleted patient's requests (EMR branch)", async () => {
    seedProcedures();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.procedureRequests.push(fakeProcedureRequest());

    const rows = await inFacility(() => listProcedureRequests({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedProcedures();
    db.state.procedureRequests.push(
      fakeProcedureRequest(),
      fakeProcedureRequest({
        id: "pr-2",
        procedureId: "RQ16/05/0111",
        facilityId: "fac-2",
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listProcedureRequests({}));

    expect(rows.map((r) => r.id)).toEqual(["RQ16/05/0112"]);
  });
});