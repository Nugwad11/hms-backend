import { z } from "zod";
import { patientEmrIdSchema } from "../patients/schemas.js";

export const attachmentsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type AttachmentsQuery = z.infer<typeof attachmentsQuerySchema>;

export const createAttachmentSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  title: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  fileName: z.string().trim().min(1).max(255),
  sizeKb: z.coerce.number().int().min(1).default(120),
  notes: z.string().trim().optional(),
});

export type CreateAttachmentInput = z.infer<typeof createAttachmentSchema>;

export interface AttachmentWire {
  id: string;
  patientEmrId: string;
  title: string;
  category: string;
  fileName: string;
  sizeKb: number;
  uploadedAt: string;
  uploadedBy: string;
}
