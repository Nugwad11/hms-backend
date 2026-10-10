/**
 * Imaging module — mounting point.
 *
 * §1.2's imaging read surface lands as one read-only route (task "7.8 —
 * imaging"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/imaging-requests
 *
 * One router factory, guarded by `imaging:read`. The write verbs
 * (`imaging:write`, `imaging:approve`) are deliberately absent — capture and
 * report sign-off land with the Imaging write flow; see `imaging.router.ts`.
 */
export { imagingRouter } from "./imaging.router.js";
