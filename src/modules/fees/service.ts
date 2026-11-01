/**
 * Fees — service. Every rule about *who may do what* and *when*.
 *
 * A 4.2: the repository holds queries, this holds decisions. Three rules shape it:
 *
 *   1. **Permission and tenant are asserted here, not only at the router.** A job
 *      or a script must get the same answer. `requireActor()` supplies the actor
 *      from the request context, so the guard cannot be passed a different actor
 *      than the one the rest of the request uses.
 *   2. **Every write is one transaction, and its audit row is inside it.** A price
 *      change and its audit entry cannot disagree about whether it happened.
 *   3. **`code` is unique within the facility.** A clash is a 409 naming the
 *      code, not a raw constraint error.
 */
import type { Prisma } from "@prisma/client";

import { PERMISSIONS } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import {
  getContext,
  requireActor,
  runWithContext,
  type RequestContext,
} from "../../platform/db/request-context.js";
import { withReadTransaction, withTenantTransaction, type Tx } from "../../platform/db/transaction.js";
import { ConflictError, NotFoundError } from "../../platform/errors/index.js";
import { newId } from "../../shared/ids.js";
import * as repo from "./repository.js";
import {
  CORE_SYSTEM_FEE_KEYS,
  type CoreSystemFeeKey,
  type CreateFeeItemInput,
  type FeeAssignmentsWire,
  type FeeCategory,
  type FeeItemWire,
  type ListFeeItemsQuery,
  type UpdateFeeAssignmentsInput,
  type UpdateFeeItemInput,
} from "./schemas.js";

const P = PERMISSIONS;

/* ----------------------------------------------------------------- context */

/** The request facts the service records on the audit row. */
export interface FeesRequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export function contextFromRequest(input: {
  requestId: string;
  ip?: string | undefined;
  userAgent?: string | undefined;
}): FeesRequestContext {
  return {
    requestId: input.requestId,
    ipAddress: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
}

/**
 * Runs `fn` in a transaction whose tenant is `facilityId`, inside a request
 * context.
 */
function withFacility<T>(facilityId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const ambient = getContext();
  const actor =
    ambient?.actor !== undefined && ambient.actor.facilityId === facilityId ? ambient.actor : undefined;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? "n/a",
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    ...(actor === undefined ? {} : { actor }),
  };
  return runWithContext(scoped, () => withTenantTransaction(fn, { facilityId }));
}

function auditMeta(ctx: FeesRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null ? {} : { userAgent: ctx.userAgent }),
  };
}

/* ---------------------------------------------------------------- mapping */

/** A `Decimal(18,2)` arrives as a `Prisma.Decimal`; the fake stores a number. */
function toMoney(value: Prisma.Decimal | number): number {
  return typeof value === "number" ? value : value.toNumber();
}

export function toWire(row: repo.FeeItemRow, assignedKeys?: CoreSystemFeeKey[]): FeeItemWire {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category as FeeCategory,
    groupName: row.groupName,
    unitPrice: toMoney(row.unitPrice),
    active: row.active,
    sortOrder: row.sortOrder,
    ...(assignedKeys && assignedKeys.length > 0 ? { assignedTo: assignedKeys } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Builds the Prisma list predicate from the query, scoped to the tenant. */
function listWhere(facilityId: string, query: ListFeeItemsQuery): Prisma.FeeItemWhereInput {
  const where: Prisma.FeeItemWhereInput = { facilityId };
  if (query.category !== undefined) where.category = query.category;
  if (query.active !== undefined) where.active = query.active;
  if (query.search !== undefined) {
    where.OR = [
      { name: { contains: query.search, mode: "insensitive" } },
      { code: { contains: query.search, mode: "insensitive" } },
      { groupName: { contains: query.search, mode: "insensitive" } },
    ];
  }
  return where;
}

/* -------------------------------------------------------------- use-cases */

/** `GET /api/v1/fees` — the price list, display order with core assignment annotations. */
export function listFeeItems(query: ListFeeItemsQuery): Promise<FeeItemWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_READ);

  return withReadTransaction(async (tx) => {
    const [rows, assignments] = await Promise.all([
      repo.listFeeItems(tx, listWhere(actor.facilityId, query)),
      repo.getFacilityFeeAssignments(tx, actor.facilityId),
    ]);

    // Build reverse map from feeItemId -> CoreSystemFeeKey[]
    const keysByItemId = new Map<string, CoreSystemFeeKey[]>();
    for (const key of CORE_SYSTEM_FEE_KEYS) {
      const assignedId = assignments[key];
      if (assignedId) {
        const existing = keysByItemId.get(assignedId) ?? [];
        existing.push(key);
        keysByItemId.set(assignedId, existing);
      }
    }

    return rows.map((r) => toWire(r, keysByItemId.get(r.id)));
  });
}

/** `GET /api/v1/fees/assignments` — core system fee mappings. */
export function getFeeAssignments(): Promise<FeeAssignmentsWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_READ);

  return withReadTransaction(async (tx) => {
    const raw = await repo.getFacilityFeeAssignments(tx, actor.facilityId);
    const assignments: Record<CoreSystemFeeKey, string | null> = {
      registrationFee: raw["registrationFee"] ?? null,
      consultationGopdFee: raw["consultationGopdFee"] ?? null,
      consultationSpecialistFee: raw["consultationSpecialistFee"] ?? null,
      emergencyTriageFee: raw["emergencyTriageFee"] ?? null,
      inpatientAdmissionFee: raw["inpatientAdmissionFee"] ?? null,
      dailyBedChargeFee: raw["dailyBedChargeFee"] ?? null,
      cardRenewalFee: raw["cardRenewalFee"] ?? null,
    };

    const feeIds = Object.values(assignments).filter((id): id is string => typeof id === "string" && id.length > 0);
    const rows = feeIds.length > 0
      ? await tx.feeItem.findMany({ where: { facilityId: actor.facilityId, id: { in: feeIds } } })
      : [];
    const feeRowById = new Map<string, repo.FeeItemRow>(rows.map((r) => [r.id, r]));

    const resolvedFees: Record<CoreSystemFeeKey, FeeItemWire | null> = {
      registrationFee: null,
      consultationGopdFee: null,
      consultationSpecialistFee: null,
      emergencyTriageFee: null,
      inpatientAdmissionFee: null,
      dailyBedChargeFee: null,
      cardRenewalFee: null,
    };

    for (const key of CORE_SYSTEM_FEE_KEYS) {
      const id = assignments[key];
      if (id) {
        const row = feeRowById.get(id);
        if (row) resolvedFees[key] = toWire(row, [key]);
      }
    }

    return { assignments, resolvedFees };
  });
}

/** `PUT /api/v1/fees/assignments` — update core system fee mappings. */
export function updateFeeAssignments(
  input: UpdateFeeAssignmentsInput,
  ctx: FeesRequestContext,
): Promise<FeeAssignmentsWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);

  return withFacility(actor.facilityId, async (tx) => {
    const before = await repo.getFacilityFeeAssignments(tx, actor.facilityId);

    // Validate that every provided non-null fee ID exists in this facility
    const idsToValidate: string[] = [];
    if (input.registrationFeeId) idsToValidate.push(input.registrationFeeId);
    if (input.consultationGopdFeeId) idsToValidate.push(input.consultationGopdFeeId);
    if (input.consultationSpecialistFeeId) idsToValidate.push(input.consultationSpecialistFeeId);
    if (input.emergencyTriageFeeId) idsToValidate.push(input.emergencyTriageFeeId);
    if (input.inpatientAdmissionFeeId) idsToValidate.push(input.inpatientAdmissionFeeId);
    if (input.dailyBedChargeFeeId) idsToValidate.push(input.dailyBedChargeFeeId);
    if (input.cardRenewalFeeId) idsToValidate.push(input.cardRenewalFeeId);

    if (idsToValidate.length > 0) {
      const found = await tx.feeItem.findMany({
        where: { facilityId: actor.facilityId, id: { in: idsToValidate } },
        select: { id: true },
      });
      const foundSet = new Set(found.map((f) => f.id));
      for (const id of idsToValidate) {
        if (!foundSet.has(id)) {
          throw new NotFoundError("Fee item", id);
        }
      }
    }

    const patch: Record<string, string | null> = {};
    if (input.registrationFeeId !== undefined) patch.registrationFee = input.registrationFeeId;
    if (input.consultationGopdFeeId !== undefined) patch.consultationGopdFee = input.consultationGopdFeeId;
    if (input.consultationSpecialistFeeId !== undefined) patch.consultationSpecialistFee = input.consultationSpecialistFeeId;
    if (input.emergencyTriageFeeId !== undefined) patch.emergencyTriageFee = input.emergencyTriageFeeId;
    if (input.inpatientAdmissionFeeId !== undefined) patch.inpatientAdmissionFee = input.inpatientAdmissionFeeId;
    if (input.dailyBedChargeFeeId !== undefined) patch.dailyBedChargeFee = input.dailyBedChargeFeeId;
    if (input.cardRenewalFeeId !== undefined) patch.cardRenewalFee = input.cardRenewalFeeId;

    const after = await repo.updateFacilityFeeAssignments(tx, actor.facilityId, patch);

    await writeAudit(
      tx,
      {
        action: "billing.fee_assignments_updated",
        entityType: "facility_settings",
        entityId: actor.facilityId,
        before,
        after,
      },
      auditMeta(ctx),
    );

    const assignments: Record<CoreSystemFeeKey, string | null> = {
      registrationFee: after["registrationFee"] ?? null,
      consultationGopdFee: after["consultationGopdFee"] ?? null,
      consultationSpecialistFee: after["consultationSpecialistFee"] ?? null,
      emergencyTriageFee: after["emergencyTriageFee"] ?? null,
      inpatientAdmissionFee: after["inpatientAdmissionFee"] ?? null,
      dailyBedChargeFee: after["dailyBedChargeFee"] ?? null,
      cardRenewalFee: after["cardRenewalFee"] ?? null,
    };

    const feeIds = Object.values(assignments).filter((id): id is string => typeof id === "string" && id.length > 0);
    const rows = feeIds.length > 0
      ? await tx.feeItem.findMany({ where: { facilityId: actor.facilityId, id: { in: feeIds } } })
      : [];
    const feeRowById = new Map<string, repo.FeeItemRow>(rows.map((r) => [r.id, r]));

    const resolvedFees: Record<CoreSystemFeeKey, FeeItemWire | null> = {
      registrationFee: null,
      consultationGopdFee: null,
      consultationSpecialistFee: null,
      emergencyTriageFee: null,
      inpatientAdmissionFee: null,
      dailyBedChargeFee: null,
      cardRenewalFee: null,
    };

    for (const key of CORE_SYSTEM_FEE_KEYS) {
      const id = assignments[key];
      if (id) {
        const row = feeRowById.get(id);
        if (row) resolvedFees[key] = toWire(row, [key]);
      }
    }

    return { assignments, resolvedFees };
  });
}

/** `POST /api/v1/fees` — add an item to the price list. */
export function createFeeItem(
  input: CreateFeeItemInput,
  ctx: FeesRequestContext,
): Promise<FeeItemWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);

  return withFacility(actor.facilityId, async (tx) => {
    const clash = await repo.findFeeItemByCode(tx, actor.facilityId, input.code);
    if (clash !== null) {
      throw new ConflictError("A fee item with that code already exists.", {
        details: { code: input.code },
      });
    }
    const row = await repo.createFeeItem(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      code: input.code,
      name: input.name,
      category: input.category,
      groupName: input.groupName ?? null,
      unitPrice: input.unitPrice,
      active: input.active ?? true,
      sortOrder: input.sortOrder ?? 0,
    });

    if (input.assignedCoreKey) {
      await repo.updateFacilityFeeAssignments(tx, actor.facilityId, {
        [input.assignedCoreKey]: row.id,
      });
    }

    await writeAudit(
      tx,
      {
        action: "billing.fee_item_created",
        entityType: "fee_item",
        entityId: row.id,
        businessId: row.code,
        after: { code: row.code, name: row.name, unitPrice: toMoney(row.unitPrice) },
      },
      auditMeta(ctx),
    );
    return toWire(row, input.assignedCoreKey ? [input.assignedCoreKey] : undefined);
  });
}

/** `PATCH /api/v1/fees/:id` — edit an item. */
export function updateFeeItem(
  id: string,
  input: UpdateFeeItemInput,
  ctx: FeesRequestContext,
): Promise<FeeItemWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);

  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findFeeItemById(tx, actor.facilityId, id);
    if (existing === null || existing.facilityId !== actor.facilityId) throw new NotFoundError("Fee item");

    if (input.code !== undefined && input.code !== existing.code) {
      const clash = await repo.findFeeItemByCode(tx, actor.facilityId, input.code);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("A fee item with that code already exists.", {
          details: { code: input.code },
        });
      }
    }

    const row = await repo.updateFeeItem(tx, id, {
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.category === undefined ? {} : { category: input.category }),
      ...(input.groupName === undefined ? {} : { groupName: input.groupName }),
      ...(input.unitPrice === undefined ? {} : { unitPrice: input.unitPrice }),
      ...(input.active === undefined ? {} : { active: input.active }),
      ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
    });

    if (input.assignedCoreKey !== undefined) {
      if (input.assignedCoreKey === null) {
        // Remove existing assignment if it pointed to this fee
        const currentAssignments = await repo.getFacilityFeeAssignments(tx, actor.facilityId);
        const clearPatch: Record<string, string | null> = {};
        for (const [k, v] of Object.entries(currentAssignments)) {
          if (v === id) clearPatch[k] = null;
        }
        if (Object.keys(clearPatch).length > 0) {
          await repo.updateFacilityFeeAssignments(tx, actor.facilityId, clearPatch);
        }
      } else {
        await repo.updateFacilityFeeAssignments(tx, actor.facilityId, {
          [input.assignedCoreKey]: row.id,
        });
      }
    }

    await writeAudit(
      tx,
      {
        action: "billing.fee_item_updated",
        entityType: "fee_item",
        entityId: id,
        businessId: row.code,
        before: { name: existing.name, unitPrice: toMoney(existing.unitPrice), active: existing.active },
        after: { name: row.name, unitPrice: toMoney(row.unitPrice), active: row.active },
      },
      auditMeta(ctx),
    );

    const assignments = await repo.getFacilityFeeAssignments(tx, actor.facilityId);
    const assignedKeys: CoreSystemFeeKey[] = [];
    for (const key of CORE_SYSTEM_FEE_KEYS) {
      if (assignments[key] === id) assignedKeys.push(key);
    }

    return toWire(row, assignedKeys);
  });
}

/** `DELETE /api/v1/fees/:id` — remove an item from the price list. */
export function deleteFeeItem(id: string, ctx: FeesRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);

  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findFeeItemById(tx, actor.facilityId, id);
    if (existing === null || existing.facilityId !== actor.facilityId) throw new NotFoundError("Fee item");

    // Clean up any core assignments pointing to this deleted fee
    const currentAssignments = await repo.getFacilityFeeAssignments(tx, actor.facilityId);
    const clearPatch: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(currentAssignments)) {
      if (v === id) clearPatch[k] = null;
    }
    if (Object.keys(clearPatch).length > 0) {
      await repo.updateFacilityFeeAssignments(tx, actor.facilityId, clearPatch);
    }

    await repo.deleteFeeItem(tx, id);
    await writeAudit(
      tx,
      {
        action: "billing.fee_item_deleted",
        entityType: "fee_item",
        entityId: id,
        businessId: existing.code,
        before: { code: existing.code, name: existing.name },
      },
      auditMeta(ctx),
    );
  });
}
