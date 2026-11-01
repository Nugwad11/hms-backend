/**
 * Directory — wire schemas.
 *
 * Six §1.2 reference endpoints live here. Each is a read-only list (or a count
 * summary) that the frontend renders from `lib/mock-data.ts`, and each belongs
 * to a domain that has not been built yet — pharmacies will later absorb
 * `/drugs/batches`, the inpatient module `/beds/occupancy`, and so on. Until
 * then they share one small module so the wire contract has exactly one home.
 *
 * ## Deliberate divergences (recorded in BUILD_STATUS.md)
 *
 *   - **`id` is the row's UUID, not a `RES-01` / `RC-01` / `B-1001`-style
 *     label.** The mock seeds those literals but the schema has no business-id
 *     column on `resources`, `referral_companies`, `drug_batches` or
 *     `medical_history_entries`. Fabricating `RES-<n>` ids would have to derive
 *     from a row's position — stable only until a reorder — and would read like
 *     a real identifier to a caller who tried to use it. The UUID is the row's
 *     identity and is stable forever.
 *   - **`drugBatch.forceAvailable` is always `false`.** The mock's `true` flag
 *     exists to force dispensing below zero; it is a dispense-time UI override,
 *     not a stock fact, and no schema column stores it.
 *   - **`clinic` carries no `id`.** The contract type is `{ name, departments }`
 *     and the wire honours that exactly.
 */
import { z } from "zod";
import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * `GET /medical-history?patient=…` — patient is required. As elsewhere,
 * ADR-004: either the `EMR/YY/MM/NNNN` business id or the row UUID is accepted.
 * `.strip()` keeps the wire tolerant of unknown query parameters.
 */
export const medicalHistoryQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]),
  })
  .strip();

export type MedicalHistoryQuery = z.infer<typeof medicalHistoryQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

export interface ClinicWire {
  name: string;
  /** Distinct department values among the clinic's live bookings, sorted. */
  departments: string[];
}

export type ResourceKind = "Location" | "Device";

export interface ResourceWire {
  id: string;
  name: string;
  kind: ResourceKind;
  /** Non-cancelled appointments for this resource today (facility calendar day). */
  bookedToday: number;
}

export type MedicalHistoryStatus = "Active" | "Chronic" | "Resolved";

export interface MedicalHistoryEntryWire {
  id: string;
  patientEmrId: string;
  condition: string;
  /** Year or date the condition was first noted, as stored. */
  since: string;
  status: MedicalHistoryStatus;
  notes?: string;
  recordedAt: string;
}

export interface ReferralCompanyWire {
  id: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address?: string;
}

export const createReferralCompanySchema = z.object({
  name: z.string().trim().min(1).max(200),
  contactPerson: z.string().trim().min(1).max(150),
  phone: z.string().trim().min(1).max(50),
  email: z.string().trim().email().max(150),
  address: z.string().trim().max(255).optional(),
});
export type CreateReferralCompanyInput = z.infer<typeof createReferralCompanySchema>;

export interface DrugBatchWire {
  id: string;
  brand: string;
  batchNo: string;
  /** `YYYY-MM-DD` — a `@db.Date` column, not a timestamp. */
  expiry: string;
  stock: number;
  unit: string;
  /** Always `false` — a dispense-time override, not a stock fact (see header). */
  forceAvailable: boolean;
}

export interface BedOccupancyWire {
  total: number;
  occupied: number;
  available: number;
  cleaning: number;
  reserved: number;
  percentOccupied: number;
}

export const createMedicalHistorySchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  condition: z.string().trim().min(1).max(200),
  since: z.string().trim().min(1),
  status: z.enum(["Active", "Chronic", "Resolved"]).default("Active"),
  notes: z.string().trim().optional(),
});
export type CreateMedicalHistoryInput = z.infer<typeof createMedicalHistorySchema>;