/**
 * Encounters router.
 *
 * `GET /api/v1/encounters` — the clinic queue, optional `?patient=` (EMR id or
 * patient UUID, ADR-004). `POST /api/v1/encounters` opens a new encounter. The
 * group mount in `router.ts` applies `authenticate` + `requireTenant`; the routes
 * then demand `encounters:read` and `encounters:write` respectively.
 *
 * The sign/close verb (`encounters:sign`) and the §7.8 chart (`PUT /:id/steps/:n`)
 * are deliberately not here: this module ships the queue read and encounter
 * creation. The remaining write surface lands with the Chart/SOAP flow.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createEncounter, listEncounters } from "./service.js";
import { createEncounterSchema, encountersQuerySchema } from "./schemas.js";

export function encountersRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.ENCOUNTERS_READ),
    validate({ query: encountersQuerySchema }),
    async (req, res) => {
      ok(res, await listEncounters(encountersQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.ENCOUNTERS_WRITE),
    requireJsonBody,
    validate({ body: createEncounterSchema }),
    async (req, res) => {
      const encounter = await createEncounter(createEncounterSchema.parse(req.body));
      created(res, encounter, `${req.baseUrl}/${encodeURIComponent(encounter.id)}`);
    },
  );
  return router;
}