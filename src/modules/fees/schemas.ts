/**
 * Fees — wire schemas.
 *
 * A facility's billable price list (A 1.2's fees surface). The catalogue is a
 * single model, `FeeItem`, so this module is a plain CRUD resource and the shapes
 * here are the whole contract:
 *
 *   GET    /api/v1/fees             — the price list, `?category=`, `?active=`, `?search=`
 *   GET    /api/v1/fees/assignments — core system fee mappings (registration fee, consultation, etc.)
 *   PUT    /api/v1/fees/assignments — update core system fee mappings
 *   POST   /api/v1/fees             — add an item
 *   PATCH  /api/v1/fees/:id         — edit one
 *   DELETE /api/v1/fees/:id         — remove one
 */
import { z } from "zod";

import { BILLING_CATEGORIES, type BillingCategory } from "../../config/constants.js";

/** The charge category a fee item belongs to — the seven `BILLING_CATEGORIES`. */
export const feeCategorySchema = z.enum(BILLING_CATEGORIES);

export type FeeCategory = BillingCategory;

/* ---------------------------------------------------- core fee assignments */

export const CORE_SYSTEM_FEE_KEYS = [
  "registrationFee",
  "consultationGopdFee",
  "consultationSpecialistFee",
  "emergencyTriageFee",
  "inpatientAdmissionFee",
  "dailyBedChargeFee",
  "cardRenewalFee",
] as const;

export type CoreSystemFeeKey = (typeof CORE_SYSTEM_FEE_KEYS)[number];

export const CORE_SYSTEM_FEE_METADATA: Record<
  CoreSystemFeeKey,
  { label: string; description: string; defaultCategory: FeeCategory; defaultGroup: string }
> = {
  registrationFee: {
    label: "Patient Registration Fee",
    description: "Automatically billed upon registering a new hospital patient and opening a medical record.",
    defaultCategory: "Misc",
    defaultGroup: "Records & HIM",
  },
  consultationGopdFee: {
    label: "General Consultation (GOPD)",
    description: "Standard clinic consultation fee for general outpatient and primary care doctor encounters.",
    defaultCategory: "Misc",
    defaultGroup: "General Outpatient (GOPD)",
  },
  consultationSpecialistFee: {
    label: "Specialist Consultation Fee",
    description: "Tariff for senior consultant and specialist clinical reviews (e.g., Surgery, Pediatrics, O&G).",
    defaultCategory: "Misc",
    defaultGroup: "Specialist Clinics",
  },
  emergencyTriageFee: {
    label: "Emergency & Triage Fee",
    description: "Applied on arrival at Emergency / Accident & Emergency for acute triage and stabilization.",
    defaultCategory: "Misc",
    defaultGroup: "Emergency (A&E)",
  },
  inpatientAdmissionFee: {
    label: "Inpatient Admission Processing Fee",
    description: "Administrative and baseline clinical fee charged when formalizing a patient ward admission.",
    defaultCategory: "Misc",
    defaultGroup: "Inpatient Care",
  },
  dailyBedChargeFee: {
    label: "Daily Bed & Accommodation Fee",
    description: "Base daily ward bed accommodation charge per day spent in general ward.",
    defaultCategory: "Misc",
    defaultGroup: "Wards & Nursing",
  },
  cardRenewalFee: {
    label: "Hospital Card / File Renewal",
    description: "Periodic or annual hospital card validation and archive file retrieval fee.",
    defaultCategory: "Misc",
    defaultGroup: "Records & HIM",
  },
};

export const updateFeeAssignmentsSchema = z
  .object({
    registrationFeeId: z.string().uuid().nullable().optional(),
    consultationGopdFeeId: z.string().uuid().nullable().optional(),
    consultationSpecialistFeeId: z.string().uuid().nullable().optional(),
    emergencyTriageFeeId: z.string().uuid().nullable().optional(),
    inpatientAdmissionFeeId: z.string().uuid().nullable().optional(),
    dailyBedChargeFeeId: z.string().uuid().nullable().optional(),
    cardRenewalFeeId: z.string().uuid().nullable().optional(),
  })
  .strict();

export type UpdateFeeAssignmentsInput = z.infer<typeof updateFeeAssignmentsSchema>;

/* --------------------------------------------------------------- bodies */

const codeField = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be letters, digits, hyphen or underscore");

const feeItemFields = {
  code: codeField,
  name: z.string().trim().min(1).max(160),
  category: feeCategorySchema,
  groupName: z.string().trim().max(80).nullable().optional(),
  /** `Decimal(18,2)`, but a price of a billion is already a data-entry mistake. */
  unitPrice: z.coerce.number().min(0).max(1_000_000_000),
  active: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  assignedCoreKey: z.enum(CORE_SYSTEM_FEE_KEYS).nullable().optional(),
};

/** `POST /fees` — every field but the optional ones is required. */
export const createFeeItemSchema = z.object(feeItemFields).strict();

export type CreateFeeItemInput = z.infer<typeof createFeeItemSchema>;

/** `PATCH /fees/:id` — at least one field, each optional. */
export const updateFeeItemSchema = z
  .object(feeItemFields)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateFeeItemInput = z.infer<typeof updateFeeItemSchema>;

/* --------------------------------------------------------------- queries */

export const listFeeItemsQuerySchema = z
  .object({
    category: feeCategorySchema.optional(),
    active: z
      .preprocess(
        (value) => (value === "true" ? true : value === "false" ? false : value),
        z.boolean(),
      )
      .optional(),
    search: z.string().trim().min(1).max(120).optional(),
  })
  .strip();

export type ListFeeItemsQuery = z.infer<typeof listFeeItemsQuerySchema>;

/* ------------------------------------------------------------- path params */

export const feeItemIdParam = z.object({ id: z.uuid() }).strict();

/* --------------------------------------------------------- response shape */

/** A fee item on the wire. `unitPrice` is a display number. */
export interface FeeItemWire {
  id: string;
  code: string;
  name: string;
  category: FeeCategory;
  groupName: string | null;
  unitPrice: number;
  active: boolean;
  sortOrder: number;
  assignedTo?: CoreSystemFeeKey[];
  createdAt: string;
  updatedAt: string;
}

export interface FeeAssignmentsWire {
  assignments: Record<CoreSystemFeeKey, string | null>;
  resolvedFees: Record<CoreSystemFeeKey, FeeItemWire | null>;
}
