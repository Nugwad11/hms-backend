/**
 * Inventory — service. Permissions, tenancy and the stock rule live here.
 *
 * Three grants split the module along the two jobs it does:
 *
 *   `inventory:read`         — the catalogue, stores, suppliers, on-hand, ledger
 *   `inventory:write`        — adding and editing items, stores and suppliers
 *   `inventory:manage_stock` — recording a movement (the ledger is the audit trail)
 *
 * The one rule the subsystem enforces is that **on-hand never goes negative**: a
 * ledger entry that would take a store below zero is rejected rather than
 * recorded, because a negative balance is a data error that silently propagates
 * into every later count. It is checked inside the same transaction as the write,
 * and the resulting balance is frozen onto the ledger row so the ledger can be
 * replayed without re-reading the levels table.
 */
import type { Prisma } from "@prisma/client";

import { PERMISSIONS } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import {
  getContext,
  requireActor,
  runWithContext,
  type RequestContext,
} from "../../platform/db/request-context.js";
import { withReadTransaction, withTenantTransaction, type Tx } from "../../platform/db/transaction.js";
import { ConflictError, NotFoundError, UnprocessableError } from "../../platform/errors/index.js";
import { newId } from "../../shared/ids.js";
import * as repo from "./repository.js";
import type {
  CreateInventoryItemInput,
  CreateInventoryStoreInput,
  CreateInventorySupplierInput,
  InventoryItemWire,
  InventoryStoreWire,
  InventorySupplierWire,
  ListItemsQuery,
  ListMovesQuery,
  ListStockQuery,
  ListStoresQuery,
  ListSuppliersQuery,
  RecordStockMoveInput,
  StockLevelWire,
  StockMoveWire,
  UpdateInventoryItemInput,
  UpdateInventoryStoreInput,
  UpdateInventorySupplierInput,
} from "./schemas.js";

const P = PERMISSIONS;

/* ----------------------------------------------------------------- context */

export interface InventoryRequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export function contextFromRequest(input: {
  requestId: string;
  ip?: string | undefined;
  userAgent?: string | undefined;
}): InventoryRequestContext {
  return {
    requestId: input.requestId,
    ipAddress: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
}

/** A local copy of the admin module's scoped-transaction helper (§4.3). */
function withFacility<T>(facilityId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const ambient = getContext();
  const actor =
    ambient?.actor !== undefined && ambient.actor.facilityId === facilityId ? ambient.actor : undefined;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? "n/a",
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    ...(actor === undefined ? {} : { actor }),
  };
  return runWithContext(scoped, () => withTenantTransaction(fn, { facilityId }));
}

function auditMeta(ctx: InventoryRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null ? {} : { userAgent: ctx.userAgent }),
  };
}

function toMoney(value: Prisma.Decimal | number): number {
  return typeof value === "number" ? value : value.toNumber();
}

/* ---------------------------------------------------------------- mapping */

function itemToWire(row: repo.InventoryItemRow): InventoryItemWire {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    unit: row.unit,
    unitCost: toMoney(row.unitCost),
    reorderLevel: row.reorderLevel,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function storeToWire(row: repo.InventoryStoreRow): InventoryStoreWire {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    location: row.location,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function supplierToWire(row: repo.InventorySupplierRow): InventorySupplierWire {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    phone: row.phone,
    email: row.email,
    address: row.address,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function itemSummary(item: { id: string; code: string; name: string; unit: string }) {
  return { id: item.id, code: item.code, name: item.name, unit: item.unit };
}

function storeSummary(store: { id: string; code: string; name: string }) {
  return { id: store.id, code: store.code, name: store.name };
}

/** `reorderLevel` rides along on the item summary for stock rows only. */
function levelToWire(row: repo.StockLevelWithRelations): StockLevelWire {
  const reorderLevel = row.item.reorderLevel;
  return {
    itemId: row.itemId,
    storeId: row.storeId,
    item: itemSummary(row.item),
    store: storeSummary(row.store),
    quantity: row.quantity,
    reorderLevel,
    low: reorderLevel > 0 && row.quantity <= reorderLevel,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function moveToWire(row: repo.StockMoveWithRelations): StockMoveWire {
  return {
    id: row.id,
    itemId: row.itemId,
    storeId: row.storeId,
    item: itemSummary(row.item),
    store: storeSummary(row.store),
    reason: row.reason,
    quantity: row.quantity,
    balanceAfter: row.balanceAfter,
    referenceType: row.referenceType,
    referenceId: row.referenceId,
    notes: row.notes,
    occurredAt: row.occurredAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/* --------------------------------------------------------------- use-cases */

/* ---- items ---- */

export function listItems(query: ListItemsQuery): Promise<InventoryItemWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_READ);
  const where: Prisma.InventoryItemWhereInput = { facilityId: actor.facilityId };
  if (query.category !== undefined) where.category = query.category;
  if (query.active !== undefined) where.active = query.active;
  if (query.search !== undefined) {
    where.OR = [
      { name: { contains: query.search, mode: "insensitive" } },
      { code: { contains: query.search, mode: "insensitive" } },
    ];
  }
  return withReadTransaction(async (tx) => (await repo.listItems(tx, where)).map(itemToWire));
}

export function createItem(input: CreateInventoryItemInput, ctx: InventoryRequestContext): Promise<InventoryItemWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const clash = await repo.findItemByCode(tx, actor.facilityId, input.code);
    if (clash !== null) {
      throw new ConflictError("An item with that code already exists.", { details: { code: input.code } });
    }
    const row = await repo.createItem(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      code: input.code,
      name: input.name,
      category: input.category ?? null,
      unit: input.unit ?? "Unit",
      unitCost: input.unitCost ?? 0,
      reorderLevel: input.reorderLevel ?? 0,
      active: input.active ?? true,
    });
    await writeAudit(
      tx,
      { action: "inventory.item_created", entityType: "inventory_item", entityId: row.id, businessId: row.code, after: { code: row.code, name: row.name } },
      auditMeta(ctx),
    );
    return itemToWire(row);
  });
}

export function updateItem(
  id: string,
  input: UpdateInventoryItemInput,
  ctx: InventoryRequestContext,
): Promise<InventoryItemWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findItemById(tx, actor.facilityId, id);
    if (existing === null) throw new NotFoundError("Inventory item");
    if (input.code !== undefined && input.code !== existing.code) {
      const clash = await repo.findItemByCode(tx, actor.facilityId, input.code);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("An item with that code already exists.", { details: { code: input.code } });
      }
    }
    const row = await repo.updateItem(tx, id, {
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.category === undefined ? {} : { category: input.category }),
      ...(input.unit === undefined ? {} : { unit: input.unit }),
      ...(input.unitCost === undefined ? {} : { unitCost: input.unitCost }),
      ...(input.reorderLevel === undefined ? {} : { reorderLevel: input.reorderLevel }),
      ...(input.active === undefined ? {} : { active: input.active }),
    });
    await writeAudit(
      tx,
      { action: "inventory.item_updated", entityType: "inventory_item", entityId: id, businessId: row.code, before: { name: existing.name, active: existing.active }, after: { name: row.name, active: row.active } },
      auditMeta(ctx),
    );
    return itemToWire(row);
  });
}

export function deleteItem(id: string, ctx: InventoryRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findItemById(tx, actor.facilityId, id);
    if (existing === null) throw new NotFoundError("Inventory item");
    await repo.deleteItem(tx, id);
    await writeAudit(
      tx,
      { action: "inventory.item_deleted", entityType: "inventory_item", entityId: id, businessId: existing.code, before: { code: existing.code, name: existing.name } },
      auditMeta(ctx),
    );
  });
}

/* ---- stores ---- */

export function listStores(query: ListStoresQuery): Promise<InventoryStoreWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_READ);
  const where: Prisma.InventoryStoreWhereInput = { facilityId: actor.facilityId };
  if (query.active !== undefined) where.active = query.active;
  return withReadTransaction(async (tx) => (await repo.listStores(tx, where)).map(storeToWire));
}

export function createStore(input: CreateInventoryStoreInput, ctx: InventoryRequestContext): Promise<InventoryStoreWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const clash = await repo.findStoreByCode(tx, actor.facilityId, input.code);
    if (clash !== null) {
      throw new ConflictError("A store with that code already exists.", { details: { code: input.code } });
    }
    const row = await repo.createStore(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      code: input.code,
      name: input.name,
      location: input.location ?? null,
      active: input.active ?? true,
    });
    await writeAudit(
      tx,
      { action: "inventory.store_created", entityType: "inventory_store", entityId: row.id, businessId: row.code, after: { code: row.code, name: row.name } },
      auditMeta(ctx),
    );
    return storeToWire(row);
  });
}

export function updateStore(
  id: string,
  input: UpdateInventoryStoreInput,
  ctx: InventoryRequestContext,
): Promise<InventoryStoreWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findStoreById(tx, actor.facilityId, id);
    if (existing === null) throw new NotFoundError("Inventory store");
    if (input.code !== undefined && input.code !== existing.code) {
      const clash = await repo.findStoreByCode(tx, actor.facilityId, input.code);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("A store with that code already exists.", { details: { code: input.code } });
      }
    }
    const row = await repo.updateStore(tx, id, {
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.location === undefined ? {} : { location: input.location }),
      ...(input.active === undefined ? {} : { active: input.active }),
    });
    await writeAudit(
      tx,
      { action: "inventory.store_updated", entityType: "inventory_store", entityId: id, businessId: row.code, before: { name: existing.name, active: existing.active }, after: { name: row.name, active: row.active } },
      auditMeta(ctx),
    );
    return storeToWire(row);
  });
}

export function deleteStore(id: string, ctx: InventoryRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findStoreById(tx, actor.facilityId, id);
    if (existing === null) throw new NotFoundError("Inventory store");
    await repo.deleteStore(tx, id);
    await writeAudit(
      tx,
      { action: "inventory.store_deleted", entityType: "inventory_store", entityId: id, businessId: existing.code, before: { code: existing.code, name: existing.name } },
      auditMeta(ctx),
    );
  });
}

/* ---- suppliers ---- */

export function listSuppliers(query: ListSuppliersQuery): Promise<InventorySupplierWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_READ);
  const where: Prisma.InventorySupplierWhereInput = { facilityId: actor.facilityId };
  if (query.active !== undefined) where.active = query.active;
  if (query.search !== undefined) {
    where.OR = [
      { name: { contains: query.search, mode: "insensitive" } },
      { code: { contains: query.search, mode: "insensitive" } },
    ];
  }
  return withReadTransaction(async (tx) => (await repo.listSuppliers(tx, where)).map(supplierToWire));
}

export function createSupplier(
  input: CreateInventorySupplierInput,
  ctx: InventoryRequestContext,
): Promise<InventorySupplierWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const clash = await repo.findSupplierByCode(tx, actor.facilityId, input.code);
    if (clash !== null) {
      throw new ConflictError("A supplier with that code already exists.", { details: { code: input.code } });
    }
    const row = await repo.createSupplier(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      code: input.code,
      name: input.name,
      phone: input.phone ?? null,
      email: input.email ?? null,
      address: input.address ?? null,
      active: input.active ?? true,
    });
    await writeAudit(
      tx,
      { action: "inventory.supplier_created", entityType: "inventory_supplier", entityId: row.id, businessId: row.code, after: { code: row.code, name: row.name } },
      auditMeta(ctx),
    );
    return supplierToWire(row);
  });
}

export function updateSupplier(
  id: string,
  input: UpdateInventorySupplierInput,
  ctx: InventoryRequestContext,
): Promise<InventorySupplierWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findSupplierById(tx, actor.facilityId, id);
    if (existing === null) throw new NotFoundError("Inventory supplier");
    if (input.code !== undefined && input.code !== existing.code) {
      const clash = await repo.findSupplierByCode(tx, actor.facilityId, input.code);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("A supplier with that code already exists.", { details: { code: input.code } });
      }
    }
    const row = await repo.updateSupplier(tx, id, {
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.phone === undefined ? {} : { phone: input.phone }),
      ...(input.email === undefined ? {} : { email: input.email }),
      ...(input.address === undefined ? {} : { address: input.address }),
      ...(input.active === undefined ? {} : { active: input.active }),
    });
    await writeAudit(
      tx,
      { action: "inventory.supplier_updated", entityType: "inventory_supplier", entityId: id, businessId: row.code, before: { name: existing.name, active: existing.active }, after: { name: row.name, active: row.active } },
      auditMeta(ctx),
    );
    return supplierToWire(row);
  });
}

export function deleteSupplier(id: string, ctx: InventoryRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_WRITE);
  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findSupplierById(tx, actor.facilityId, id);
    if (existing === null) throw new NotFoundError("Inventory supplier");
    await repo.deleteSupplier(tx, id);
    await writeAudit(
      tx,
      { action: "inventory.supplier_deleted", entityType: "inventory_supplier", entityId: id, businessId: existing.code, before: { code: existing.code, name: existing.name } },
      auditMeta(ctx),
    );
  });
}

/* ---- stock ---- */

export function listStock(query: ListStockQuery): Promise<StockLevelWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_READ);
  const where: Prisma.InventoryStockLevelWhereInput = { facilityId: actor.facilityId };
  if (query.itemId !== undefined) where.itemId = query.itemId;
  if (query.storeId !== undefined) where.storeId = query.storeId;
  return withReadTransaction(async (tx) => {
    const rows = await repo.listLevels(tx, where);
    const wire = rows.map(levelToWire);
    return query.low === true ? wire.filter((row) => row.low) : wire;
  });
}

export function recordStockMove(input: RecordStockMoveInput, ctx: InventoryRequestContext): Promise<StockMoveWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_MANAGE_STOCK);
  return withFacility(actor.facilityId, async (tx) => {
    const item = await repo.findItemById(tx, actor.facilityId, input.itemId);
    if (item === null) throw new NotFoundError("Inventory item", input.itemId);
    const store = await repo.findStoreById(tx, actor.facilityId, input.storeId);
    if (store === null) throw new NotFoundError("Inventory store", input.storeId);

    const level = await repo.findLevel(tx, actor.facilityId, input.itemId, input.storeId);
    const balanceAfter = (level?.quantity ?? 0) + input.quantity;
    if (balanceAfter < 0) {
      throw new UnprocessableError("That movement would take the store's stock below zero.", {
        details: { onHand: level?.quantity ?? 0, requested: input.quantity },
      });
    }

    await repo.upsertLevel(tx, {
      id: level?.id ?? newId(),
      facilityId: actor.facilityId,
      itemId: input.itemId,
      storeId: input.storeId,
      quantity: balanceAfter,
    });
    const move = await repo.createMove(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      itemId: input.itemId,
      storeId: input.storeId,
      reason: input.reason,
      quantity: input.quantity,
      balanceAfter,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      performedById: actor.userId,
      notes: input.notes ?? null,
      occurredAt: input.occurredAt ?? new Date(),
    });
    await writeAudit(
      tx,
      {
        action: "inventory.stock_move_recorded",
        entityType: "inventory_stock_move",
        entityId: move.id,
        businessId: item.code,
        after: { itemId: input.itemId, storeId: input.storeId, reason: input.reason, quantity: input.quantity, balanceAfter },
      },
      auditMeta(ctx),
    );
    return moveToWire(move);
  });
}

export function listMoves(query: ListMovesQuery): Promise<StockMoveWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.INVENTORY_READ);
  const where: Prisma.InventoryStockMoveWhereInput = { facilityId: actor.facilityId };
  if (query.itemId !== undefined) where.itemId = query.itemId;
  if (query.storeId !== undefined) where.storeId = query.storeId;
  const take = query.take ?? 100;
  return withReadTransaction(async (tx) => (await repo.listMoves(tx, where, take)).map(moveToWire));
}
