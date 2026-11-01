/**
 * Referrals module — mounting point.
 *
 * §1.2's referrals read surface lands as one read-only route (task "7.16 —
 * referrals"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/referrals
 *
 * One router factory, guarded by `referrals:read`. The write verb
 * (`referrals:write`) is deliberately absent — recording a referral and the
 * external-import job land with the Referrals write flow; see
 * `referrals.router.ts`.
 */
export { publicReferralsRouter, referralsRouter } from "./referrals.router.js";