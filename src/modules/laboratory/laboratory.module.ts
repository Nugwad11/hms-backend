/**
 * Laboratory module — mounting point.
 *
 * §1.2's lab read surface lands as one read-only route (task "7.7 —
 * laboratory"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/lab-requests
 *
 * One router factory, guarded by `lab:read`. The write verbs (`lab:write`,
 * `lab:approve`) are deliberately absent — result entry and sign-off land
 * with the Laboratory write flow; see `laboratory.router.ts`.
 */
export { laboratoryRouter } from "./laboratory.router.js";
