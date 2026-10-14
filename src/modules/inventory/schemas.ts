/**
 * Inventory — wire schemas.
 *
 * A small, self-contained stock subsystem: the item catalogue, the stores that
 * hold stock, the suppliers it is bought from, and the append-only ledger that
 * moves it in and out. Four resources, one prefix:
 *
 *   /inventory/items        — the item catalogue
 *   /inventory/stores       — physical stockrooms
 *   /inventory/suppliers    — where stock is bought
 *   /inventory/stock        — current on-hand per item per store
 *   /inventory/moves        — the append-only ledger
 *
 * Bodies are `.strict()` and queries `.strip()`, as everywhere. Booleans arrive
 * as the strings `"true"` / `"false"` and are parsed as those two literals rather
 * than through `z.coerce.boolean()` (`Boolean("false")` is `true`), with an
 * idempotent preprocess because `validate` re-parses its own output.
 *
 * `reason` on a stock move is **free text by contract**, mirroring pharmacy's
 * `drug_stock_moves.reason` (ADR-003): the six documented values are the
 * vocabulary, not a closed enum, so a facility can record `cycle_count` without a
 * migration.
 */
import { z } from "zod";

/* ---------------------------------------------------------------- helpers */

const codeField = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be letters, digits, hyphen or underscore");

const nameField = z.string().trim().min(1).max(160);

const booleanQueryField = z
  .preprocess(
    (value) => (value === "true" ? true : value === "false" ? false : value),
    z.boolean(),
  )
  .optional();

/* ------------------------------------------------------------ item bodies */

const itemFields = {
  code: codeField,
  name: nameField,
  category: z.string().trim().max(80).nullable().optional(),
  unit: z.string().trim().min(1).max(24).optional(),
  unitCost: z.coerce.number().min(0).max(1_000_000_000).optional(),
  reorderLevel: z.coerce.number().int().min(0).max(1_000_000).optional(),
  active: z.boolean().optional(),
};

export const createInventoryItemSchema = z.object(itemFields).strict();
export type CreateInventoryItemInput = z.infer<typeof createInventoryItemSchema>;

export const updateInventoryItemSchema = z
  .object(itemFields)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });
export type UpdateInventoryItemInput = z.infer<typeof updateInventoryItemSchema>;

/* ----------------------------------------------------------- store bodies */

const storeFields = {
  code: codeField,
  name: nameField,
  location: z.string().trim().max(160).nullable().optional(),
  active: z.boolean().optional(),
};

export const createInventoryStoreSchema = z.object(storeFields).strict();
export type CreateInventoryStoreInput = z.infer<typeof createInventoryStoreSchema>;

export const updateInventoryStoreSchema = z
  .object(storeFields)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });
export type UpdateInventoryStoreInput = z.infer<typeof updateInventoryStoreSchema>;

/* -------------------------------------------------------- supplier bodies */

const supplierFields = {
  code: codeField,
  name: nameField,
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email().nullable().optional(),
  address: z.string().trim().max(240).nullable().optional(),
  active: z.boolean().optional(),
};

export const createInventorySupplierSchema = z.object(supplierFields).strict();
export type CreateInventorySupplierInput = z.infer<typeof createInventorySupplierSchema>;

export const updateInventorySupplierSchema = z
  .object(supplierFields)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });
export type UpdateInventorySupplierInput = z.infer<typeof updateInventorySupplierSchema>;

/* --------------------------------------------------------- stock movements */

/** `POST /inventory/stock/moves` — one signed ledger entry. */
export const recordStockMoveSchema = z
  .object({
    itemId: z.uuid(),
    storeId: z.uuid(),
    reason: z.string().trim().min(1).max(40),
    /** Signed: positive is stock in, negative is stock out. Never zero. */
    quantity: z.coerce
      .number()
      .int()
      .refine((value) => value !== 0, { message: "quantity must not be zero" }),
    referenceType: z.string().trim().max(40).nullable().optional(),
    referenceId: z.uuid().nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    occurredAt: z.coerce.date().optional(),
  })
  .strict();
export type RecordStockMoveInput = z.infer<typeof recordStockMoveSchema>;

/* ---------------------------------------------------------------- queries */

export const listItemsQuerySchema = z
  .object({
    category: z.string().trim().min(1).max(80).optional(),
    active: booleanQueryField,
    search: z.string().trim().min(1).max(120).optional(),
  })
  .strip();
export type ListItemsQuery = z.infer<typeof listItemsQuerySchema>;

export const listStoresQuerySchema = z.object({ active: booleanQueryField }).strip();
export type ListStoresQuery = z.infer<typeof listStoresQuerySchema>;

export const listSuppliersQuerySchema = z
  .object({ active: booleanQueryField, search: z.string().trim().min(1).max(120).optional() })
  .strip();
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuerySchema>;

export const listStockQuerySchema = z
  .object({
    itemId: z.uuid().optional(),
    storeId: z.uuid().optional(),
    low: booleanQueryField,
  })
  .strip();
export type ListStockQuery = z.infer<typeof listStockQuerySchema>;

export const listMovesQuerySchema = z
  .object({
    itemId: z.uuid().optional(),
    storeId: z.uuid().optional(),
    take: z.coerce.number().int().min(1).max(500).optional(),
  })
  .strip();
export type ListMovesQuery = z.infer<typeof listMovesQuerySchema>;

/* ------------------------------------------------------------- path params */

export const inventoryItemIdParam = z.object({ id: z.uuid() }).strict();
export const inventoryStoreIdParam = z.object({ id: z.uuid() }).strict();
export const inventorySupplierIdParam = z.object({ id: z.uuid() }).strict();

/* --------------------------------------------------------- response shapes */

export interface InventoryItemWire {
  id: string;
  code: string;
  name: string;
  category: string | null;
  unit: string;
  unitCost: number;
  reorderLevel: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryStoreWire {
  id: string;
  code: string;
  name: string;
  location: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventorySupplierWire {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StockLevelWire {
  itemId: string;
  storeId: string;
  item: { id: string; code: string; name: string; unit: string };
  store: { id: string; code: string; name: string };
  quantity: number;
  reorderLevel: number;
  /** True when `quantity <= reorderLevel` and the item has a reorder level. */
  low: boolean;
  updatedAt: string;
}

export interface StockMoveWire {
  id: string;
  itemId: string;
  storeId: string;
  item: { id: string; code: string; name: string; unit: string };
  store: { id: string; code: string; name: string };
  reason: string;
  quantity: number;
  balanceAfter: number | null;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
  occurredAt: string;
  createdAt: string;
}
