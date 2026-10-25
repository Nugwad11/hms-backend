/**
 * Pharmacy — wire schemas.
 *
 * §1.2's pharmacy read surface (`GET /prescriptions`, `?patient=`) declares the
 * pharmacy block of `hms-frontend/lib/types.ts` (`Prescription`,
 * `PrescriptionLine`) mapped onto `prescriptions` + `prescription_lines`.
 * Deliberate divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the `prescriptionId` business id** (`RX/YY/MM/NNNN`, the
 *     §1.6 series), not the row UUID.
 *   - **A prescription line's `id` is the row UUID.** Unlike the parent, the
 *     `prescription_lines` table has no business-id column; the mock's
 *     `RX/16/05/0401-1` label has nothing to map from, so the row UUID is used
 *     — the same rule as `Bed.id` and the nursing rows.
 *   - Every optional (`?:`) contract field — `formulary`, `dose`, `note`,
 *     `allergyAlert`, `substitution`, `dispensedAt`, `cost`, `outstandingBill`
 *     — is omitted when absent, never sent as `null`.
 *
 * ## The `/drugs` surface
 *
 * §1.2's table gives `drugBatches` → `GET /drugs/batches` and nothing else
 * under `/drugs`; the `directory` module already owns that route. The task's
 * scope asks the pharmacy module to register the remaining `/drugs/*` read
 * surface, so this module adds `GET /drugs` — the **active drug catalogue**
 * (the formulary a prescription is written from). It has no counterpart in
 * `lib/types.ts` or `lib/mock-data.ts`, so its shape is grounded directly in
 * the `Drug` model's columns and the divergence is recorded in
 * `BUILD_STATUS.md`. There is no `?state=` on either path: the pharmacy page
 * filters its tabs client-side against the full list.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`, nothing else. `.strip()` keeps the
 * wire tolerant of unknown query parameters — a browser link or a future
 * frontend version may send a key this server does not know yet, and
 * rejecting the request for it would turn a harmless addition into an outage.
 */
export const prescriptionsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type PrescriptionsQuery = z.infer<typeof prescriptionsQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/**
 * The contract's `PrescriptionState` union, verbatim. Matches
 * `PRESCRIPTION_STATES` in `shared/status-registry.ts` exactly.
 */
export type PrescriptionStateWire =
  | "Open"
  | "Filled"
  | "Completed"
  | "Substituted"
  | "Cancelled";

/** The contract's `writtenVia` union, verbatim. Matches `PRESCRIPTION_WRITTEN_VIA`. */
export type PrescriptionWrittenViaWire =
  | "Encounter Chart/SOAP"
  | "Patient regimen tab"
  | "Pharmacy module";

/** The contract's `origin` union, verbatim. Matches `PRESCRIPTION_ORIGINS`. */
export type PrescriptionOriginWire = "Internal" | "External";

export interface PrescriptionLineWire {
  /** The row UUID — `prescription_lines` has no business id (see header). */
  id: string;
  /** WHO Essential Drug List generic, preloaded. */
  generic: string;
  brand: string;
  strength: string;
  /** e.g. `"8 hourly"`. */
  frequency: string;
  dose?: string;
  durationDays: number;
  refillable: boolean;
  note?: string;
}

/** The contract's inline substitution bundle — all four members required. */
export interface PrescriptionSubstitutionWire {
  from: string;
  to: string;
  reason: string;
  at: string;
}

export interface PrescriptionWire {
  /** The `RX/YY/MM/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  /** Mandatory (Pharmacy, p3). */
  businessUnit: string;
  /** Drug formulary — generics and brands covered by a health plan. */
  formulary?: string;
  writtenAt: string;
  writtenVia: PrescriptionWrittenViaWire;
  state: PrescriptionStateWire;
  lines: PrescriptionLineWire[];
  /** Internal by default, external when it came from another facility. */
  origin: PrescriptionOriginWire;
  /** Allergy alert surfaced when the drug was prescribed (Pharmacy, p7). */
  allergyAlert?: string;
  substitution?: PrescriptionSubstitutionWire;
  dispensedAt?: string;
  /** Costed automatically once filled. */
  cost?: number;
  outstandingBill?: number;
}

/**
 * The active drug catalogue (`GET /drugs`), grounded in the `Drug` model's
 * columns. No frontend type exists, so every field is a real column and
 * `unitPrice` is a `Decimal(18,2)` serialised as a display number. The
 * inactive rows are filtered out, so `active` is not on the wire.
 */
export interface DrugWire {
  /** The row UUID — `drugs` has no business-id column. */
  id: string;
  /** WHO Essential Drug List generic. */
  generic: string;
  brand: string;
  strength: string;
  form?: string;
  formulary?: string;
  unit: string;
  packSize: number;
  unitPrice: number;
  requiresColdChain: boolean;
  controlled: boolean;
}

export const prescriptionLineInputSchema = z.object({
  generic: z.string().trim().min(1).max(200),
  brand: z.string().trim().min(1).max(200).default("Generic"),
  strength: z.string().trim().min(1).default("500mg"),
  frequency: z.string().trim().min(1).default("TDS"),
  dose: z.string().trim().optional(),
  durationDays: z.coerce.number().int().min(1).default(5),
  refillable: z.boolean().default(false),
  note: z.string().trim().optional(),
});

export const createPrescriptionSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  businessUnit: z.string().trim().default("Main Pharmacy"),
  writtenVia: z.enum(["Encounter Chart/SOAP", "Patient regimen tab", "Pharmacy module"]).default("Patient regimen tab"),
  lines: z.array(prescriptionLineInputSchema).min(1),
  allergyAlert: z.string().trim().optional(),
});
export type CreatePrescriptionInput = z.infer<typeof createPrescriptionSchema>;

const stockReceiptRowSchema = z.object({
  drugId: z.uuid(),
  batchNo: z.string().trim().min(1).max(80),
  expiry: z.iso.date(),
  quantity: z.coerce.number().int().positive().max(1_000_000),
  unitPrice: z.coerce.number().min(0).max(1_000_000_000),
  supplier: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
}).strict();

/** A single receive or a CSV batch upload; each row creates a stock-ledger entry. */
export const receiveDrugStockSchema = z.object({
  rows: z.array(stockReceiptRowSchema).min(1).max(100),
}).strict().superRefine(({ rows }, ctx) => {
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const key = `${row.drugId}:${row.batchNo.toLocaleLowerCase()}`;
    if (seen.has(key)) {
      ctx.addIssue({
        code: "custom",
        message: "a drug and batch number may only appear once per upload",
        path: ["rows", index, "batchNo"],
      });
    }
    seen.add(key);
  });
});
export type ReceiveDrugStockInput = z.infer<typeof receiveDrugStockSchema>;

export interface PharmacyStockBatchWire {
  id: string;
  drugId: string;
  generic: string;
  brand: string;
  strength: string;
  unit: string;
  batchNo: string;
  expiry: string;
  stock: number;
  reserved: number;
  unitPrice: number;
  supplier: string | null;
  receivedAt: string;
}