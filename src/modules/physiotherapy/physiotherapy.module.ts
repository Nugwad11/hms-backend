/**
 * Physiotherapy module — mounting point.
 *
 * §1.2's physiotherapy read surface lands as one read-only route (task "7.13 —
 * physiotherapy"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/physiotherapy
 *
 * One router factory, guarded by `physiotherapy:read`. The write verb
 * (`physiotherapy:write`) is deliberately absent — session recording,
 * package decrement and discharge land with the Physiotherapy write flow; see
 * `physiotherapy.router.ts`.
 */
export { physiotherapyRouter } from "./physiotherapy.router.js";