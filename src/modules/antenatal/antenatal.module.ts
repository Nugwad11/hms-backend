/**
 * Antenatal module — mounting point.
 *
 * §1.2's antenatal read surface lands as one read-only route (task "7.14 —
 * antenatal"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/antenatal
 *
 * One router factory, guarded by `antenatal:read`. The write verb
 * (`antenatal:write`) is deliberately absent — booking, visit recording and
 * outcome land with the Antenatal write flow; see `antenatal.router.ts`.
 */
export { antenatalRouter } from "./antenatal.router.js";