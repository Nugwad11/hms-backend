/**
 * Pharmacy module — mounting point.
 *
 * Pharmacy prescription reads and batch stock management, mounted from
 * `http/router.ts`:
 *
 *   GET /api/v1/prescriptions
 *   GET /api/v1/drugs
 *
 * `drugsRouter` co-mounts with `directory`'s `drugBatchesRouter` under `/drugs`.
 * Batch receipts are guarded by `pharmacy:manage_stock`; dispensing remains
 * absent until its prescription, billing and stock writes can be atomic.
 */
export { drugsRouter, prescriptionsRouter } from "./pharmacy.router.js";