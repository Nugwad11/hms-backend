/**
 * Consumables module — mounting point.
 *
 * §1.2's consumable read surface lands as one read-only route (task "7.11 —
 * consumable requests"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/consumable-requests
 *
 * One router factory, guarded by `consumables:read`. The write verbs
 * (`consumables:write`) are deliberately absent — filling, completing and
 * cancelling a request, the quantity / batch stamps and the stock move land
 * with the Consumables write flow; see `consumables.router.ts`.
 */
export { consumableRequestsRouter } from "./consumables.router.js";