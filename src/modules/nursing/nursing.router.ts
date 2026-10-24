/**
 * Nursing router — five prefixes, one permission.
 *
 * §1.2's nursing read surface ships as five per-path router factories so
 * `router.ts` mounts each prefix explicitly (the same shape as inpatient):
 *
 *   GET /api/v1/vital-readings   — the observation chart, `?patient=`
 *   GET /api/v1/clinical-tasks   — the task board, `?patient=`
 *   GET /api/v1/mar              — the medication chart, `?patient=`
 *   GET /api/v1/fluid-balance    — the balance chart, `?patient=`
 *   GET /api/v1/special-events   — ward- and patient-level events, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; each route then
 * demands `nursing:read`.
 *
 * **Deliberately not here:** every write verb. `nursing:write` and
 * `nursing:administer` exist in `constants.ts`, but recording an observation,
 * ticking a task or administering a dose means writing vitals, task counters,
 * MAR status and stock movement **together** — the Inpatient Care write flow —
 * and a half-wired verb is worse than an absent one.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, noContent, ok } from "../../http/response.js";
import {
  createClinicalTask,
  createMarEntry,
  createSpecialEvent,
  deleteClinicalTask,
  listClinicalTasks,
  listFluidEntries,
  listMarEntries,
  listSpecialEvents,
  listVitalReadings,
  updateClinicalTask,
} from "./service.js";
import {
  createClinicalTaskSchema,
  createMarEntrySchema,
  createSpecialEventSchema,
  clinicalTaskIdParam,
  nursingListQuerySchema,
  updateClinicalTaskSchema,
} from "./schemas.js";

/** `GET /api/v1/vital-readings` — optional `?patient=` (EMR id or patient UUID). */
export function vitalReadingsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.NURSING_READ),
    validate({ query: nursingListQuerySchema }),
    async (req, res) => {
      ok(res, await listVitalReadings(nursingListQuerySchema.parse(req.query)));
    },
  );
  return router;
}

/** `GET /api/v1/clinical-tasks` — optional `?patient=`. */
export function clinicalTasksRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.NURSING_READ),
    validate({ query: nursingListQuerySchema }),
    async (req, res) => {
      ok(res, await listClinicalTasks(nursingListQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.NURSING_WRITE),
    validate({ body: createClinicalTaskSchema }),
    async (req, res) => {
      const task = await createClinicalTask(createClinicalTaskSchema.parse(req.body));
      created(res, task, `${req.baseUrl}/${task.id}`);
    },
  );
  router.patch(
    "/:id",
    requirePermission(PERMISSIONS.NURSING_WRITE),
    validate({ params: clinicalTaskIdParam, body: updateClinicalTaskSchema }),
    async (req, res) => {
      const { id } = clinicalTaskIdParam.parse(req.params);
      const task = await updateClinicalTask(id, updateClinicalTaskSchema.parse(req.body));
      ok(res, task);
    },
  );
  router.delete(
    "/:id",
    requirePermission(PERMISSIONS.NURSING_WRITE),
    validate({ params: clinicalTaskIdParam }),
    async (req, res) => {
      const { id } = clinicalTaskIdParam.parse(req.params);
      await deleteClinicalTask(id);
      noContent(res);
    },
  );
  return router;
}

/** `GET /api/v1/mar` — optional `?patient=`. */
export function marRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.NURSING_READ),
    validate({ query: nursingListQuerySchema }),
    async (req, res) => {
      ok(res, await listMarEntries(nursingListQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.NURSING_WRITE),
    validate({ body: createMarEntrySchema }),
    async (req, res) => {
      const entry = await createMarEntry(createMarEntrySchema.parse(req.body));
      created(res, entry, `${req.baseUrl}/${entry.id}`);
    },
  );
  return router;
}

/** `GET /api/v1/fluid-balance` — optional `?patient=`. */
export function fluidBalanceRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.NURSING_READ),
    validate({ query: nursingListQuerySchema }),
    async (req, res) => {
      ok(res, await listFluidEntries(nursingListQuerySchema.parse(req.query)));
    },
  );
  return router;
}

/** `GET /api/v1/special-events` — optional `?patient=`. */
export function specialEventsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.NURSING_READ),
    validate({ query: nursingListQuerySchema }),
    async (req, res) => {
      ok(res, await listSpecialEvents(nursingListQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.NURSING_WRITE),
    validate({ body: createSpecialEventSchema }),
    async (req, res) => {
      const event = await createSpecialEvent(createSpecialEventSchema.parse(req.body));
      created(res, event, `${req.baseUrl}/${event.id}`);
    },
  );
  return router;
}
