/**
 * Patients module — mounting point.
 *
 * §1.2 maps `patients` / `getPatient()` to `GET /api/v1/patients` and
 * `GET /api/v1/patients/:emrId`; `patientName` is provided to other lists, not
 * here. The module is write-only for now (registration) — admission, billing
 * and clinical modules write through their own routes — so this router exposes
 * read-only profiles through the authenticated, tenant-scoped group.
 */
export { patientsRouter } from "./patients.router.js";