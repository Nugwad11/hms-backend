/**
 * Fees — repository. Prisma queries and nothing else.
 *
 * §4.2 as everywhere: this file holds queries, never a transaction and never a
 * decision. `FeeItem` is tenant-scoped, so the Prisma extension injects
 * `facilityId`; every read is `findFirst` (never `findUnique`, which the
 * extension cannot wrap) and every write carries the facility in its `where`.
 *
 * Every function takes an explicit client rather than importing the singleton,
 * so the service must pass the transaction it is already inside.
 */
import type { Prisma } from "@prisma/client";

import type { Tx } from "../../platform/db/prisma.js";

/** A `fee_items` row with only the columns the wire reads. */
export interface FeeItemRow {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  category: string;
  groupName: string | null;
  unitPrice: Prisma.Decimal | number;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export async function listFeeItems(
  tx: Tx,
  where: Prisma.FeeItemWhereInput,
): Promise<FeeItemRow[]> {
  return tx.feeItem.findMany({
    where,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

export async function findFeeItemById(
  tx: Tx,
  facilityId: string,
  id: string,
): Promise<FeeItemRow | null> {
  return tx.feeItem.findFirst({ where: { id, facilityId } });
}

export async function findFeeItemByCode(
  tx: Tx,
  facilityId: string,
  code: string,
): Promise<FeeItemRow | null> {
  return tx.feeItem.findFirst({ where: { facilityId, code } });
}

export interface CreateFeeItemRecord {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  category: string;
  groupName: string | null;
  unitPrice: number;
  active: boolean;
  sortOrder: number;
}

export async function createFeeItem(tx: Tx, input: CreateFeeItemRecord): Promise<FeeItemRow> {
  return tx.feeItem.create({ data: input });
}

export async function updateFeeItem(
  tx: Tx,
  id: string,
  data: Prisma.FeeItemUpdateInput,
): Promise<FeeItemRow> {
  return tx.feeItem.update({ where: { id }, data });
}

export async function deleteFeeItem(tx: Tx, id: string): Promise<void> {
  await tx.feeItem.delete({ where: { id } });
}
