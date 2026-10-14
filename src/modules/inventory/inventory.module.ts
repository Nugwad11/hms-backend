/**
 * Inventory module — mounting point.
 *
 * One router, `inventoryRouter()`, mounted at `/inventory`. It owns the item
 * catalogue, stores, suppliers, on-hand levels and the stock ledger; nothing in
 * it is imported by another module (§4.3).
 */
export { inventoryRouter } from "./inventory.router.js";
