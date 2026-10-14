/**
 * Inventory HTTP contract tests.
 *
 * One router, `/api/v1/inventory`, with the three grants split per route:
 * `inventory:read` (items/stores/suppliers/on-hand/ledger), `inventory:write`
 * (the catalogues) and `inventory:manage_stock` (the ledger). The gate table
 * proves nothing registered itself outside its permission; the per-resource
 * tests check what the wire adds over the service — the `{ data }` envelope, the
 * `Location` header, the problem documents, the embedded item/store summaries.
 *
 * Borrows the auth scaffolding from the other module suites: `staffFor` grants
 * exactly the permissions it is handed, `bearerFor` mints a token whose
 * fingerprint matches them.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../app.js";
import { hashPassword } from "../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../platform/auth/tokens.js";
import { resolvePermissions } from "../../platform/auth/rbac.js";
import type * as PrismaModule from "../../platform/db/prisma.js";
import { data, problem } from "../../test-support/http.js";
import {
  db,
  fakeInventoryItem,
  fakeInventoryStockLevel,
  fakeInventoryStore,
  fakeInventorySupplier,
  fakeMembership,
  fakeSession,
  fakeUser,
  type FakeUser,
} from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM_ID = "22222222-2222-4222-8222-222222222222";
const STORE_ID = "33333333-3333-4333-8333-333333333333";
const SUPPLIER_ID = "44444444-4444-4444-8444-444444444444";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

/** A user whose grants are exactly `permissions`. */
function staffFor(...permissions: string[]): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "staff",
          rolePermissions: permissions.map((key) => ({ permission: { key } })),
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

/** Seeds a full `inventory:*` user plus one item, store and supplier at `FAC_1`. */
function seedManager() {
  const { user, session } = login(
    staffFor("inventory:read", "inventory:write", "inventory:manage_stock"),
  );
  db.state.inventoryItems.push(fakeInventoryItem({ id: ITEM_ID, facilityId: FAC_1 }));
  db.state.inventoryStores.push(fakeInventoryStore({ id: STORE_ID, facilityId: FAC_1 }));
  db.state.inventorySuppliers.push(fakeInventorySupplier({ id: SUPPLIER_ID, facilityId: FAC_1 }));
  return { user, session };
}

/* --------------------------------------------------------------------- gate */

describe("inventory route guards", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get("/api/v1/inventory/items");
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without inventory:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 403 for a read-only user creating an item", async () => {
    const { user, session } = login(staffFor("inventory:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "X", name: "X" });

    expect(res.status).toBe(403);
  });

  it("answers 403 for a writer recording a stock move", async () => {
    const { user, session } = login(staffFor("inventory:read", "inventory:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/stock/moves")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ itemId: ITEM_ID, storeId: STORE_ID, reason: "Receipt", quantity: 1 });

    expect(res.status).toBe(403);
  });

  it("answers 422 for a malformed :id param", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .delete("/api/v1/inventory/items/not-a-uuid")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* -------------------------------------------------------------------- items */

describe("GET /inventory/items", () => {
  it("returns the catalogue with money as a number", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: ITEM_ID,
        code: "GLOVE-M",
        name: "Examination gloves (M)",
        category: "Consumable",
        unit: "Box",
        unitCost: 4500,
        reorderLevel: 10,
        active: true,
        createdAt: "2016-05-01T09:00:00.000Z",
        updatedAt: "2016-05-01T09:00:00.000Z",
      },
    ]);
  });

  it("keeps another facility's items off the list", async () => {
    const { user, session } = seedManager();
    db.state.inventoryItems.push(fakeInventoryItem({ id: MISSING_ID, facilityId: "fac-2", code: "OTHER" }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ code: string }>>(res).map((r) => r.code)).toEqual(["GLOVE-M"]);
  });
});

describe("POST /inventory/items", () => {
  it("creates an item, applies defaults, and echoes a Location", async () => {
    const { user, session } = login(staffFor("inventory:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "SYR-5ML", name: "Syringe 5ml" });

    expect(res.status).toBe(201);
    const row = data<{ id: string; code: string; unit: string; unitCost: number; active: boolean }>(res);
    expect(row.code).toBe("SYR-5ML");
    expect(row.unit).toBe("Unit");
    expect(row.unitCost).toBe(0);
    expect(row.active).toBe(true);
    expect(res.get("Location")).toBe(`/api/v1/inventory/items/${row.id}`);
  });

  it("answers 409 for a duplicate code", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/items")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "GLOVE-M", name: "Another" });

    expect(res.status).toBe(409);
    expect(problem(res).code).toBe("conflict");
  });
});

describe("PATCH /inventory/items/:id", () => {
  it("updates an item", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${ITEM_ID}`)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ unitCost: 5000, active: false });

    expect(res.status).toBe(200);
    const row = data<{ unitCost: number; active: boolean }>(res);
    expect(row.unitCost).toBe(5000);
    expect(row.active).toBe(false);
  });

  it("answers 404 for an item in another facility", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .patch(`/api/v1/inventory/items/${MISSING_ID}`)
      .set("Authorization", `Bearer ${bearer}`)
      .send({ unitCost: 1 });

    expect(res.status).toBe(404);
    expect(problem(res).code).toBe("not_found");
  });
});

describe("DELETE /inventory/items/:id", () => {
  it("removes an item and answers 204", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .delete(`/api/v1/inventory/items/${ITEM_ID}`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(204);
    expect(db.state.inventoryItems).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------- stores */

describe("stores", () => {
  it("lists stores and filters by active", async () => {
    const { user, session } = seedManager();
    db.state.inventoryStores.push(
      fakeInventoryStore({ id: MISSING_ID, facilityId: FAC_1, code: "WARD", name: "Ward store", active: false }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/stores?active=false")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ code: string }>>(res).map((r) => r.code)).toEqual(["WARD"]);
  });

  it("creates a store with a Location", async () => {
    const { user, session } = login(staffFor("inventory:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/stores")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "PHARM", name: "Pharmacy store", location: "Block B" });

    expect(res.status).toBe(201);
    const row = data<{ id: string; code: string; active: boolean }>(res);
    expect(row.code).toBe("PHARM");
    expect(row.active).toBe(true);
    expect(res.get("Location")).toBe(`/api/v1/inventory/stores/${row.id}`);
  });
});

/* ---------------------------------------------------------------- suppliers */

describe("suppliers", () => {
  it("lists suppliers", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/suppliers")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const rows = data<Array<{ code: string; email: string | null }>>(res);
    expect(rows).toEqual([expect.objectContaining({ code: "MEDSUP", email: "sales@medsupply.example" })]);
  });

  it("creates a supplier and echoes a Location", async () => {
    const { user, session } = login(staffFor("inventory:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/suppliers")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "ACME", name: "Acme Drugs", email: "hi@acme.example" });

    expect(res.status).toBe(201);
    const row = data<{ id: string; email: string | null }>(res);
    expect(row.email).toBe("hi@acme.example");
    expect(res.get("Location")).toBe(`/api/v1/inventory/suppliers/${row.id}`);
  });

  it("answers 422 for a malformed email", async () => {
    const { user, session } = login(staffFor("inventory:write"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/suppliers")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ code: "ACME", name: "Acme", email: "not-an-email" });

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* -------------------------------------------------------------------- stock */

describe("GET /inventory/stock", () => {
  it("embeds the item and store summaries and the low flag", async () => {
    const { user, session } = seedManager();
    db.state.inventoryStockLevels.push(
      fakeInventoryStockLevel({ facilityId: FAC_1, itemId: ITEM_ID, storeId: STORE_ID, quantity: 4 }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/stock")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<unknown[]>(res)).toEqual([
      {
        itemId: ITEM_ID,
        storeId: STORE_ID,
        item: { id: ITEM_ID, code: "GLOVE-M", name: "Examination gloves (M)", unit: "Box" },
        store: { id: STORE_ID, code: "MAIN", name: "Main store" },
        quantity: 4,
        reorderLevel: 10,
        low: true,
        updatedAt: "2016-05-04T08:14:00.000Z",
      },
    ]);
  });

  it("filters to low rows with ?low=true", async () => {
    const { user, session } = seedManager();
    db.state.inventoryItems.push(
      fakeInventoryItem({ id: MISSING_ID, facilityId: FAC_1, code: "MASK", name: "Face mask", reorderLevel: 0 }),
    );
    db.state.inventoryStockLevels.push(
      fakeInventoryStockLevel({ id: "lvl-low", facilityId: FAC_1, itemId: ITEM_ID, storeId: STORE_ID, quantity: 4 }),
      fakeInventoryStockLevel({ id: "lvl-ok", facilityId: FAC_1, itemId: MISSING_ID, storeId: STORE_ID, quantity: 0 }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/stock?low=true")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ quantity: number }>>(res).map((r) => r.quantity)).toEqual([4]);
  });
});

describe("POST /inventory/stock/moves", () => {
  it("records a receipt, computes the balance and returns the ledger row", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/stock/moves")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ itemId: ITEM_ID, storeId: STORE_ID, reason: "Receipt", quantity: 24 });

    expect(res.status).toBe(201);
    const row = data<{ id: string; quantity: number; balanceAfter: number; item: { code: string } }>(res);
    expect(row.quantity).toBe(24);
    expect(row.balanceAfter).toBe(24);
    expect(row.item.code).toBe("GLOVE-M");
    expect(res.get("Location")).toBe(`/api/v1/inventory/moves/${row.id}`);
    expect(db.state.inventoryStockLevels).toHaveLength(1);
    expect(db.state.inventoryStockLevels[0]?.quantity).toBe(24);
  });

  it("answers 422 when the movement would take stock below zero", async () => {
    const { user, session } = seedManager();
    db.state.inventoryStockLevels.push(
      fakeInventoryStockLevel({ facilityId: FAC_1, itemId: ITEM_ID, storeId: STORE_ID, quantity: 5 }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/stock/moves")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ itemId: ITEM_ID, storeId: STORE_ID, reason: "Issue", quantity: -6 });

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("unprocessable");
    expect(db.state.inventoryStockMoves).toHaveLength(0);
    expect(db.state.inventoryStockLevels[0]?.quantity).toBe(5);
  });

  it("answers 404 for an item in another facility", async () => {
    const { user, session } = seedManager();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post("/api/v1/inventory/stock/moves")
      .set("Authorization", `Bearer ${bearer}`)
      .send({ itemId: MISSING_ID, storeId: STORE_ID, reason: "Receipt", quantity: 1 });

    expect(res.status).toBe(404);
    expect(problem(res).code).toBe("not_found");
  });
});

describe("GET /inventory/moves", () => {
  it("returns the ledger newest first", async () => {
    const { user, session } = seedManager();
    db.state.inventoryStockMoves.push(
      {
        id: "mv-old",
        facilityId: FAC_1,
        itemId: ITEM_ID,
        storeId: STORE_ID,
        reason: "Receipt",
        quantity: 10,
        balanceAfter: 10,
        referenceType: null,
        referenceId: null,
        performedById: null,
        notes: null,
        occurredAt: new Date("2016-05-01T08:00:00.000Z"),
        createdAt: new Date("2016-05-01T08:00:00.000Z"),
      },
      {
        id: "mv-new",
        facilityId: FAC_1,
        itemId: ITEM_ID,
        storeId: STORE_ID,
        reason: "Issue",
        quantity: -4,
        balanceAfter: 6,
        referenceType: null,
        referenceId: null,
        performedById: null,
        notes: null,
        occurredAt: new Date("2016-05-02T08:00:00.000Z"),
        createdAt: new Date("2016-05-02T08:00:00.000Z"),
      },
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get("/api/v1/inventory/moves")
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["mv-new", "mv-old"]);
  });
});
