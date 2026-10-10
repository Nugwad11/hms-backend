/**
 * Appointments — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); the repository
 * owns the query shapes. Every read carries `facilityId` in the `where`
 * explicitly, and the five relations the wire needs are fetched in one `include`
 * so the list does not N+1.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** An `appointments` row exactly as these queries read it (relations attached). */
export interface AppointmentRow {
  id: string;
  facilityId: string;
  appointmentId: string;
  department: string | null;
  appointmentType: string;
  state: string;
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  walkIn: boolean;
  referredBy: string | null;
  checkedIn: boolean;
  cancelledAt: Date | null;
  patient: { emrId: string; firstName: string; lastName: string };
  clinic: { name: string } | null;
  clinician: { title: string | null; firstName: string; lastName: string } | null;
  room: { name: string } | null;
  referralCompany: { name: string } | null;
}

export const appointmentInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  clinic: { select: { name: true } },
  clinician: { select: { title: true, firstName: true, lastName: true } },
  room: { select: { name: true } },
  referralCompany: { select: { name: true } },
} satisfies Prisma.AppointmentInclude;

/** Fetch one keyset page of appointments, `take` rows ("limit + 1" by the caller). */
export function findPage(
  tx: Tx,
  options: {
    where: Prisma.AppointmentWhereInput;
    orderBy: Array<Prisma.AppointmentOrderByWithRelationInput>;
    take: number;
  },
): Promise<AppointmentRow[]> {
  return tx.appointment.findMany({
    ...options,
    include: appointmentInclude,
  });
}