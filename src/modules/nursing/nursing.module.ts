/**
 * Nursing module — mounting point.
 *
 * §1.2's five nursing read surfaces land as five read-only routes (task "7.6 —
 * nursing"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/vital-readings    GET /api/v1/clinical-tasks
 *   GET /api/v1/mar               GET /api/v1/fluid-balance
 *   GET /api/v1/special-events
 *
 * One router factory per path, all guarded by `nursing:read`. The write verbs
 * (`nursing:write`, `nursing:administer`) are deliberately absent — they land
 * with the Inpatient Care write flow; see `nursing.router.ts`.
 */
export {
  clinicalTasksRouter,
  fluidBalanceRouter,
  marRouter,
  specialEventsRouter,
  vitalReadingsRouter,
} from "./nursing.router.js";
