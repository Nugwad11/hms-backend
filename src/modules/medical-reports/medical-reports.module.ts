/**
 * Medical-reports module — mounting point.
 *
 * §1.2's medical-reports read surface lands as one read-only route (task
 * "7.15 — medical reports"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/medical-reports
 *
 * One router factory, guarded by `medical_reports:read`. There is no write
 * permission in the vocabulary yet; approving, noting and releasing land with
 * the Medical Reports write flow — see `medical-reports.router.ts`.
 */
export { medicalReportsRouter } from "./medical-reports.router.js";