import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { newId } from "../../shared/ids.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { currentContext } from "../../http/middleware/request-context.js";
import type { AttachmentWire, AttachmentsQuery, CreateAttachmentInput } from "./schemas.js";

const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

export function listAttachments(query: AttachmentsQuery): Promise<AttachmentWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const where: any = { facilityId, deletedAt: null };
      if (query.patient) {
        if (PATIENT_EMR_ID.test(query.patient)) {
          where.patient = { emrId: query.patient, deletedAt: null };
        } else {
          where.patientId = query.patient;
        }
      }

      const rows = await tx.attachment.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: {
          patient: { select: { emrId: true, firstName: true, lastName: true } },
          uploadedBy: { select: { firstName: true, lastName: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        patientEmrId: row.patient?.emrId ?? "",
        title: row.title,
        category: row.category,
        fileName: row.fileName,
        sizeKb: Math.max(1, Math.round(row.sizeBytes / 1024)),
        uploadedAt: row.createdAt.toISOString(),
        uploadedBy: row.uploadedBy
          ? `${row.uploadedBy.firstName} ${row.uploadedBy.lastName}`
          : "Staff",
      }));
    },
    { facilityId },
  );
}

export function createAttachment(input: CreateAttachmentInput): Promise<AttachmentWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const isEmr = PATIENT_EMR_ID.test(input.patient);
      const patient = await tx.patient.findFirst({
        where: isEmr
          ? { facilityId, emrId: input.patient, deletedAt: null }
          : { facilityId, id: input.patient, deletedAt: null },
        select: { id: true, emrId: true, firstName: true, lastName: true },
      });
      if (!patient) throw new NotFoundError("Patient", input.patient);

      const ctx = currentContext();
      const now = new Date();
      const row = await tx.attachment.create({
        data: {
          id: newId(),
          facilityId,
          patientId: patient.id,
          ownerType: "patient",
          ownerId: patient.id,
          title: input.title,
          category: input.category,
          fileName: input.fileName,
          mimeType: "application/pdf",
          sizeBytes: input.sizeKb * 1024,
          driver: "local",
          key: `patients/${patient.emrId}/${input.fileName}`,
          checksum: `chk-${Date.now()}`,
          uploadedById: ctx?.actor?.userId ?? null,
          createdAt: now,
          updatedAt: now,
        },
        include: {
          patient: { select: { emrId: true, firstName: true, lastName: true } },
          uploadedBy: { select: { firstName: true, lastName: true } },
        },
      });

      await writeAudit(tx, {
        action: "files.uploaded",
        entityType: "attachment",
        entityId: row.id,
        businessId: patient.emrId,
        after: { ...input },
      });

      return {
        id: row.id,
        patientEmrId: patient.emrId,
        title: row.title,
        category: row.category,
        fileName: row.fileName,
        sizeKb: Math.max(1, Math.round(row.sizeBytes / 1024)),
        uploadedAt: row.createdAt.toISOString(),
        uploadedBy: row.uploadedBy
          ? `${row.uploadedBy.firstName} ${row.uploadedBy.lastName}`
          : "Staff",
      };
    },
    { facilityId },
  );
}
