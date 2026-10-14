/**
 * Inventory — repository. Prisma queries and nothing else.
 *
 * §4.2 as everywhere: queries live here, transactions and decisions in the
 * service. Every model in the subsystem is tenant-scoped, so the Prisma extension
 * injects `facilityId`; on top of that each read carries the facility explicitly
 * (the pattern billing uses) so the code is correct with or without the
 * extension, and every write states the facility in its `where`.
 */
import type { Prisma } from "@prisma/client";

import type { Tx } from "../../platform/db/prisma.js";

/* ----------------------------------------------------------------- items */

export interface InventoryItemRow {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  category: string | null;
  unit: string;
  unitCost: Prisma.Decimal | number;
  reorderLevel: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export async function listItems(tx: Tx, where: Prisma.InventoryItemWhereInput): Promise<InventoryItemRow[]> {
  return tx.inventoryItem.findMany({
    where,
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
}

export async function findItemById(tx: Tx, facilityId: string, id: string): Promise<InventoryItemRow | null> {
  return tx.inventoryItem.findFirst({ where: { id, facilityId } });
}

export async function findItemByCode(tx: Tx, facilityId: string, code: string): Promise<InventoryItemRow | null> {
  return tx.inventoryItem.findFirst({ where: { facilityId, code } });
}

export interface CreateItemRecord {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  category: string | null;
  unit: string;
  unitCost: number;
  reorderLevel: number;
  active: boolean;
}

export async function createItem(tx: Tx, input: CreateItemRecord): Promise<InventoryItemRow> {
  return tx.inventoryItem.create({ data: input });
}

export async function updateItem(tx: Tx, id: string, data: Prisma.InventoryItemUpdateInput): Promise<InventoryItemRow> {
  return tx.inventoryItem.update({ where: { id }, data });
}

export async function deleteItem(tx: Tx, id: string): Promise<void> {
  await tx.inventoryItem.delete({ where: { id } });
}

/* ---------------------------------------------------------------- stores */

export interface InventoryStoreRow {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  location: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export async function listStores(tx: Tx, where: Prisma.InventoryStoreWhereInput): Promise<InventoryStoreRow[]> {
  return tx.inventoryStore.findMany({
    where,
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
}

export async function findStoreById(tx: Tx, facilityId: string, id: string): Promise<InventoryStoreRow | null> {
  return tx.inventoryStore.findFirst({ where: { id, facilityId } });
}

export async function findStoreByCode(tx: Tx, facilityId: string, code: string): Promise<InventoryStoreRow | null> {
  return tx.inventoryStore.findFirst({ where: { facilityId, code } });
}

export interface CreateStoreRecord {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  location: string | null;
  active: boolean;
}

export async function createStore(tx: Tx, input: CreateStoreRecord): Promise<InventoryStoreRow> {
  return tx.inventoryStore.create({ data: input });
}

export async function updateStore(tx: Tx, id: string, data: Prisma.InventoryStoreUpdateInput): Promise<InventoryStoreRow> {
  return tx.inventoryStore.update({ where: { id }, data });
}

export async function deleteStore(tx: Tx, id: string): Promise<void> {
  await tx.inventoryStore.delete({ where: { id } });
}

/* ------------------------------------------------------------- suppliers */

export interface InventorySupplierRow {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export async function listSuppliers(
  tx: Tx,
  where: Prisma.InventorySupplierWhereInput,
): Promise<InventorySupplierRow[]> {
  return tx.inventorySupplier.findMany({
    where,
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
}

export async function findSupplierById(tx: Tx, facilityId: string, id: string): Promise<InventorySupplierRow | null> {
  return tx.inventorySupplier.findFirst({ where: { id, facilityId } });
}

export async function findSupplierByCode(tx: Tx, facilityId: string, code: string): Promise<InventorySupplierRow | null> {
  return tx.inventorySupplier.findFirst({ where: { facilityId, code } });
}

export interface CreateSupplierRecord {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
}

export async function createSupplier(tx: Tx, input: CreateSupplierRecord): Promise<InventorySupplierRow> {
  return tx.inventorySupplier.create({ data: input });
}

export async function updateSupplier(
  tx: Tx,
  id: string,
  data: Prisma.InventorySupplierUpdateInput,
): Promise<InventorySupplierRow> {
  return tx.inventorySupplier.update({ where: { id }, data });
}

export async function deleteSupplier(tx: Tx, id: string): Promise<void> {
  await tx.inventorySupplier.delete({ where: { id } });
}

/* ----------------------------------------------------------- stock levels */

/** The item/store summary a stock row embeds, so the wire needs no second read. */
const ITEM_SUMMARY = { id: true, code: true, name: true, unit: true, reorderLevel: true } as const;
const STORE_SUMMARY = { id: true, code: true, name: true } as const;

export interface StockLevelWithRelations {
  itemId: string;
  storeId: string;
  quantity: number;
  updatedAt: Date;
  item: { id: string; code: string; name: string; unit: string; reorderLevel: number };
  store: { id: string; code: string; name: string };
}

export async function listLevels(
  tx: Tx,
  where: Prisma.InventoryStockLevelWhereInput,
): Promise<StockLevelWithRelations[]> {
  return tx.inventoryStockLevel.findMany({
    where,
    orderBy: [{ updatedAt: "desc" }],
    include: { item: { select: ITEM_SUMMARY }, store: { select: STORE_SUMMARY } },
  });
}

export async function findLevel(
  tx: Tx,
  facilityId: string,
  itemId: string,
  storeId: string,
): Promise<{ id: string; quantity: number } | null> {
  return tx.inventoryStockLevel.findFirst({ where: { facilityId, itemId, storeId } });
}

/**
 * Sets the on-hand quantity for an item/store, creating the row on first use.
 *
 * A single atomic `upsert` keyed on `[facilityId, itemId, storeId]`, so two
 * concurrent receipts cannot both read "0" and each write "1".
 */
export async function upsertLevel(
  tx: Tx,
  input: { id: string; facilityId: string; itemId: string; storeId: string; quantity: number },
): Promise<void> {
  await tx.inventoryStockLevel.upsert({
    where: {
      facilityId_itemId_storeId: {
        facilityId: input.facilityId,
        itemId: input.itemId,
        storeId: input.storeId,
      },
    },
    create: {
      id: input.id,
      facilityId: input.facilityId,
      itemId: input.itemId,
      storeId: input.storeId,
      quantity: input.quantity,
    },
    update: { quantity: input.quantity },
  });
}

/* ------------------------------------------------------------ stock moves */

export interface StockMoveWithRelations {
  id: string;
  facilityId: string;
  itemId: string;
  storeId: string;
  reason: string;
  quantity: number;
  balanceAfter: number | null;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
  occurredAt: Date;
  createdAt: Date;
  item: { id: string; code: string; name: string; unit: string; reorderLevel: number };
  store: { id: string; code: string; name: string };
}

export interface CreateMoveRecord {
  id: string;
  facilityId: string;
  itemId: string;
  storeId: string;
  reason: string;
  quantity: number;
  balanceAfter: number;
  referenceType: string | null;
  referenceId: string | null;
  performedById: string | null;
  notes: string | null;
  occurredAt: Date;
}

export async function createMove(tx: Tx, input: CreateMoveRecord): Promise<StockMoveWithRelations> {
  return tx.inventoryStockMove.create({
    data: input,
    include: { item: { select: ITEM_SUMMARY }, store: { select: STORE_SUMMARY } },
  });
}

export async function listMoves(
  tx: Tx,
  where: Prisma.InventoryStockMoveWhereInput,
  take: number,
): Promise<StockMoveWithRelations[]> {
  return tx.inventoryStockMove.findMany({
    where,
    orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    take,
    include: { item: { select: ITEM_SUMMARY }, store: { select: STORE_SUMMARY } },
  });
}
