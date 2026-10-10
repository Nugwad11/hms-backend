/**
 * Procedures module — mounting point.
 *
 * §1.2's procedure read surface lands as one read-only route (task "7.10 —
 * procedures"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/procedures
 *
 * One router factory, guarded by `procedures:read`. The write verbs
 * (`procedures:write`) are deliberately absent — starting, concluding and
 * cancelling a procedure, the pre-op checklist and the bill line land with the
 * Procedures write flow; see `procedures.router.ts`.
 */
export { proceduresRouter } from "./procedures.router.js";