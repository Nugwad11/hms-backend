/**
 * Inpatient module — mounting point.
 *
 * §1.2's `wards` / `beds` / `admissions` land as three read-only routes
 * (task "7.5 — inpatient"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/wards      GET /api/v1/beds      GET /api/v1/admissions
 *
 * `/beds` is co-mounted with directory's `bedsOccupancyRouter`, which owns the
 * gap endpoint `/beds/occupancy`; `recordRoutes` merges both registrations, so
 * the `Allow` header for `/beds/occupancy` stays correct. Absorbing that gap
 * into this module is recorded as a follow-up in `BUILD_STATUS.md` — the
 * directory's occupancy read is untouched here.
 */
export { admissionsRouter, bedsRouter, wardsRouter } from "./inpatient.router.js";
