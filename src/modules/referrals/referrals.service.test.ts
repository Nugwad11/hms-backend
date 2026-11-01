/**
 * Referrals service tests — wire mapping (row-UUID `id`, resolved company),
 * newest-created ordering and tenant scoping for `GET /api/v1/referrals`.
 *
 * These drive `src/modules/referrals/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake resolves the
 * required `company` relation **before** matching; a referral whose company is
 * not seeded throws, because the relation is non-nullable in the schema.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listReferrals } from "./service.js";
import { db, fakeReferral, fakeReferralCompany } from "../../test-support/fake-db.js";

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

/** The referrals support cast: the Lakeside company the default row points at. */
function seedReferrals() {
  db.reset({ referralCompanies: [fakeReferralCompany()] });
}

beforeEach(() => {
  db.reset();
});

/* ------------------------------------------------------------- listReferrals */

describe("listReferrals", () => {
  it("maps a referral to the wire — row-UUID id and the resolved company name", async () => {
    seedReferrals();
    db.state.referrals.push(fakeReferral());

    const rows = await inFacility(() => listReferrals());

    expect(rows).toEqual([
      {
        // There is no business id: the row UUID is the contract's `id`.
        id: "ref-1",
        companyId: "ref-1",
        companyName: "Lakeside Medical Centre",
        referrerName: "Dr. B. Adeyemi",
        phone: "+234 1 448 2200",
        createdAt: "2016-04-30T09:00:00.000Z",
        reason: null,
        responseDueAt: "2016-05-02T09:00:00.000Z",
        patient: null,
      },
    ]);
  });

  it("returns referrals newest-created first, id breaking ties", async () => {
    seedReferrals();
    db.state.referrals.push(
      fakeReferral({ id: "ref-1", createdAt: new Date("2016-04-28T09:00:00Z") }),
      fakeReferral({ id: "ref-2", createdAt: new Date("2016-04-30T09:00:00Z") }),
      // Same instant as ref-2: the row UUID decides, so the order is total.
      fakeReferral({ id: "ref-3", createdAt: new Date("2016-04-30T09:00:00Z") }),
    );

    const rows = await inFacility(() => listReferrals());

    expect(rows.map((r) => r.id)).toEqual(["ref-3", "ref-2", "ref-1"]);
  });

  it("keeps another facility's referrals off the list", async () => {
    seedReferrals();
    db.state.referrals.push(
      fakeReferral({ id: "ref-1" }),
      fakeReferral({ id: "ref-2", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listReferrals());

    expect(rows.map((r) => r.id)).toEqual(["ref-1"]);
  });
});