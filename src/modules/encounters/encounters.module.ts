/**
 * Encounters module — mounting point.
 *
 * §1.2's `encounters` / `encountersFor()` land as `GET /api/v1/encounters`
 * (task "7.x — encounters"). Read-only for now: the route sits in the
 * authenticated group under `encounters:read` and returns a plain `{ data }`
 * list of the clinic queue.
 */
export { encountersRouter } from "./encounters.router.js";