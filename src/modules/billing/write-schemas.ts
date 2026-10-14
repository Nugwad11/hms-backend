import { z } from "zod";

import { BILLING_TABS } from "../../config/constants.js";
import { BILLING_PROFILES } from "../../shared/status-registry.js";

const optionalMoney = z.coerce.number().min(0).max(1_000_000_000_000).default(0);

export const chargeSchema = z
  .object({
    patientId: z.uuid(),
    feeItemId: z.uuid(),
    quantity: z.coerce.number().int().min(1).max(100_000).default(1),
    discount: optionalMoney,
    serviceCentre: z.string().trim().min(1).max(120),
    sourceType: z.string().trim().min(1).max(50),
    sourceId: z.uuid(),
    encounterId: z.uuid().optional(),
    admissionId: z.uuid().optional(),
    clinicId: z.uuid().optional(),
    tab: z.enum(BILLING_TABS).default("Unbilled"),
  })
  .strict();

export type ChargeInput = z.infer<typeof chargeSchema>;

export const createInvoiceSchema = z
  .object({
    lineIds: z.array(z.uuid()).min(1).max(500),
    billingProfile: z.enum(BILLING_PROFILES).default("Private"),
    discount: optionalMoney,
    vat: optionalMoney,
    insurerName: z.string().trim().min(1).max(160).optional(),
    policyNumber: z.string().trim().max(120).optional(),
    paCode: z.string().trim().max(80).optional(),
  })
  .strict();

export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;

export const createClaimSchema = z
  .object({
    invoiceId: z.uuid(),
    lineIds: z.array(z.uuid()).min(1).max(500).optional(),
    insurerName: z.string().trim().min(1).max(160),
    insurerCode: z.string().trim().max(40).optional(),
    policyNumber: z.string().trim().max(120).optional(),
    paCode: z.string().trim().max(80).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

export type CreateClaimInput = z.infer<typeof createClaimSchema>;

export const claimIdParam = z
  .object({
    id: z.union([z.uuid(), z.string().regex(/^CLM\/\d{2}\/\d{2}\/\d{4}$/)]),
  })
  .strict();
export const writeOffIdParam = z.object({ id: z.uuid() }).strict();

export const claimPaymentSchema = z
  .object({
    reference: z.string().trim().max(80).optional(),
  })
  .strict();

export const createWriteOffSchema = z
  .object({
    invoiceId: z.uuid(),
    amount: z.coerce.number().positive().max(1_000_000_000_000),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();

export type CreateWriteOffInput = z.infer<typeof createWriteOffSchema>;

export const rejectWriteOffSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
