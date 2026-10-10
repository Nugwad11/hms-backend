/**
 * Imaging service tests — wire mapping, business-id `id`, the m2m
 * `attachments` mapping, ordering, `?patient=` scoping and tenant scoping
 * for `GET /api/v1/imaging-requests`.
 *
 * These drive `src/modules/imaging/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each
 * row's patient and resolves the nested `attachments` sub-query (honouring
 * its `deletedAt: null` filter and `createdAt` order, joined through the
 * fake-only `attachmentIds`) **before** matching, so the
 * `{ patient: { emrId, deletedAt: null } }` relation filter runs as it does
 * in SQL and the assertions exercise the same shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listImagingRequests } from "./service.js";
import {
  db,
  fakeAttachment,
  fakeImagingRequest,
  fakePatient,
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

/** The imaging support cast: the seed patient, or two when scoping needs one. */
function seedImaging(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* ---------------------------------------------------- listImagingRequests */

describe("listImagingRequests", () => {
  it("maps a request to the wire — business-id id, embedded patient, captured study files", async () => {
    seedImaging();
    db.state.attachments.push(fakeAttachment());
    db.state.imagingRequests.push(fakeImagingRequest({ attachmentIds: ["att-1"] }));

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows).toEqual([
      {
        // The `SCYY/MM/DD/NNNN` business id — never the row UUID.
        id: "SC16/05/04/0003",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        investigation: "Chest X-ray",
        businessUnit: "Radiology",
        orderedVia: "Chart/SOAP",
        requestedAt: "2016-05-04T09:02:00.000Z",
        state: "Captured",
        capturedAt: "2016-05-04T09:45:00.000Z",
        attachments: ["chest-xray-pa.jpg"],
      },
    ]);
  });

  it("omits attachments when the request carries none — never null", async () => {
    seedImaging();
    db.state.imagingRequests.push(fakeImagingRequest());

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows[0]).not.toHaveProperty("attachments");
  });

  it("lists filenames in upload order", async () => {
    seedImaging();
    db.state.attachments.push(
      fakeAttachment(),
      fakeAttachment({
        id: "att-2",
        fileName: "scout.jpg",
        createdAt: new Date("2016-05-04T09:40:00Z"),
      }),
    );
    db.state.imagingRequests.push(fakeImagingRequest({ attachmentIds: ["att-1", "att-2"] }));

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows[0]!.attachments).toEqual(["scout.jpg", "chest-xray-pa.jpg"]);
  });

  it("never surfaces a soft-deleted attachment", async () => {
    seedImaging();
    db.state.attachments.push(
      fakeAttachment(),
      fakeAttachment({
        id: "att-2",
        fileName: "withdrawn-second-view.dcm",
        deletedAt: new Date("2016-05-04T10:00:00Z"),
        createdAt: new Date("2016-05-04T09:47:00Z"),
      }),
    );
    db.state.imagingRequests.push(fakeImagingRequest({ attachmentIds: ["att-1", "att-2"] }));

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows[0]!.attachments).toEqual(["chest-xray-pa.jpg"]);
  });

  it("omits capturedAt, reportNotes, approvedAt and rejectedReason when unset", async () => {
    seedImaging();
    db.state.imagingRequests.push(
      fakeImagingRequest({
        state: "Open request",
        capturedAt: null,
        reportNotes: null,
        approvedAt: null,
        rejectedReason: null,
      }),
    );

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows[0]).not.toHaveProperty("capturedAt");
    expect(rows[0]).not.toHaveProperty("reportNotes");
    expect(rows[0]).not.toHaveProperty("approvedAt");
    expect(rows[0]).not.toHaveProperty("rejectedReason");
  });

  it("passes the contract's state through verbatim — Open request keeps its lowercase r", async () => {
    seedImaging();
    db.state.imagingRequests.push(fakeImagingRequest({ state: "Open request" }));

    const rows = await inFacility(() => listImagingRequests({}));

    // The imaging page renders this string; the lab module's "Open Request"
    // (capital R) is a different value and never crosses domains.
    expect(rows[0]!.state).toBe("Open request");
  });

  it("returns requests newest-first with id breaking ties (imagingFor's order)", async () => {
    seedImaging();
    db.state.imagingRequests.push(
      fakeImagingRequest(),
      fakeImagingRequest({
        id: "ir-2",
        imagingRequestId: "SC16/05/04/0005",
        requestedAt: new Date("2016-05-04T07:20:00Z"),
      }),
      // Same instant as ir-1: the row UUID decides, so the order is total.
      fakeImagingRequest({
        id: "ir-3",
        imagingRequestId: "SC16/05/04/0004",
        requestedAt: new Date("2016-05-04T09:02:00Z"),
      }),
    );

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows.map((r) => r.id)).toEqual([
      "SC16/05/04/0004",
      "SC16/05/04/0003",
      "SC16/05/04/0005",
    ]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedImaging([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.imagingRequests.push(
      fakeImagingRequest(),
      fakeImagingRequest({
        id: "ir-2",
        imagingRequestId: "SC16/05/04/0004",
        patientId: P2,
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const byEmr = await inFacility(() => listImagingRequests({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listImagingRequests({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["SC16/05/04/0004"]);
    expect(byUuid.map((r) => r.id)).toEqual(["SC16/05/04/0004"]);
  });

  it("excludes a deleted patient's requests (EMR branch)", async () => {
    seedImaging();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.imagingRequests.push(fakeImagingRequest());

    const rows = await inFacility(() => listImagingRequests({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedImaging();
    db.state.imagingRequests.push(
      fakeImagingRequest(),
      fakeImagingRequest({
        id: "ir-2",
        imagingRequestId: "SC16/05/04/0004",
        facilityId: "fac-2",
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listImagingRequests({}));

    expect(rows.map((r) => r.id)).toEqual(["SC16/05/04/0003"]);
  });
});
