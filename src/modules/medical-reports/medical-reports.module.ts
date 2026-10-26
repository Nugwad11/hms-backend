/**
 * Medical-reports module — mounting point.
 *
 * Medical reports list and request creation are mounted from `http/router.ts`:
 *
 *   GET /api/v1/medical-reports
 *   POST /api/v1/medical-reports
 *
 * Listing and request creation use the module's read/write permissions.
 * Approving, noting and releasing remain separate workflow transitions.
 */
export { medicalReportsRouter } from "./medical-reports.router.js";