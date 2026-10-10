/**
 * Appointments module — mounting point.
 *
 * §1.2 maps `appointments` / `appointmentsFor()` / `lossFollowUps` to
 * `GET /api/v1/appointments` (+ `?patient=`) and
 * `GET /api/v1/appointments/loss-follow-ups`. Booking (write) lands with the
 * clinics/resources/ResourceBooking slice later; this module exposes the
 * read-only scheduling surface through the authenticated, tenant-scoped group.
 */
export { appointmentsRouter } from "./appointments.router.js";