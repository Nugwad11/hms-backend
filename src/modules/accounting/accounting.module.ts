/**
 * Accounting module — mounting point.
 *
 * Exposes `accountingRouter()`, mounted at `/accounting` behind `billing:read`.
 */
export { accountingRouter } from "./accounting.router.js";
export * from "./schemas.js";
