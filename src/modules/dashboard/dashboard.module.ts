/**
 * Dashboard module — mounting point.
 *
 * Task "8.x": the three read endpoints the frontend's dashboard and topbar need,
 * mounted from `http/router.ts`:
 *
 *   GET /api/v1/dashboard/summary
 *   GET /api/v1/dashboard/nav-counts
 *   GET /api/v1/alerts
 *
 * `/dashboard` and `/alerts` are separate mounts even though one router factory
 * each serves them; both are aggregated reads over data other modules own, and
 * neither writes.
 */
export { dashboardRouter } from "./dashboard.router.js";
export { alertsRouter } from "./alerts.router.js";