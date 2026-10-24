/**
 * Physiotherapy — wire schemas.
 *
 * The §1.2 physiotherapy read surface (`GET /api/v1/physiotherapy`) maps the
 * frontend contract's `PhysiotherapySession` (`hms-frontend/lib/types.ts`) to the
 * `physiotherapy_sessions` table. Deliberate divergence, recorded in
 * `BUILD_STATUS.md`:
 *
 *   - Wire `id` is the `PT/YY/MM/NNNN` business id (§1.6), not the row UUID —
 *     the same rule as appointments' `APT/…` and laboratory's `LAB/…`.
 *   - `notes` is omitted when the column is null, never sent as `null` — the
 *     contract's optional (`?:`) field means absent.
 *
 * There is no `?state=`: the physiotherapy page partitions the full list into
 * "Upcoming" and "Past" itself, so a server-side pill would be a second,
 * divergent filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`. `.strip()` keeps the wire tolerant of
 * unknown query parameters — a browser link or a future frontend version may
 * send a key this server does not know yet, and rejecting the request for it
 * would turn a harmless addition into an outage.
 */
export const physiotherapyQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type PhysiotherapyQuery = z.infer<typeof physiotherapyQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

export interface PhysiotherapySessionWire {
  /** The `PT/YY/MM/NNNN` business id, not the row's UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  bookedAt: string;
  sessionsAvailable: number;
  sessionsUsed?: number;
  dischargedAt?: string;
  outcome?: string;
  /** Omitted when the session carries no note — `?:` means absent, not null. */
  notes?: string;
  sessionNotes?: Array<{ at: string; note: string; author?: string }>;
}

export const createPhysiotherapySessionSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  bookedAt: z.coerce.date().optional(),
  sessionsAvailable: z.coerce.number().int().min(1).default(5),
  notes: z.string().trim().optional(),
});
export type CreatePhysiotherapySessionInput = z.infer<typeof createPhysiotherapySessionSchema>;

export const updatePhysiotherapySessionSchema = z.object({
  sessionsAvailable: z.coerce.number().int().min(0).optional(),
  deductSession: z.boolean().optional(),
  addSessions: z.coerce.number().int().min(1).optional(),
  discharge: z.boolean().optional(),
  notes: z.string().trim().optional(),
  sessionNote: z.string().trim().optional(),
});
export type UpdatePhysiotherapySessionInput = z.infer<typeof updatePhysiotherapySessionSchema>;

export const physiotherapySessionIdParam = z.object({
  id: z.string().min(1),
});