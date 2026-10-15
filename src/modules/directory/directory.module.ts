/**
 * Directory module — mounting point.
 *
 * Reference-list endpoints: `/clinics`, `/departments`, `/resources`,
 * `/medical-history`, `/referral-companies`, `/drugs/batches` and
 * `/beds/occupancy`. Read-only; each router is mounted at its fixed prefix by
 * `router.ts` and applies its own read permission (see `directory.router.ts`).
 */
export {
  bedsOccupancyRouter,
  clinicsRouter,
  departmentsRouter,
  drugBatchesRouter,
  medicalHistoryRouter,
  referralCompaniesRouter,
  resourcesRouter,
} from "./directory.router.js";