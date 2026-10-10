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
import { created, sendPaginated } from "../../http/response.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { createAppointment, listAppointments, listMissedAppointments } from "./service.js";
import { appointmentCreateSchema, appointmentsListQuerySchema } from "./schemas.js";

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

/** Factory so `router.ts` can mount a fresh router per `createApp`. */
export function appointmentsRouter(): Router {
  return router;
}