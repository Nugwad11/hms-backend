/**
 * Appointments router.
 *
 * §1.2 maps `appointments`, `appointmentsFor()` and `lossFollowUps` to two
 * endpoints: `GET /api/v1/appointments` (with the `?patient=` filter) and
 * `GET /api/v1/appointments/loss-follow-ups`. There is no single-appointment
 * route in §1.2's table, so `loss-follow-ups` is registered beside the list and
 * nothing here needs to order a wildcard before a literal.
 *
 * ## Permission
 *
 * Both routes sit in the authenticated group (`router.ts` applies
 * `authenticate` + `requireTenant`) and demand `scheduling:read` themselves —
 * the read half of the scheduling permission pair.
 */
import { Router } from "express";
import { created, ok, sendPaginated } from "../../http/response.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import {
  createAppointment,
  getAppointment,
  listAppointments,
  listMissedAppointments,
  updateAppointment,
} from "./service.js";
import {
  appointmentCreateSchema,
  appointmentParamsSchema,
  appointmentUpdateSchema,
  appointmentsListQuerySchema,
} from "./schemas.js";

const router = Router();

router.get(
  "/",
  requirePermission("scheduling:read"),
  validate({ query: appointmentsListQuerySchema }),
  async (req, res) => {
    sendPaginated(res, await listAppointments(appointmentsListQuerySchema.parse(req.query)));
  },
);

router.get(
  "/loss-follow-ups",
  requirePermission("scheduling:read"),
  validate({ query: appointmentsListQuerySchema }),
  async (req, res) => {
    sendPaginated(res, await listMissedAppointments(appointmentsListQuerySchema.parse(req.query)));
  },
);

router.post(
  "/",
  requirePermission("scheduling:write"),
  requireJsonBody,
  validate({ body: appointmentCreateSchema }),
  async (req, res) => {
    const payload = appointmentCreateSchema.parse(req.body);
    const record = await createAppointment(payload);
    created(res, record, `${req.baseUrl}/${record.id}`);
  },
);

router.patch(
  "/*id",
  requirePermission("scheduling:write"),
  requireJsonBody,
  validate({ params: appointmentParamsSchema, body: appointmentUpdateSchema }),
  async (req, res) => {
    const { id } = appointmentParamsSchema.parse(req.params);
    const payload = appointmentUpdateSchema.parse(req.body);
    const updated = await updateAppointment(id, payload);
    ok(res, updated);
  },
);

router.get(
  "/*id",
  requirePermission("scheduling:read"),
  validate({ params: appointmentParamsSchema }),
  async (req, res) => {
    const { id } = appointmentParamsSchema.parse(req.params);
    ok(res, await getAppointment(id));
  },
);

/** Factory so `router.ts` can mount a fresh router per `createApp`. */
export function appointmentsRouter(): Router {
  return router;
}