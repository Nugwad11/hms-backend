/**
 * Referrals router — one path, one permission.
 *
 * §1.2's referrals read surface ships as a single per-path router factory so
 * `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/referrals — the referral ledger
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `referrals:read`.
 *
 * **Deliberately not here:** every write verb. `referrals:write` exists in
 * `constants.ts`, but recording a referral and the external-import job write
 * the row **and** its batch/patient links together — and a half-wired verb is
 * worse than an absent one. The contract has no filter vocabulary, so the
 * query is stripped-and-ignored rather than exposed.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { listReferrals } from "./service.js";
import { referralsQuerySchema } from "./schemas.js";

/** `GET /api/v1/referrals` — no filters; the whole ledger, newest first. */
export function referralsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.REFERRALS_READ),
    validate({ query: referralsQuerySchema }),
    async (_req, res) => {
      ok(res, await listReferrals());
    },
  );
  return router;
}