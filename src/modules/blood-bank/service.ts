import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";

import { PERMISSIONS } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import { getContext, requireActor, runWithContext, type RequestContext } from "../../platform/db/request-context.js";
import { withTenantTransaction, type Tx } from "../../platform/db/transaction.js";
import { NotFoundError, ValidationError } from "../../platform/errors/index.js";
import type {
  BloodGroup,
  BloodComponent,
  BloodInventorySummaryWire,
  BloodUnitStatus,
  BloodUnitWire,
  CreateTransfusionRequestInput,
  CrossMatchInput,
  CrossMatchStatus,
  IssueTransfusionInput,
  ListBloodUnitsQuery,
  ListTransfusionRequestsQuery,
  RegisterBloodUnitInput,
  ScreeningStatus,
  TransfusionPriority,
  TransfusionRequestStatus,
  TransfusionRequestWire,
  UpdateBloodUnitInput,
} from "./schemas.js";

export interface BloodBankRequestContext {
  requestId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function withFacility<T>(fn: (tx: Tx, facilityId: string) => Promise<T>): Promise<T> {
  const ambient = getContext();
  const actor = requireActor();
  const facilityId = actor.facilityId;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? "n/a",
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    actor,
  };
  return runWithContext(scoped, () => withTenantTransaction((tx) => fn(tx, facilityId), { facilityId }));
}

function auditMeta(ctx: BloodBankRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null || ctx.ipAddress === undefined ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null || ctx.userAgent === undefined ? {} : { userAgent: ctx.userAgent }),
  };
}

export async function getInventory(query: ListBloodUnitsQuery): Promise<BloodInventorySummaryWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.LAB_READ);

    const where: Prisma.BloodUnitWhereInput = { facilityId };

    if (query.bloodGroup) where.bloodGroup = query.bloodGroup;
    if (query.component) where.component = query.component;
    if (query.status) where.status = query.status;

    if (query.search) {
      const q = query.search.trim();
      where.OR = [
        { bagId: { contains: q, mode: "insensitive" } },
        { storageLocation: { contains: q, mode: "insensitive" } },
        { donorCode: { contains: q, mode: "insensitive" } },
      ];
    }

    const rows = await tx.bloodUnit.findMany({
      where,
      orderBy: [{ expiryDate: "asc" }, { bagId: "asc" }],
      include: {
        reservedForPatient: {
          select: {
            id: true,
            emrId: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    // Compute stock by group across the facility
    const allFacilityUnits = await tx.bloodUnit.findMany({
      where: {
        facilityId,
        status: { in: ["available", "reserved"] },
      },
      select: {
        bloodGroup: true,
        status: true,
      },
    });

    const stockByGroup: Record<BloodGroup, number> = {
      "O+": 0,
      "O-": 0,
      "A+": 0,
      "A-": 0,
      "B+": 0,
      "B-": 0,
      "AB+": 0,
      "AB-": 0,
    };

    let totalAvailable = 0;
    let totalReserved = 0;

    for (const u of allFacilityUnits) {
      const bg = u.bloodGroup as BloodGroup;
      if (stockByGroup[bg] !== undefined) {
        stockByGroup[bg]++;
      }
      if (u.status === "available") totalAvailable++;
      if (u.status === "reserved") totalReserved++;
    }

    const units: BloodUnitWire[] = rows.map((r) => {
      const patientName = r.reservedForPatient
        ? `${r.reservedForPatient.firstName} ${r.reservedForPatient.lastName}`
        : null;

      return {
        id: r.id,
        bagId: r.bagId,
        bloodGroup: r.bloodGroup as BloodGroup,
        component: r.component as BloodComponent,
        volumeMl: r.volumeMl,
        collectionDate: r.collectionDate.toISOString().slice(0, 10),
        expiryDate: r.expiryDate.toISOString().slice(0, 10),
        storageLocation: r.storageLocation,
        screeningStatus: r.screeningStatus as ScreeningStatus,
        status: r.status as BloodUnitStatus,
        donorCode: r.donorCode,
        reservedForPatientId: r.reservedForPatientId,
        reservedForPatientName: patientName,
        reservedForPatientEmr: r.reservedForPatient?.emrId ?? null,
        transfusionRequestId: r.transfusionRequestId,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });

    return {
      units,
      stockByGroup,
      totalAvailable,
      totalReserved,
    };
  });
}

export async function registerUnit(input: RegisterBloodUnitInput, ctx: BloodBankRequestContext): Promise<BloodUnitWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.LAB_WRITE);

    const bagId = input.bagId?.trim() || `BLD-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const existing = await tx.bloodUnit.findUnique({
      where: {
        facilityId_bagId: {
          facilityId,
          bagId,
        },
      },
    });

    if (existing) {
      throw new ValidationError(`A blood unit with Bag ID "${bagId}" already exists.`);
    }

    const id = crypto.randomUUID();
    const collectionDate = input.collectionDate ? new Date(input.collectionDate) : new Date();
    const expiryDate = new Date(input.expiryDate);

    const unit = await tx.bloodUnit.create({
      data: {
        id,
        facilityId,
        bagId,
        bloodGroup: input.bloodGroup,
        component: input.component,
        volumeMl: input.volumeMl ?? 450,
        collectionDate,
        expiryDate,
        storageLocation: input.storageLocation,
        screeningStatus: input.screeningStatus ?? "Cleared",
        status: "available",
        donorCode: input.donorCode ?? null,
      },
    });

    await writeAudit(
      tx,
      {
        action: "blood_bank.unit_registered",
        entityType: "blood_unit",
        entityId: id,
        after: {
          bagId: unit.bagId,
          bloodGroup: unit.bloodGroup,
          component: unit.component,
          expiryDate: input.expiryDate,
        },
      },
      auditMeta(ctx),
    );

    return {
      id: unit.id,
      bagId: unit.bagId,
      bloodGroup: unit.bloodGroup as BloodGroup,
      component: unit.component as BloodComponent,
      volumeMl: unit.volumeMl,
      collectionDate: unit.collectionDate.toISOString().slice(0, 10),
      expiryDate: unit.expiryDate.toISOString().slice(0, 10),
      storageLocation: unit.storageLocation,
      screeningStatus: unit.screeningStatus as ScreeningStatus,
      status: unit.status as BloodUnitStatus,
      donorCode: unit.donorCode,
      createdAt: unit.createdAt.toISOString(),
      updatedAt: unit.updatedAt.toISOString(),
    };
  });
}

export async function updateUnit(id: string, input: UpdateBloodUnitInput, ctx: BloodBankRequestContext): Promise<BloodUnitWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.LAB_WRITE);

    const existing = await tx.bloodUnit.findFirst({
      where: { id, facilityId },
      include: {
        reservedForPatient: true,
      },
    });

    if (!existing) {
      throw new NotFoundError("Blood unit not found");
    }

    const data: Prisma.BloodUnitUpdateInput = {};
    if (input.status !== undefined) data.status = input.status;
    if (input.screeningStatus !== undefined) data.screeningStatus = input.screeningStatus;
    if (input.storageLocation !== undefined) data.storageLocation = input.storageLocation;
    if (input.reservedForPatientId !== undefined) {
      data.reservedForPatient = input.reservedForPatientId
        ? { connect: { id: input.reservedForPatientId } }
        : { disconnect: true };
    }
    if (input.transfusionRequestId !== undefined) {
      data.transfusionRequest = input.transfusionRequestId
        ? { connect: { id: input.transfusionRequestId } }
        : { disconnect: true };
    }

    const updated = await tx.bloodUnit.update({
      where: { id },
      data,
      include: {
        reservedForPatient: {
          select: {
            id: true,
            emrId: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    await writeAudit(
      tx,
      {
        action: "blood_bank.unit_updated",
        entityType: "blood_unit",
        entityId: id,
        before: { status: existing.status, screeningStatus: existing.screeningStatus },
        after: { status: updated.status, screeningStatus: updated.screeningStatus },
      },
      auditMeta(ctx),
    );

    const patientName = updated.reservedForPatient
      ? `${updated.reservedForPatient.firstName} ${updated.reservedForPatient.lastName}`
      : null;

    return {
      id: updated.id,
      bagId: updated.bagId,
      bloodGroup: updated.bloodGroup as BloodGroup,
      component: updated.component as BloodComponent,
      volumeMl: updated.volumeMl,
      collectionDate: updated.collectionDate.toISOString().slice(0, 10),
      expiryDate: updated.expiryDate.toISOString().slice(0, 10),
      storageLocation: updated.storageLocation,
      screeningStatus: updated.screeningStatus as ScreeningStatus,
      status: updated.status as BloodUnitStatus,
      donorCode: updated.donorCode,
      reservedForPatientId: updated.reservedForPatientId,
      reservedForPatientName: patientName,
      reservedForPatientEmr: updated.reservedForPatient?.emrId ?? null,
      transfusionRequestId: updated.transfusionRequestId,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

export async function listRequests(query: ListTransfusionRequestsQuery): Promise<TransfusionRequestWire[]> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.LAB_READ);

    const where: Prisma.TransfusionRequestWhereInput = { facilityId };

    if (query.patientId) where.patientId = query.patientId;
    if (query.encounterId) where.encounterId = query.encounterId;
    if (query.admissionId) where.admissionId = query.admissionId;
    if (query.procedureRequestId) where.procedureRequestId = query.procedureRequestId;
    if (query.status) where.status = query.status;
    if (query.crossMatchStatus) where.crossMatchStatus = query.crossMatchStatus;
    if (query.priority) where.priority = query.priority;

    const rows = await tx.transfusionRequest.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      include: {
        patient: {
          select: {
            id: true,
            emrId: true,
            firstName: true,
            lastName: true,
          },
        },
        requestingDoctor: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            title: true,
          },
        },
        department: {
          select: {
            id: true,
            name: true,
          },
        },
        units: {
          select: {
            id: true,
          },
        },
      },
    });

    return rows.map((r) => {
      const patientName = `${r.patient.firstName} ${r.patient.lastName}`;
      const requestingDoctorName = r.requestingDoctor
        ? r.requestingDoctor.title
          ? `${r.requestingDoctor.title} ${r.requestingDoctor.firstName} ${r.requestingDoctor.lastName}`
          : `${r.requestingDoctor.firstName} ${r.requestingDoctor.lastName}`
        : null;

      return {
        id: r.id,
        patientId: r.patientId,
        patientName,
        emrId: r.patient.emrId,
        encounterId: r.encounterId,
        admissionId: r.admissionId,
        procedureRequestId: r.procedureRequestId,
        bloodGroup: r.bloodGroup as BloodGroup,
        component: r.component as BloodComponent,
        unitsRequested: r.unitsRequested,
        unitsIssued: r.unitsIssued,
        priority: r.priority as TransfusionPriority,
        reason: r.reason,
        requestingDoctorId: r.requestingDoctorId,
        requestingDoctorName,
        departmentId: r.departmentId,
        departmentName: r.department?.name ?? null,
        crossMatchStatus: r.crossMatchStatus as CrossMatchStatus,
        status: r.status as TransfusionRequestStatus,
        allocatedUnitIds: r.units.map((u) => u.id),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  });
}

export async function createRequest(
  input: CreateTransfusionRequestInput,
  ctx: BloodBankRequestContext,
): Promise<TransfusionRequestWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    const hasPerm =
      actor.permissions.has(PERMISSIONS.LAB_WRITE) ||
      actor.permissions.has(PERMISSIONS.PROCEDURES_WRITE) ||
      actor.permissions.has(PERMISSIONS.INPATIENT_WRITE) ||
      actor.permissions.has(PERMISSIONS.ENCOUNTERS_WRITE);

    if (!hasPerm) {
      assertPermission(actor.permissions, PERMISSIONS.LAB_WRITE);
    }

    const patient = await tx.patient.findFirst({
      where: { id: input.patientId, facilityId },
      select: { id: true, emrId: true, firstName: true, lastName: true },
    });

    if (!patient) {
      throw new NotFoundError("Patient not found in this facility");
    }

    const id = crypto.randomUUID();
    const requestingDoctorId = input.requestingDoctorId ?? actor.userId;

    const req = await tx.transfusionRequest.create({
      data: {
        id,
        facilityId,
        patientId: input.patientId,
        encounterId: input.encounterId ?? null,
        admissionId: input.admissionId ?? null,
        procedureRequestId: input.procedureRequestId ?? null,
        bloodGroup: input.bloodGroup,
        component: input.component,
        unitsRequested: input.unitsRequested ?? 1,
        unitsIssued: 0,
        priority: input.priority ?? "Routine",
        reason: input.reason ?? null,
        requestingDoctorId,
        departmentId: input.departmentId ?? null,
        crossMatchStatus: "Cross-Matching",
        status: "pending",
      },
      include: {
        department: true,
        requestingDoctor: true,
      },
    });

    await writeAudit(
      tx,
      {
        action: "blood_bank.request_created",
        entityType: "transfusion_request",
        entityId: id,
        after: {
          patientId: input.patientId,
          bloodGroup: input.bloodGroup,
          component: input.component,
          unitsRequested: input.unitsRequested,
          priority: input.priority,
        },
      },
      auditMeta(ctx),
    );

    const patientName = `${patient.firstName} ${patient.lastName}`;
    const requestingDoctorName = req.requestingDoctor
      ? req.requestingDoctor.title
        ? `${req.requestingDoctor.title} ${req.requestingDoctor.firstName} ${req.requestingDoctor.lastName}`
        : `${req.requestingDoctor.firstName} ${req.requestingDoctor.lastName}`
      : null;

    return {
      id: req.id,
      patientId: req.patientId,
      patientName,
      emrId: patient.emrId,
      encounterId: req.encounterId,
      admissionId: req.admissionId,
      procedureRequestId: req.procedureRequestId,
      bloodGroup: req.bloodGroup as BloodGroup,
      component: req.component as BloodComponent,
      unitsRequested: req.unitsRequested,
      unitsIssued: 0,
      priority: req.priority as TransfusionPriority,
      reason: req.reason,
      requestingDoctorId: req.requestingDoctorId,
      requestingDoctorName,
      departmentId: req.departmentId,
      departmentName: req.department?.name ?? null,
      crossMatchStatus: req.crossMatchStatus as CrossMatchStatus,
      status: req.status as TransfusionRequestStatus,
      allocatedUnitIds: [],
      createdAt: req.createdAt.toISOString(),
      updatedAt: req.updatedAt.toISOString(),
    };
  });
}

export async function crossMatch(
  id: string,
  input: CrossMatchInput,
  ctx: BloodBankRequestContext,
): Promise<TransfusionRequestWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.LAB_WRITE);

    const req = await tx.transfusionRequest.findFirst({
      where: { id, facilityId },
      include: {
        patient: true,
        department: true,
        requestingDoctor: true,
        units: true,
      },
    });

    if (!req) {
      throw new NotFoundError("Transfusion request not found");
    }

    const crossMatchStatus = input.crossMatchStatus;
    const isCompatible = crossMatchStatus === "Compatible (Ready)";
    const nextStatus = isCompatible ? "ready" : "cross_matching";

    // If unitIds are passed, reserve them for the patient
    if (input.unitIds && input.unitIds.length > 0 && isCompatible) {
      await tx.bloodUnit.updateMany({
        where: {
          id: { in: input.unitIds },
          facilityId,
        },
        data: {
          status: "reserved",
          reservedForPatientId: req.patientId,
          transfusionRequestId: id,
        },
      });
    }

    const updated = await tx.transfusionRequest.update({
      where: { id },
      data: {
        crossMatchStatus,
        status: nextStatus,
      },
      include: {
        patient: true,
        department: true,
        requestingDoctor: true,
        units: true,
      },
    });

    await writeAudit(
      tx,
      {
        action: "blood_bank.request_updated",
        entityType: "transfusion_request",
        entityId: id,
        before: { crossMatchStatus: req.crossMatchStatus, status: req.status },
        after: { crossMatchStatus, status: nextStatus },
      },
      auditMeta(ctx),
    );

    const patientName = `${updated.patient.firstName} ${updated.patient.lastName}`;
    const requestingDoctorName = updated.requestingDoctor
      ? updated.requestingDoctor.title
        ? `${updated.requestingDoctor.title} ${updated.requestingDoctor.firstName} ${updated.requestingDoctor.lastName}`
        : `${updated.requestingDoctor.firstName} ${updated.requestingDoctor.lastName}`
      : null;

    return {
      id: updated.id,
      patientId: updated.patientId,
      patientName,
      emrId: updated.patient.emrId,
      encounterId: updated.encounterId,
      admissionId: updated.admissionId,
      procedureRequestId: updated.procedureRequestId,
      bloodGroup: updated.bloodGroup as BloodGroup,
      component: updated.component as BloodComponent,
      unitsRequested: updated.unitsRequested,
      unitsIssued: updated.unitsIssued,
      priority: updated.priority as TransfusionPriority,
      reason: updated.reason,
      requestingDoctorId: updated.requestingDoctorId,
      requestingDoctorName,
      departmentId: updated.departmentId,
      departmentName: updated.department?.name ?? null,
      crossMatchStatus: updated.crossMatchStatus as CrossMatchStatus,
      status: updated.status as TransfusionRequestStatus,
      allocatedUnitIds: updated.units.map((u) => u.id),
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

/**
 * Issuing units for transfusion:
 * - Marks blood units as transfused
 * - Updates transfusion request status to "issued"
 * - INTERACTION: Creates bill lines on the patient's folio/bill for each issued unit!
 */
export async function issueUnits(
  id: string,
  input: IssueTransfusionInput,
  ctx: BloodBankRequestContext,
): Promise<TransfusionRequestWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.LAB_WRITE);

    const req = await tx.transfusionRequest.findFirst({
      where: { id, facilityId },
      include: {
        patient: true,
        department: true,
        requestingDoctor: true,
      },
    });

    if (!req) {
      throw new NotFoundError("Transfusion request not found");
    }

    const unitCount = input.unitIds.length;

    // Update selected blood units to 'transfused'
    await tx.bloodUnit.updateMany({
      where: {
        id: { in: input.unitIds },
        facilityId,
      },
      data: {
        status: "transfused",
        reservedForPatientId: req.patientId,
        transfusionRequestId: id,
      },
    });

    const newUnitsIssued = req.unitsIssued + unitCount;
    const newStatus = newUnitsIssued >= req.unitsRequested ? "issued" : "partially_issued";

    const updated = await tx.transfusionRequest.update({
      where: { id },
      data: {
        status: newStatus,
        crossMatchStatus: "Issued",
        unitsIssued: newUnitsIssued,
      },
      include: {
        patient: true,
        department: true,
        requestingDoctor: true,
        units: true,
      },
    });

    // ─── Automated Cross-Module Billing Interaction ──────────────────────────
    if (input.chargeFee !== false) {
      const unitPrice = input.unitPrice ?? 15000; // standard ₦15,000 per screened PRBC unit
      const totalAmount = unitPrice * unitCount;

      await tx.billLine.create({
        data: {
          id: crypto.randomUUID(),
          facilityId,
          patientId: req.patientId,
          encounterId: req.encounterId ?? null,
          admissionId: req.admissionId ?? null,
          category: "Lab",
          serviceCentre: "Blood Bank & Transfusion",
          description: `Blood Transfusion Service: ${unitCount} unit(s) ${req.component} [${req.bloodGroup}]`,
          quantity: unitCount,
          unitPrice,
          discount: 0,
          amount: totalAmount,
          orderedAt: new Date(),
          billed: false,
          sourceType: "TransfusionRequest",
          sourceId: id,
          tab: "Unbilled",
        },
      });
    }

    await writeAudit(
      tx,
      {
        action: "blood_bank.unit_issued",
        entityType: "transfusion_request",
        entityId: id,
        after: {
          unitsIssued: newUnitsIssued,
          unitIds: input.unitIds,
          chargeCreated: input.chargeFee !== false,
        },
      },
      auditMeta(ctx),
    );

    const patientName = `${updated.patient.firstName} ${updated.patient.lastName}`;
    const requestingDoctorName = updated.requestingDoctor
      ? updated.requestingDoctor.title
        ? `${updated.requestingDoctor.title} ${updated.requestingDoctor.firstName} ${updated.requestingDoctor.lastName}`
        : `${updated.requestingDoctor.firstName} ${updated.requestingDoctor.lastName}`
      : null;

    return {
      id: updated.id,
      patientId: updated.patientId,
      patientName,
      emrId: updated.patient.emrId,
      encounterId: updated.encounterId,
      admissionId: updated.admissionId,
      procedureRequestId: updated.procedureRequestId,
      bloodGroup: updated.bloodGroup as BloodGroup,
      component: updated.component as BloodComponent,
      unitsRequested: updated.unitsRequested,
      unitsIssued: updated.unitsIssued,
      priority: updated.priority as TransfusionPriority,
      reason: updated.reason,
      requestingDoctorId: updated.requestingDoctorId,
      requestingDoctorName,
      departmentId: updated.departmentId,
      departmentName: updated.department?.name ?? null,
      crossMatchStatus: updated.crossMatchStatus as CrossMatchStatus,
      status: updated.status as TransfusionRequestStatus,
      allocatedUnitIds: updated.units.map((u) => u.id),
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

/**
 * Cross-module patient profile integration:
 * Fetch blood group, active transfusion requests, and transfused history for a patient.
 */
export async function getPatientTransfusionSummary(patientId: string) {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.PATIENTS_READ);

    const patient = await tx.patient.findFirst({
      where: { id: patientId, facilityId },
      select: {
        id: true,
        emrId: true,
        firstName: true,
        lastName: true,
        bloodGroup: true,
      },
    });

    if (!patient) {
      throw new NotFoundError("Patient not found");
    }

    const requests = await listRequests({ patientId });
    const transfusedUnits = await tx.bloodUnit.findMany({
      where: {
        facilityId,
        reservedForPatientId: patientId,
        status: "transfused",
      },
      select: {
        id: true,
        bagId: true,
        bloodGroup: true,
        component: true,
        volumeMl: true,
        updatedAt: true,
      },
    });

    return {
      patient,
      requests,
      transfusedUnits,
    };
  });
}
