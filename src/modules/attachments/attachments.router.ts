import { Router } from "express";
import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createAttachment, listAttachments } from "./service.js";
import { attachmentsQuerySchema, createAttachmentSchema } from "./schemas.js";

export function attachmentsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.PATIENTS_READ),
    validate({ query: attachmentsQuerySchema }),
    async (req, res) => {
      ok(res, await listAttachments(attachmentsQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.PATIENTS_WRITE),
    validate({ body: createAttachmentSchema }),
    async (req, res) => {
      const doc = await createAttachment(createAttachmentSchema.parse(req.body));
      created(res, doc, `${req.baseUrl}/${doc.id}`);
    },
  );
  return router;
}
