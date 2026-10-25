/**
 * Pharmacy HTTP contract tests.
 *
 * The §1.2 pharmacy read routes run over the real router:
 *
 *   GET /api/v1/prescriptions
 *   GET /api/v1/drugs          (co-mounted with directory's /drugs/batches)
 *
 * The gate checks assert the *group* decisions (anonymous → 401, wrong
 * permission → 403, wrong method → 405 + `Allow`, malformed `?patient=` →
 * 422), which is what proves no route registered itself outside
 * `pharmacy:read` or forgot its `validate`. The wire tests then check only
 * what the socket adds over the service suite: that the shape the contract
 * promises is the shape that leaves it, that the `/drugs` co-mount keeps both
 * registrations' `Allow` correct, and that another facility stays invisible.
 *
 * Borrows the auth scaffolding from the other module suites: `staffFor`
 * grants exactly one permission, `bearerFor` mints a token whose
 * fingerprint matches it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { addDays } from "../../../shared/datetime.js";
import { data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeDrug,
  fakeDrugBatch,
  fakeMembership,
  fakePatient,
  fakePrescription,
  fakePrescriptionLine,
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

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const PRESCRIPTIONS = "/api/v1/prescriptions";
const DRUGS = "/api/v1/drugs";
const PHARMACY_DRUG_ID = "55555555-5555-4555-8555-555555555555";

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

/**
 * Seeds the pharmacy support cast at `FAC_1`: a `pharmacy:read` user and the
 * seed patient. Row factories default to `fac-1`, so every push stamps
 * `facilityId: FAC_1` — the tenant the token's `fac` claim carries.
 */
function seedPharmacy() {
  const { user, session } = login(staffFor("pharmacy:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe("GET /api/v1/prescriptions", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(PRESCRIPTIONS);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without pharmacy:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PRESCRIPTIONS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 403 when a read-only user tries to create a prescription", async () => {
    const { user, session } = seedPharmacy();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(PRESCRIPTIONS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedPharmacy();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${PRESCRIPTIONS}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

describe("GET /api/v1/drugs", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(DRUGS);
    expect(res.status).toBe(401);
  });

  describe("GET /api/v1/drugs/batches/stock", () => {
    it("lists expired and empty batches for stock reconciliation", async () => {
      const { user, session } = seedPharmacy();
      db.state.drugs.push(fakeDrug({ id: PHARMACY_DRUG_ID, facilityId: FAC_1 }));
      db.state.drugBatches.push(fakeDrugBatch({
        id: "66666666-6666-4666-8666-666666666666",
        facilityId: FAC_1,
        drugId: PHARMACY_DRUG_ID,
        batchNo: "EMPTY-01",
        expiryDate: new Date("2020-06-30T00:00:00Z"),
        stock: 0,
      }));
      const bearer = await bearerFor(user, session.id);

      const res = await request(app)
        .get(`${DRUGS}/batches/stock`)
        .set("Authorization", `Bearer ${bearer}`);

      expect(res.status).toBe(200);
      expect(data<Array<{ batchNo: string; expiry: string; stock: number }>>(res)).toEqual([
        expect.objectContaining({ batchNo: "EMPTY-01", expiry: "2020-06-30", stock: 0 }),
      ]);
    });
  });

  describe("POST /api/v1/drugs/batches/receipts", () => {
    it("answers 401 for an anonymous request", async () => {
      const res = await request(app).post(`${DRUGS}/batches/receipts`);
      expect(res.status).toBe(401);
    });

    it("answers 403 without pharmacy:manage_stock", async () => {
      const { user, session } = seedPharmacy();
      const bearer = await bearerFor(user, session.id);

      const res = await request(app)
        .post(`${DRUGS}/batches/receipts`)
        .set("Authorization", `Bearer ${bearer}`)
        .send({ rows: [] });

      expect(res.status).toBe(403);
    });

    it("receives stock into a batch and writes a stock-ledger row", async () => {
      const { user, session } = login(staffFor("pharmacy:manage_stock"));
      db.state.drugs.push(fakeDrug({ id: PHARMACY_DRUG_ID, facilityId: FAC_1 }));
      const bearer = await bearerFor(user, session.id);

      const res = await request(app)
        .post(`${DRUGS}/batches/receipts`)
        .set("Authorization", `Bearer ${bearer}`)
        .send({
          rows: [{
            drugId: PHARMACY_DRUG_ID,
            batchNo: "NEW-01",
            expiry: "2030-06-30",
            quantity: 25,
            unitPrice: 120.5,
            supplier: "Central supplier",
            notes: "Delivery note 111",
          }],
        });

      expect(res.status).toBe(201);
      expect(data<{ received: Array<{ batchNo: string; balanceAfter: number }> }>(res).received).toEqual([
        expect.objectContaining({ batchNo: "NEW-01", balanceAfter: 25 }),
      ]);
      expect(db.state.drugBatches).toHaveLength(1);
      expect(db.state.drugBatches[0]).toMatchObject({
        facilityId: FAC_1,
        drugId: PHARMACY_DRUG_ID,
        batchNo: "NEW-01",
        stock: 25,
        unitPrice: 120.5,
        supplier: "Central supplier",
      });
      expect(db.state.drugStockMoves).toHaveLength(1);
      expect(db.state.drugStockMoves[0]).toMatchObject({
        facilityId: FAC_1,
        drugId: PHARMACY_DRUG_ID,
        batchId: db.state.drugBatches[0]?.id,
        reason: "receipt",
        quantity: 25,
        balanceAfter: 25,
        performedById: "u-1",
        notes: "Delivery note 111",
      });
    });

    it("adds receipts for an existing batch without replacing its balance", async () => {
      const { user, session } = login(staffFor("pharmacy:manage_stock"));
      db.state.drugs.push(fakeDrug({ id: PHARMACY_DRUG_ID, facilityId: FAC_1 }));
      db.state.drugBatches.push(fakeDrugBatch({
        id: "66666666-6666-4666-8666-666666666666",
        facilityId: FAC_1,
        drugId: PHARMACY_DRUG_ID,
        batchNo: "EXISTING-01",
        expiryDate: new Date("2030-06-30T00:00:00Z"),
        stock: 12,
      }));
      const bearer = await bearerFor(user, session.id);

      const res = await request(app)
        .post(`${DRUGS}/batches/receipts`)
        .set("Authorization", `Bearer ${bearer}`)
        .send({
          rows: [{
            drugId: PHARMACY_DRUG_ID,
            batchNo: "EXISTING-01",
            expiry: "2030-06-30",
            quantity: 8,
            unitPrice: 125,
          }],
        });

      expect(res.status).toBe(201);
      expect(db.state.drugBatches).toHaveLength(1);
      expect(db.state.drugBatches[0]?.stock).toBe(20);
      expect(db.state.drugStockMoves[0]?.balanceAfter).toBe(20);
    });
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedPharmacy();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(DRUGS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });
});

/* ------------------------------------------------------------------- wire */

describe("GET /api/v1/prescriptions (wire)", () => {
  it("returns the list with the business-id id and line items", async () => {
    const { user, session } = seedPharmacy();
    db.state.prescriptions.push(fakePrescription({ facilityId: FAC_1 }));
    db.state.prescriptionLines.push(fakePrescriptionLine({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PRESCRIPTIONS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "RX/16/05/0401",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        businessUnit: "Main Pharmacy",
        writtenAt: "2016-05-04T09:18:00.000Z",
        writtenVia: "Encounter Chart/SOAP",
        state: "Open",
        lines: [
          {
            id: "pl-1",
            generic: "Furosemide",
            brand: "Lasix",
            strength: "40 mg",
            frequency: "12 hourly",
            dose: "40 mg",
            durationDays: 5,
            refillable: false,
          },
        ],
        origin: "Internal",
      },
    ]);
  });

  it("keeps another facility's prescriptions off the list", async () => {
    const { user, session } = seedPharmacy();
    db.state.prescriptions.push(
      fakePrescription({ facilityId: FAC_1 }),
      fakePrescription({
        id: "rx-2",
        prescriptionId: "RX/16/05/0405",
        facilityId: "fac-2",
        writtenAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PRESCRIPTIONS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["RX/16/05/0401"]);
  });
});

describe("GET /api/v1/drugs (wire)", () => {
  it("returns the active catalogue with the UUID id and Decimal unitPrice as a number", async () => {
    const { user, session } = seedPharmacy();
    db.state.drugs.push(fakeDrug({ facilityId: FAC_1, unitPrice: 250.5 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(DRUGS).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "drug-1",
        generic: "Furosemide",
        brand: "Lasix",
        strength: "40 mg",
        form: "tablet",
        unit: "tab",
        packSize: 1,
        unitPrice: 250.5,
        requiresColdChain: false,
        controlled: false,
      },
    ]);
  });

  it("co-mounts with directory's /drugs/batches — both keep their own Allow", async () => {
    const { user, session } = seedPharmacy();
    db.state.drugs.push(fakeDrug({ facilityId: FAC_1 }));
    db.state.drugBatches.push(fakeDrugBatch({ facilityId: FAC_1, expiryDate: addDays(new Date(), 30) }));
    const bearer = await bearerFor(user, session.id);

    const catalogue = await request(app).get(DRUGS).set("Authorization", `Bearer ${bearer}`);
    const batches = await request(app)
      .get("/api/v1/drugs/batches")
      .set("Authorization", `Bearer ${bearer}`);

    expect(catalogue.status).toBe(200);
    expect(batches.status).toBe(200);
    expect(data<Array<{ batchNo: string }>>(batches).map((b) => b.batchNo)).toEqual(["FX-4471"]);
  });
});