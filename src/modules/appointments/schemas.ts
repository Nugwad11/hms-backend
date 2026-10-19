/**
 * Appointments — wire schemas.
 *
 * The wire `Appointment` shape is the frontend contract (`hms-frontend/lib/types.ts`),
 * mapped to the `appointments` table and its five relations. Two deliberate
 * divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - `clinic`, `department` and `clinician` are `string | null` here. Their
 *     source columns are nullable (`clinicId`, `department`, `clinicianId`) and
 *     a booking can predate staff/clinic assignment. The mock contract types
 *     them non-null because its seed always populated them.
 *   - `room`, `referredBy` and `referralCompany` are omitted when absent, not
 *     `null` — matching the contract's optional (`?:`) fields.
 *
 * `?patient=` accepts either a patient EMR id (`EMR/20/05/0001`) or a patient
 * UUID — ADR-004's "accept either on input". The frontend always sends the EMR
 * id; the UUID path exists for internal callers.
 */
import { z } from "zod";
import { PAGINATION } from "../../config/constants.js";
import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * List query — shares the auth/patients `limit` shape (plain `.default()`, so
 * the inferred output has a number, not `number | undefined`). `.strip()` keeps
 * the wire tolerant of unknown query parameters.
 */
export const appointmentsListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
    cursor: z.string().optional(),
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type AppointmentListQuery = z.infer<typeof appointmentsListQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

export type AppointmentWireType = "Regular visit" | "Follow up visit" | "Investigation review";
export type AppointmentWireState = "Confirmed" | "Unconfirmed" | "Missed";

export interface AppointmentWire {
  /** The `APT/YY/MM/NNNN` business id, not the row's UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  patientPhone?: string | null;
  clinic: string | null;
  department: string | null;
  clinician: string | null;
  room?: string;
  type: AppointmentWireType;
  state: AppointmentWireState;
  start: string;
  durationMinutes: number;
  walkIn: boolean;
  referredBy?: string;
  referralCompany?: string;
  checkedIn: boolean;
}

export const appointmentIdParamSchema = z.preprocess(
  (val) => (Array.isArray(val) ? val.join("/") : val),
  z.string().trim().min(1),
);

export const appointmentParamsSchema = z.object({
  id: appointmentIdParamSchema,
});

export const appointmentCreateSchema = z
  .object({
    patientEmrId: patientEmrIdSchema,
    clinicId: z.string().min(1).optional(),
    clinicianId: z.string().min(1).optional(),
    roomResourceId: z.string().min(1).optional(),
    department: z.string().trim().min(1).max(120).optional(),
    appointmentType: z.enum(["Regular visit", "Follow up visit", "Investigation review"]),
    state: z.enum(["Confirmed", "Unconfirmed", "Missed"]).default("Confirmed"),
    startsAt: z.coerce.date(),
    durationMinutes: z.coerce.number().int().min(5).max(480).default(20),
    walkIn: z.coerce.boolean().default(false),
    referredBy: z.string().trim().max(120).optional(),
    referralCompanyId: z.string().min(1).optional(),
  })
  .strip();

export type AppointmentCreateInput = z.infer<typeof appointmentCreateSchema>;

export const appointmentUpdateSchema = z
  .object({
    state: z.enum(["Confirmed", "Unconfirmed", "Missed"]).optional(),
    checkedIn: z.boolean().optional(),
    cancelled: z.boolean().optional(),
    cancelReason: z.string().trim().max(500).nullable().optional(),
    startsAt: z.coerce.date().optional(),
    durationMinutes: z.coerce.number().int().min(5).max(480).optional(),
    department: z.string().trim().min(1).max(120).nullable().optional(),
    clinicId: z.string().nullable().optional(),
    clinicianId: z.string().nullable().optional(),
    roomResourceId: z.string().nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strip()
  .refine((data) => Object.keys(data).length > 0, {
    message: "supply at least one field to update",
  });

export type AppointmentUpdateInput = z.infer<typeof appointmentUpdateSchema>;