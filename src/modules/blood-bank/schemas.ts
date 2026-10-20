import { z } from "zod";

export const bloodGroupEnum = z.enum(["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"]);
export type BloodGroup = z.infer<typeof bloodGroupEnum>;

export const bloodComponentEnum = z.enum([
  "Whole Blood",
  "Packed Red Blood Cells (PRBC)",
  "Fresh Frozen Plasma (FFP)",
  "Platelets",
  "Cryoprecipitate",
]);
export type BloodComponent = z.infer<typeof bloodComponentEnum>;

export const screeningStatusEnum = z.enum([
  "Cleared",
  "Pending",
  "Reactive (Quarantined)",
]);
export type ScreeningStatus = z.infer<typeof screeningStatusEnum>;

export const bloodUnitStatusEnum = z.enum([
  "available",
  "reserved",
  "transfused",
  "discarded",
]);
export type BloodUnitStatus = z.infer<typeof bloodUnitStatusEnum>;

export const transfusionPriorityEnum = z.enum([
  "STAT Emergency",
  "Urgent",
  "Routine",
]);
export type TransfusionPriority = z.infer<typeof transfusionPriorityEnum>;

export const crossMatchStatusEnum = z.enum([
  "Compatible (Ready)",
  "Cross-Matching",
  "Incompatible",
  "Issued",
  "Not Required",
]);
export type CrossMatchStatus = z.infer<typeof crossMatchStatusEnum>;

export const transfusionRequestStatusEnum = z.enum([
  "pending",
  "cross_matching",
  "ready",
  "partially_issued",
  "issued",
  "completed",
  "cancelled",
]);
export type TransfusionRequestStatus = z.infer<typeof transfusionRequestStatusEnum>;

export const registerBloodUnitSchema = z.object({
  bagId: z.string().min(1).max(64).optional(),
  bloodGroup: bloodGroupEnum,
  component: bloodComponentEnum,
  volumeMl: z.number().int().positive().default(450),
  collectionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  storageLocation: z.string().min(1).max(128),
  screeningStatus: screeningStatusEnum.default("Cleared"),
  donorCode: z.string().max(64).optional(),
});
export type RegisterBloodUnitInput = z.infer<typeof registerBloodUnitSchema>;

export const updateBloodUnitSchema = z.object({
  status: bloodUnitStatusEnum.optional(),
  screeningStatus: screeningStatusEnum.optional(),
  storageLocation: z.string().min(1).max(128).optional(),
  reservedForPatientId: z.string().uuid().nullable().optional(),
  transfusionRequestId: z.string().uuid().nullable().optional(),
});
export type UpdateBloodUnitInput = z.infer<typeof updateBloodUnitSchema>;

export const listBloodUnitsQuerySchema = z.object({
  bloodGroup: bloodGroupEnum.optional(),
  component: bloodComponentEnum.optional(),
  status: bloodUnitStatusEnum.optional(),
  search: z.string().optional(),
});
export type ListBloodUnitsQuery = z.infer<typeof listBloodUnitsQuerySchema>;

export const bloodUnitIdParam = z.object({
  id: z.string().uuid(),
});

export const createTransfusionRequestSchema = z.object({
  patientId: z.string().uuid(),
  encounterId: z.string().uuid().optional(),
  admissionId: z.string().uuid().optional(),
  procedureRequestId: z.string().uuid().optional(),
  bloodGroup: bloodGroupEnum,
  component: bloodComponentEnum,
  unitsRequested: z.number().int().min(1).max(20).default(1),
  priority: transfusionPriorityEnum.default("Routine"),
  reason: z.string().max(1000).optional(),
  departmentId: z.string().uuid().optional(),
  requestingDoctorId: z.string().uuid().optional(),
});
export type CreateTransfusionRequestInput = z.infer<typeof createTransfusionRequestSchema>;

export const listTransfusionRequestsQuerySchema = z.object({
  patientId: z.string().uuid().optional(),
  encounterId: z.string().uuid().optional(),
  admissionId: z.string().uuid().optional(),
  procedureRequestId: z.string().uuid().optional(),
  status: transfusionRequestStatusEnum.optional(),
  crossMatchStatus: crossMatchStatusEnum.optional(),
  priority: transfusionPriorityEnum.optional(),
});
export type ListTransfusionRequestsQuery = z.infer<typeof listTransfusionRequestsQuerySchema>;

export const transfusionRequestIdParam = z.object({
  id: z.string().uuid(),
});

export const crossMatchSchema = z.object({
  crossMatchStatus: z.enum(["Compatible (Ready)", "Incompatible"]),
  unitIds: z.array(z.string().uuid()).optional(),
  notes: z.string().optional(),
});
export type CrossMatchInput = z.infer<typeof crossMatchSchema>;

export const issueTransfusionSchema = z.object({
  unitIds: z.array(z.string().uuid()).min(1),
  chargeFee: z.boolean().default(true),
  unitPrice: z.number().positive().optional(),
});
export type IssueTransfusionInput = z.infer<typeof issueTransfusionSchema>;

export interface BloodUnitWire {
  id: string;
  bagId: string;
  bloodGroup: BloodGroup;
  component: BloodComponent;
  volumeMl: number;
  collectionDate: string;
  expiryDate: string;
  storageLocation: string;
  screeningStatus: ScreeningStatus;
  status: BloodUnitStatus;
  donorCode?: string | null;
  reservedForPatientId?: string | null;
  reservedForPatientName?: string | null;
  reservedForPatientEmr?: string | null;
  transfusionRequestId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransfusionRequestWire {
  id: string;
  patientId: string;
  patientName: string;
  emrId: string;
  encounterId?: string | null;
  admissionId?: string | null;
  procedureRequestId?: string | null;
  bloodGroup: BloodGroup;
  component: BloodComponent;
  unitsRequested: number;
  unitsIssued: number;
  priority: TransfusionPriority;
  reason?: string | null;
  requestingDoctorId?: string | null;
  requestingDoctorName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  crossMatchStatus: CrossMatchStatus;
  status: TransfusionRequestStatus;
  allocatedUnitIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface BloodInventorySummaryWire {
  units: BloodUnitWire[];
  stockByGroup: Record<BloodGroup, number>;
  totalAvailable: number;
  totalReserved: number;
}
