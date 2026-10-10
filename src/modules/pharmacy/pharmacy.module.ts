/**
 * Pharmacy module — mounting point.
 *
 * §1.2's pharmacy read surface lands as two read-only routes (task "7.9 —
 * pharmacy"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/prescriptions
 *   GET /api/v1/drugs
 *
 * Two router factories, both guarded by `pharmacy:read`. `drugsRouter`
 * co-mounts with `directory`'s `drugBatchesRouter` under `/drugs`. The write
 * verbs (`pharmacy:write` and the dispense / stock permissions) are
 * deliberately absent — filling a prescription and running the stock ledger
 * land with the Pharmacy write flow; see `pharmacy.router.ts`.
 */
export { drugsRouter, prescriptionsRouter } from "./pharmacy.router.js";