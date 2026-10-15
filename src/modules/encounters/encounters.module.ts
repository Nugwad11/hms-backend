/**
 * Encounters module — mounting point.
 *
 * §1.2's `encounters` / `encountersFor()` land as `GET /api/v1/encounters`
 * (task "7.x — encounters"), and `POST /api/v1/encounters` (guide 10.4) opens a
 * new encounter. Both routes sit in the authenticated group — the read under
 * `encounters:read`, the write under `encounters:write`. The §7.8 chart
 * (`PUT /:id/steps/:n`) and sign/close are the next slice of 10.4.
 */
export { encountersRouter } from "./encounters.router.js";