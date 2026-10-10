/**
 * Invitation router — the one deliberately anonymous part of the admin domain.
 *
 * An invitee has no account and no session, so these two paths cannot sit behind
 * `authenticate`: they are mounted in the public group in `router.ts`, and the
 * token in the URL is the entire credential.
 *
 *   GET  /api/v1/invitations/:token          — who is this for? (safe to render)
 *   POST /api/v1/invitations/:token/accept   — set the password, activate
 *
 * Both are idempotent-ish by construction: the preview deletes nothing and the
 * accept consumes the token exactly once (the service's `consumeToken` is a
 * conditional `updateMany`, so a double submit loses the race rather than
 * resetting the password twice).
 */
import { Router, type Request } from "express";

import { normaliseIp } from "../../../http/middleware/audit.js";
import { requireJsonBody } from "../../../http/middleware/not-found.js";
import { currentContext } from "../../../http/middleware/request-context.js";
import { validate } from "../../../http/middleware/validate.js";
import { ok } from "../../../http/response.js";
import * as service from "../service.js";
import { acceptInvitationSchema, invitationTokenParam } from "../schemas.js";

function facts(req: Request): service.AdminRequestContext {
  return service.contextFromRequest({
    requestId: currentContext()?.requestId ?? "n/a",
    ip: req.ip === undefined ? undefined : normaliseIp(req.ip),
    userAgent: req.get("user-agent"),
  });
}

export function invitationsRouter(): Router {
  const router = Router();

  router.get("/:token", validate({ params: invitationTokenParam }), async (req, res) => {
    const { token } = invitationTokenParam.parse(req.params);
    ok(res, await service.previewInvitation(token));
  });

  router.post(
    "/:token/accept",
    requireJsonBody,
    validate({ params: invitationTokenParam, body: acceptInvitationSchema }),
    async (req, res) => {
      const { token } = invitationTokenParam.parse(req.params);
      const result = await service.acceptInvitation(
        token,
        acceptInvitationSchema.parse(req.body),
        facts(req),
      );
      ok(res, result);
    },
  );

  return router;
}
