/**
 * Inventory router — `/api/v1/inventory/*`.
 *
 * Mounted inside the authenticated group; each route states its own permission:
 *
 *   `inventory:read`         — items, stores, suppliers, on-hand, ledger
 *   `inventory:write`        — creating, editing and removing items/stores/suppliers
 *   `inventory:manage_stock` — recording a movement
 *
 * The route paths are relative to the `/inventory` mount, matching how `admin`
 * registers its sub-resources under `/admin`.
 */
import { Router, type Request } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { normaliseIp } from "../../http/middleware/audit.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { validate } from "../../http/middleware/validate.js";
import { created, noContent, ok } from "../../http/response.js";
import * as service from "./service.js";
import {
  createInventoryItemSchema,
  createInventoryStoreSchema,
  createInventorySupplierSchema,
  inventoryItemIdParam,
  inventoryStoreIdParam,
  inventorySupplierIdParam,
  listItemsQuerySchema,
  listMovesQuerySchema,
  listStockQuerySchema,
  listStoresQuerySchema,
  listSuppliersQuerySchema,
  recordStockMoveSchema,
  updateInventoryItemSchema,
  updateInventoryStoreSchema,
  updateInventorySupplierSchema,
} from "./schemas.js";

function facts(req: Request): service.InventoryRequestContext {
  return service.contextFromRequest({
    requestId: currentContext()?.requestId ?? "n/a",
    ip: req.ip === undefined ? undefined : normaliseIp(req.ip),
    userAgent: req.get("user-agent"),
  });
}

export function inventoryRouter(): Router {
  const router = Router();

  /* ------------------------------------------------------------- items */

  router.get(
    "/items",
    requirePermission(PERMISSIONS.INVENTORY_READ),
    validate({ query: listItemsQuerySchema }),
    async (req, res) => {
      ok(res, await service.listItems(listItemsQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/items",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    requireJsonBody,
    validate({ body: createInventoryItemSchema }),
    async (req, res) => {
      const item = await service.createItem(createInventoryItemSchema.parse(req.body), facts(req));
      created(res, item, `${req.baseUrl}/items/${item.id}`);
    },
  );

  router.patch(
    "/items/:id",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    requireJsonBody,
    validate({ params: inventoryItemIdParam, body: updateInventoryItemSchema }),
    async (req, res) => {
      const { id } = inventoryItemIdParam.parse(req.params);
      ok(res, await service.updateItem(id, updateInventoryItemSchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/items/:id",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    validate({ params: inventoryItemIdParam }),
    async (req, res) => {
      const { id } = inventoryItemIdParam.parse(req.params);
      await service.deleteItem(id, facts(req));
      noContent(res);
    },
  );

  /* ------------------------------------------------------------ stores */

  router.get(
    "/stores",
    requirePermission(PERMISSIONS.INVENTORY_READ),
    validate({ query: listStoresQuerySchema }),
    async (req, res) => {
      ok(res, await service.listStores(listStoresQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/stores",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    requireJsonBody,
    validate({ body: createInventoryStoreSchema }),
    async (req, res) => {
      const store = await service.createStore(createInventoryStoreSchema.parse(req.body), facts(req));
      created(res, store, `${req.baseUrl}/stores/${store.id}`);
    },
  );

  router.patch(
    "/stores/:id",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    requireJsonBody,
    validate({ params: inventoryStoreIdParam, body: updateInventoryStoreSchema }),
    async (req, res) => {
      const { id } = inventoryStoreIdParam.parse(req.params);
      ok(res, await service.updateStore(id, updateInventoryStoreSchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/stores/:id",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    validate({ params: inventoryStoreIdParam }),
    async (req, res) => {
      const { id } = inventoryStoreIdParam.parse(req.params);
      await service.deleteStore(id, facts(req));
      noContent(res);
    },
  );

  /* --------------------------------------------------------- suppliers */

  router.get(
    "/suppliers",
    requirePermission(PERMISSIONS.INVENTORY_READ),
    validate({ query: listSuppliersQuerySchema }),
    async (req, res) => {
      ok(res, await service.listSuppliers(listSuppliersQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/suppliers",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    requireJsonBody,
    validate({ body: createInventorySupplierSchema }),
    async (req, res) => {
      const supplier = await service.createSupplier(createInventorySupplierSchema.parse(req.body), facts(req));
      created(res, supplier, `${req.baseUrl}/suppliers/${supplier.id}`);
    },
  );

  router.patch(
    "/suppliers/:id",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    requireJsonBody,
    validate({ params: inventorySupplierIdParam, body: updateInventorySupplierSchema }),
    async (req, res) => {
      const { id } = inventorySupplierIdParam.parse(req.params);
      ok(res, await service.updateSupplier(id, updateInventorySupplierSchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/suppliers/:id",
    requirePermission(PERMISSIONS.INVENTORY_WRITE),
    validate({ params: inventorySupplierIdParam }),
    async (req, res) => {
      const { id } = inventorySupplierIdParam.parse(req.params);
      await service.deleteSupplier(id, facts(req));
      noContent(res);
    },
  );

  /* ------------------------------------------------------------- stock */

  router.get(
    "/stock",
    requirePermission(PERMISSIONS.INVENTORY_READ),
    validate({ query: listStockQuerySchema }),
    async (req, res) => {
      ok(res, await service.listStock(listStockQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/stock/moves",
    requirePermission(PERMISSIONS.INVENTORY_MANAGE_STOCK),
    requireJsonBody,
    validate({ body: recordStockMoveSchema }),
    async (req, res) => {
      const move = await service.recordStockMove(recordStockMoveSchema.parse(req.body), facts(req));
      created(res, move, `${req.baseUrl}/moves/${move.id}`);
    },
  );

  router.get(
    "/moves",
    requirePermission(PERMISSIONS.INVENTORY_READ),
    validate({ query: listMovesQuerySchema }),
    async (req, res) => {
      ok(res, await service.listMoves(listMovesQuerySchema.parse(req.query)));
    },
  );

  return router;
}
