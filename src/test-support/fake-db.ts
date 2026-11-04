/**
 * An in-memory stand-in for the Prisma client, shared by every module test.
 *
 * It covers the models the *platform* and the modules built so far touch:
 * `user`, `session`, `userFacility`, `auditLog` (auth + the `authenticate`
 * middleware) and `patient` + `allergen` (the patients module). A delegate is
 * only added when a module actually queries the model — a test that passes only
 * because the fake "works" for a query shape no real data would produce is a
 * test that teaches nothing.
 *
 * The tenant extension, the RLS `SET LOCAL`, and the per-request ALS are *not*
 * faked here. They are platform behaviour the service tests exercise for real by
 * running inside `runWithContext` (see `withReadTransaction`).
 *
 * Two rules keep the fake honest:
 *
 *   1. `where` matching implements Prisma's operator vocabulary (`gt`/`lt`/`not`,
 *      `in`, `contains` + `mode`, `AND`/`OR`) because `keysetWhere` builds real
 *      `OR` chains for cursors and patient search builds `contains` predicates.
 *   2. State is mutated by the same verbs as the real client — `create`, `update`,
 *      `updateMany` — and inspected directly via `db.state`, never via a second
 *      query API that the real client does not have.
 *
 * ## Why it is not `async`
 *
 * The delegates are plain functions returning `Promise.resolve(...)`, not
 * `async` functions. The repo's `@typescript-eslint/require-await` rejects the
 * synchronous ones, and `app.test.ts` established the pattern. An `async`
 * method with no `await` is both a lint error and a lie about what it does.
 *
 * ## Why the `vi.mock` factory must not name it
 *
 * A test file's `vi.mock("…/prisma.js")` factory resolves this singleton with
 * `await import("./test-support/fake-db.js")` *inside* the factory. Referencing
 * the top-level `db` import directly triggers vitest's TDZ error — `createApp`
 * pulls the mocked module graph in before the import statement has run.
 */

import { randomUUID } from "node:crypto";

/* ------------------------------------------------------------------ shapes */

/** `UserForSession`, plus nothing — the auth service's view of a user. */
export type FakeUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  title: string | null;
  speciality: string | null;
  status: string;
  passwordHash: string;
  passwordHistory: string[];
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  passwordChangedAt: Date | null;
  passwordExpiresAt: Date | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  deletedAt: Date | null;
  roleBindings: Array<{
    role: {
      id: string;
      key: string;
      rolePermissions: Array<{ permission: { key: string } }>;
    } | null;
  }>;
};

/** `SessionRow` — the session as a profile endpoint or rotation reads it. */
export type FakeSession = {
  id: string;
  userId: string;
  facilityId: string;
  refreshTokenHash: string;
  rotatedFromId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  lastUsedAt: Date;
  createdAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
  facility: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    currency: string;
  };
};

/** The nested `user` `authenticate` reads off the session row it selects. */
export type FakeSessionUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: string;
  passwordChangedAt: Date | null;
  deletedAt: Date | null;
  roleBindings: FakeUser["roleBindings"];
};

/** `MembershipRow` plus the `userId` the repository filters on. */
export type FakeMembership = {
  userId: string;
  facilityId: string;
  staffNumber?: string | null;
  isDefault: boolean;
  active: boolean;
  facility: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    currency: string;
    active: boolean;
  };
};

/** Whatever `writeAudit` stored. Tests assert on the known fields. */
export type FakeAuditRow = {
  id: string;
  facilityId: string;
  action: string;
  actorId: string | null;
  actorEmail: string | null;
  businessId: string | null;
  entityType: string;
  entityId: string | null;
  sequence: bigint;
  hash: string | null;
  before: unknown;
  after: unknown;
} & Record<string, unknown>;

/** A `patients` row as the repository selects it (`findFirst` reads these). */
export type FakePatientRow = {
  id: string;
  facilityId: string;
  emrId: string;
  firstName: string;
  lastName: string;
  middleName: string | null;
  dateOfBirth: Date;
  sex: string;
  phone: string | null;
  email: string | null;
  bloodGroup: string | null;
  billingProfile: string;
  insurerName: string | null;
  policyNumber: string | null;
  /** The fake stores plain numbers; the real column is `Decimal(18,2)`. */
  outstandingBalance: number;
  creditLimit: number;
  registeredAt: Date;
  lastVisitAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
} & Record<string, unknown>;

/** An `allergens` row as `include: { allergens: { where, orderBy } }` returns it. */
export type FakeAllergenRow = {
  id: string;
  facilityId: string;
  patientId: string;
  category: string;
  allergen: string;
  reaction: string | null;
  severity: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  enteredAt: Date;
  retiredAt: Date | null;
} & Record<string, unknown>;

/** A `clinics` row; the appointments list resolves `Clinic.name` for the wire. */
export type FakeClinicRow = {
  id: string;
  facilityId: string;
  name: string;
  defaultDurationMinutes: number;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `resources` row (locations/devices); a booking's room resolves through it. */
export type FakeResourceRow = {
  id: string;
  facilityId: string;
  name: string;
  kind: string;
  available: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `referral_companies` row — supplies `referralCompany` on the wire. */
export type FakeReferralCompanyRow = {
  id: string;
  facilityId: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string | null;
  insurerCode: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `drugs` row; a batch list attaches it for `brand` and `unit`. */
export type FakeDrugRow = {
  id: string;
  facilityId: string;
  generic: string;
  brand: string;
  strength: string;
  form: string | null;
  formulary: string | null;
  unit: string;
  packSize: number;
  unitPrice: number;
  requiresColdChain: boolean;
  controlled: boolean;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `drug_batches` row; the wire needs the related `drug`. */
export type FakeDrugBatchRow = {
  id: string;
  facilityId: string;
  drugId: string;
  batchNo: string;
  expiryDate: Date;
  stock: number;
  reserved: number;
  unitPrice: number;
  supplier: string | null;
  receivedAt: Date;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

export type FakeDrugStockMoveRow = {
  id: string;
  facilityId: string;
  drugId: string;
  batchId: string | null;
  reason: string;
  quantity: number;
  balanceAfter: number | null;
  referenceType: string | null;
  referenceId: string | null;
  performedById: string | null;
  notes: string | null;
  occurredAt: Date;
  createdAt: Date;
} & Record<string, unknown>;

/** A `medical_history_entries` row (the current version, `effectiveTo` null). */
export type FakeMedicalHistoryRow = {
  id: string;
  facilityId: string;
  patientId: string;
  condition: string;
  since: string;
  status: string;
  notes: string | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  recordedAt: Date;
  enteredById: string | null;
  retiredAt: Date | null;
  retireReason: string | null;
} & Record<string, unknown>;

/** A `wards` row; a ward's beds resolve through the include. */
export type FakeWardRow = {
  id: string;
  facilityId: string;
  name: string;
  /** `MW`, `SW`, `MWT`, `HDU` — the prefix inside each bed label. */
  code: string;
  clinicId: string | null;
  consultantId: string | null;
  dailyCharge: number;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A ward row after the include resolves its `beds` (ordered, active-only). */
export type FakeWardRowWithBeds = FakeWardRow & { beds: FakeBedRow[] };

/**
 * A `beds` row. The occupancy query reads `status`; the inpatient lists read
 * `id` / `label` too — the ward and the occupant arrive through separate reads.
 */
export type FakeBedRow = {
  id: string;
  facilityId: string;
  wardId: string;
  label: string;
  status: string;
  reservedForPatientId: string | null;
  reservedUntil: Date | null;
  dailyCharge: number;
  active: boolean;
  sortOrder: number;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An `admissions` row as the repository reads it (scalars only). */
export type FakeAdmissionRow = {
  id: string;
  facilityId: string;
  /** `ADM/16/05/0201` — the business id that appears on the wire as `id`. */
  admissionId: string;
  patientId: string;
  wardId: string | null;
  bedId: string | null;
  consultantId: string | null;
  referringDoctorName: string | null;
  admittingDoctorId: string | null;
  diagnosis: string | null;
  requestedAt: Date;
  /**
   * No `state` column: `admitted` is this column set, `inbound` adds `bedId`
   * null — both derived on the wire, never stored.
   */
  admittedAt: Date | null;
  bedChargeStartsAt: Date | null;
  expectedDischargeAt: Date | null;
  dischargeType: string | null;
  dischargedAt: Date | null;
  dischargeFormCompletedAt: Date | null;
  dischargeSummary: string | null;
  dischargedToFacilityName: string | null;
  accruedBedCharges: number;
  lastBedChargeAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An admission row after the include resolves its `patient`. */
export type FakeAdmissionRowWithRelations = FakeAdmissionRow & { patient: FakePatientRow };

/** An `appointments` row as the repository reads it (scalars only). */
export type FakeAppointmentRow = {
  id: string;
  facilityId: string;
  /** `APT/16/05/0101` — the business id that appears on the wire as `id`. */
  appointmentId: string;
  patientId: string;
  clinicId: string | null;
  clinicianId: string | null;
  roomResourceId: string | null;
  department: string | null;
  appointmentType: string;
  state: string;
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  walkIn: boolean;
  referredBy: string | null;
  referralCompanyId: string | null;
  checkedIn: boolean;
  checkedInAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An appointment row after the include resolves its five relations. */
export type FakeAppointmentRowWithRelations = FakeAppointmentRow & {
  patient: FakePatientRow;
  clinic: FakeClinicRow | null;
  clinician: FakeUser | null;
  room: FakeResourceRow | null;
  referralCompany: FakeReferralCompanyRow | null;
};

/** A drug batch row after the include resolves its `drug`. */
export type FakeDrugBatchRowWithDrug = FakeDrugBatchRow & { drug: FakeDrugRow };

/** A medical-history row after the include resolves its `patient` (EMR id only). */
export type FakeMedicalHistoryRowWithPatient = FakeMedicalHistoryRow & {
  patient: { emrId: string; deletedAt: Date | null };
};

/** An `encounters` row as the repository reads it (scalars only). */
export type FakeEncounterRow = {
  id: string;
  facilityId: string;
  /** `ENC/16/05/0041` — the business id that appears on the wire as `id`. */
  encounterId: string;
  patientId: string;
  clinicId: string | null;
  clinicianId: string | null;
  appointmentId: string | null;
  encounterType: string;
  state: string;
  scheduledAt: Date;
  startedAt: Date | null;
  concludedAt: Date | null;
  currentStep: number;
  signedOff: boolean;
  signedOffAt: Date | null;
  signedOffById: string | null;
  primaryDiagnosis: string | null;
  diagnosisCodes: string[];
  referredTo: string | null;
  referredSpecialisation: string | null;
  referringFacilityName: string | null;
  disposition: string | null;
  summary: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An encounter row after the include resolves its three relations. */
export type FakeEncounterRowWithRelations = FakeEncounterRow & {
  patient: FakePatientRow;
  clinic: FakeClinicRow | null;
  clinician: FakeUser | null;
};

/** A `vital_readings` row as the repository reads it (scalars only). */
export type FakeVitalReadingRow = {
  id: string;
  facilityId: string;
  patientId: string;
  admissionId: string | null;
  recordedAt: Date;
  recordedById: string | null;
  recordedByName: string | null;
  respiratoryRate: number;
  oxygenSaturation: number;
  temperature: number;
  systolic: number;
  diastolic: number;
  pulse: number;
  /** `"A" | "V" | "P" | "U"` — a CHECK-constrained string column. */
  avpu: string;
  painScore: number | null;
  bloodGlucose: number | null;
  criticalFlag: boolean;
  notes: string | null;
  amendedFromId: string | null;
  /** Set = the reading was withdrawn; the list reads exclude these. */
  voidedAt: Date | null;
  voidReason: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `clinical_tasks` row as the repository reads it (scalars only). */
export type FakeClinicalTaskRow = {
  id: string;
  facilityId: string;
  patientId: string;
  admissionId: string | null;
  category: string;
  taskCount: number;
  interval: string;
  intervalMinutes: number;
  startsAt: Date;
  completedCount: number;
  lastReading: string | null;
  lastCompletedAt: Date | null;
  status: string;
  dueTimes: Date[];
  assignedToId: string | null;
  completedById: string | null;
  completedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `mar_entries` row as the repository reads it (scalars only). */
export type FakeMarEntryRow = {
  id: string;
  facilityId: string;
  patientId: string;
  admissionId: string | null;
  prescriptionId: string | null;
  prescriptionLineId: string | null;
  drug: string;
  strength: string | null;
  frequency: string;
  route: string;
  dueAt: Date;
  status: string;
  doseGiven: string | null;
  administeredAt: Date | null;
  administeredById: string | null;
  notAdministeredReason: string | null;
  comment: string | null;
  prn: boolean;
  timesGiven: number;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `fluid_entries` row as the repository reads it (scalars only). */
export type FakeFluidEntryRow = {
  id: string;
  facilityId: string;
  patientId: string;
  admissionId: string | null;
  direction: string;
  route: string;
  volumeMl: number;
  recordedAt: Date;
  recordedById: string | null;
  recordedByName: string | null;
  fluidType: string | null;
  notes: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `special_events` row as the repository reads it (scalars only). */
export type FakeSpecialEventRow = {
  id: string;
  facilityId: string;
  /** Null for a ward-level event — the relation then resolves to null. */
  patientId: string | null;
  admissionId: string | null;
  wardId: string | null;
  title: string;
  details: string;
  at: Date;
  recordedById: string | null;
  recordedByName: string;
  actionTaken: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A nursing row after the include resolves its `patient` (required). */
export type FakeVitalReadingRowWithPatient = FakeVitalReadingRow & { patient: FakePatientRow };
export type FakeClinicalTaskRowWithPatient = FakeClinicalTaskRow & { patient: FakePatientRow };
export type FakeMarEntryRowWithPatient = FakeMarEntryRow & { patient: FakePatientRow };
export type FakeFluidEntryRowWithPatient = FakeFluidEntryRow & { patient: FakePatientRow };

/** A special-event row after the include — `patient` is null for a ward event. */
export type FakeSpecialEventRowWithPatient = FakeSpecialEventRow & {
  patient: FakePatientRow | null;
};

/** A `lab_requests` row as the repository reads it (scalars only). */
export type FakeLabRequestRow = {
  id: string;
  facilityId: string;
  /** The business id — `LAB/16/05/0301` — the wire exposes as `id`. */
  labRequestId: string;
  patientId: string;
  clinicId: string | null;
  encounterId: string | null;
  orderedById: string | null;
  testId: string | null;
  panelId: string | null;
  testName: string;
  panelName: string | null;
  businessUnit: string;
  orderedVia: string;
  requestedAt: Date;
  /** `"Open Request"` (capital R) — see `LAB_STATES`. */
  state: string;
  priority: string;
  clinicalNotes: string | null;
  specimenTakenAt: Date | null;
  /** Plain foreign key — no Prisma relation, resolved through `users`. */
  specimenTakenById: string | null;
  specimenReceivedAt: Date | null;
  resultFilledAt: Date | null;
  resultFilledById: string | null;
  approvedAt: Date | null;
  approvedById: string | null;
  rejectedAt: Date | null;
  rejectedReason: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  hasCriticalResult: boolean;
  billLineId: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `lab_results` row as the nested `include.results` returns it. */
export type FakeLabResultRow = {
  id: string;
  facilityId: string;
  /** FK to the **row UUID** of `lab_requests`, not its business id. */
  labRequestId: string;
  testId: string | null;
  test: string;
  valueNumeric: number | null;
  valueText: string | null;
  unit: string | null;
  referenceRange: string | null;
  refLow: number | null;
  refHigh: number | null;
  flag: string | null;
  isCritical: boolean;
  criticalAcknowledgedAt: Date | null;
  criticalAcknowledgedById: string | null;
  performedAt: Date | null;
  performedById: string | null;
  notes: string | null;
  /** Set = the result was withdrawn; the nested include excludes these. */
  voidedAt: Date | null;
  voidReason: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An `imaging_requests` row as the repository reads it (scalars only). */
export type FakeImagingRequestRow = {
  id: string;
  facilityId: string;
  /** The business id — `SC16/05/04/0003` — the wire exposes as `id`. */
  imagingRequestId: string;
  patientId: string;
  clinicId: string | null;
  encounterId: string | null;
  investigationId: string | null;
  requestedById: string | null;
  investigation: string;
  businessUnit: string;
  orderedVia: string;
  requestedAt: Date;
  /** `"Open request"` (lowercase r) — see `IMAGING_STATES`. */
  state: string;
  clinicalNotes: string | null;
  bookedResourceId: string | null;
  scheduledAt: Date | null;
  capturedAt: Date | null;
  reportedAt: Date | null;
  reportedById: string | null;
  reportNotes: string | null;
  approvedAt: Date | null;
  approvedById: string | null;
  rejectedAt: Date | null;
  rejectedReason: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  billLineId: string | null;
  /**
   * **Not a column** — the fake's stand-in for the implicit m2m join table
   * (`_ImagingRequestToAttachment`). The real client reaches these rows
   * through `include.attachments`; the fake needs the join by id.
   */
  attachmentIds: string[];
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An `attachments` row — the m2m only ever ships `fileName` on the wire. */
export type FakeAttachmentRow = {
  id: string;
  facilityId: string;
  patientId: string | null;
  uploadedById: string | null;
  ownerType: string;
  ownerId: string;
  title: string;
  category: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  driver: string;
  bucket: string | null;
  key: string;
  checksum: string;
  scanStatus: string;
  scanDetail: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Set = soft-deleted; the nested include excludes these. */
  deletedAt: Date | null;
} & Record<string, unknown>;

/** A lab row after the include resolves `patient` and `results`. */
export type FakeLabRequestRowWithRelations = FakeLabRequestRow & {
  patient: FakePatientRow;
  results: FakeLabResultRow[];
};

/** An imaging row after the include resolves `patient` and `attachments`. */
export type FakeImagingRequestRowWithRelations = FakeImagingRequestRow & {
  patient: FakePatientRow;
  attachments: FakeAttachmentRow[];
};

/** A `prescription_lines` row as the nested include returns it. */
export type FakePrescriptionLineRow = {
  id: string;
  facilityId: string;
  /** FK to the **row UUID** of `prescriptions`, not its business id. */
  prescriptionId: string;
  drugId: string | null;
  generic: string;
  brand: string;
  strength: string;
  frequency: string;
  dose: string | null;
  durationDays: number;
  quantity: number;
  refillable: boolean;
  note: string | null;
  sortOrder: number;
  createdAt: Date;
} & Record<string, unknown>;

/** A `prescriptions` row as the repository reads it (scalars only). */
export type FakePrescriptionRow = {
  id: string;
  facilityId: string;
  /** The `RX/16/05/0401` business id — the wire exposes it as `id`. */
  prescriptionId: string;
  patientId: string;
  clinicId: string | null;
  encounterId: string | null;
  prescribedById: string | null;
  businessUnit: string;
  formulary: string | null;
  writtenAt: Date;
  /** `"Encounter Chart/SOAP"` — see `PRESCRIPTION_WRITTEN_VIA`. */
  writtenVia: string;
  /** `"Open"` — see `PRESCRIPTION_STATES`. */
  state: string;
  /** `"Internal"` — see `PRESCRIPTION_ORIGINS`. */
  origin: string;
  allergyAlert: string | null;
  allergyAlertAcknowledgedAt: Date | null;
  substitutionFrom: string | null;
  substitutionTo: string | null;
  substitutionReason: string | null;
  substitutedAt: Date | null;
  dispensedAt: Date | null;
  dispensedById: string | null;
  /** The fake stores plain numbers; the real column is `Decimal(18,2)`. */
  cost: number | null;
  outstandingBill: number | null;
  billLineId: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A prescription row after the include resolves `patient` and `lines`. */
export type FakePrescriptionRowWithRelations = FakePrescriptionRow & {
  patient: FakePatientRow;
  lines: FakePrescriptionLineRow[];
};

/** A `procedure_resources` row as the nested include returns it. */
export type FakeProcedureResourceRow = {
  id: string;
  facilityId: string;
  /** FK to the **row UUID** of `procedure_requests`, not its business id. */
  procedureId: string;
  /** "Surgeon", "Anaesthetist", "Scrub nurse", … — free text. */
  role: string;
  /** The wire maps this to `staff`. */
  staffName: string;
  staffId: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `procedure_consumables` row as the nested include returns it. */
export type FakeProcedureConsumableRow = {
  id: string;
  facilityId: string;
  procedureId: string;
  /** The wire maps this to `name`. */
  item: string;
  quantity: number;
  unit: string | null;
  consumableRequestId: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `procedure_medications` row as the nested include returns it. */
export type FakeProcedureMedicationRow = {
  id: string;
  facilityId: string;
  procedureId: string;
  drug: string;
  dose: string | null;
  route: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `procedure_notes` row as the nested include returns it. */
export type FakeProcedureNoteRow = {
  id: string;
  facilityId: string;
  procedureId: string;
  /** "Pre-procedure" | "Findings" | "Post-procedure"; the wire calls it `type`. */
  noteType: string;
  specialty: string;
  body: string;
  at: Date;
  authoredById: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `procedure_requests` row as the repository reads it (scalars only). */
export type FakeProcedureRequestRow = {
  id: string;
  facilityId: string;
  /** The business id — `RQ16/05/0112` — the wire exposes as `id`. */
  procedureId: string;
  patientId: string;
  clinicId: string | null;
  encounterId: string | null;
  procedureTypeId: string | null;
  requestedById: string | null;
  location: string;
  businessUnit: string;
  category: string | null;
  procedureName: string;
  primaryDiagnosis: string | null;
  requestNote: string | null;
  referredBy: string | null;
  /** "Open" | "Started" | "Concluded" | "Cancelled". */
  status: string;
  /** "Bill Now" | "Bill Later". */
  billing: string;
  /** "Procedure module" | "Patient profile". */
  orderedVia: string;
  requestedAt: Date;
  scheduledAt: Date | null;
  startedAt: Date | null;
  startedById: string | null;
  concludedAt: Date | null;
  concludedById: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  billLineId: string | null;
  /**
   * **Not a column** — the fake's stand-in for the implicit m2m join table
   * (`_ProcedureRequestToAttachment`), mirroring `FakeImagingRequestRow`. The
   * real client reaches these rows through `include.attachments`.
   */
  attachmentIds: string[];
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A procedure row after the include resolves the patient and child lists. */
export type FakeProcedureRequestRowWithRelations = FakeProcedureRequestRow & {
  patient: FakePatientRow;
  resources: FakeProcedureResourceRow[];
  consumables: FakeProcedureConsumableRow[];
  medications: FakeProcedureMedicationRow[];
  notes: FakeProcedureNoteRow[];
  attachments: FakeAttachmentRow[];
};

/** A `consumable_requests` row as the repository reads it (scalars only). */
export type FakeConsumableRequestRow = {
  id: string;
  facilityId: string;
  /** The business id — `NDC/16/05/0701` — the wire exposes as `id`. */
  consumableRequestId: string;
  patientId: string;
  clinicId: string | null;
  requestedById: string | null;
  item: string;
  onCombo: boolean;
  businessUnit: string;
  /** "Open" | "Filled" | "Completed" | "Cancelled". */
  state: string;
  quantity: number | null;
  batch: string | null;
  requestedAt: Date;
  filledAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A consumable request row after the include resolves `patient`. */
export type FakeConsumableRequestRowWithRelations = FakeConsumableRequestRow & {
  patient: FakePatientRow;
};

/** A `bill_lines` row as the repository reads it (scalars only). */
export type FakeBillLineRow = {
  id: string;
  facilityId: string;
  patientId: string;
  encounterId: string | null;
  admissionId: string | null;
  clinicId: string | null;
  /** One of the seven `BILLING_CATEGORIES`. */
  category: string;
  serviceCentre: string;
  description: string;
  quantity: number;
  /** Money is stored as a plain number in the fake, like `Decimal` on the wire. */
  unitPrice: number;
  discount: number;
  /** Denormalised: quantity × unitPrice − discount. */
  amount: number;
  orderedAt: Date;
  /** False while the line sits in the unbilled queue. */
  billed: boolean;
  billedAt: Date | null;
  invoiceId: string | null;
  claimId: string | null;
  sourceType: string | null;
  sourceId: string | null;
  /** The billing queue tab, one of `BILLING_TABS`. */
  tab: string;
  voidedAt: Date | null;
  voidReason: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A bill line after the include resolves `patient`. */
export type FakeBillLineRowWithPatient = FakeBillLineRow & { patient: FakePatientRow };

/** An `invoices` row as the repository reads it (scalars only). */
export type FakeInvoiceRow = {
  id: string;
  facilityId: string;
  /** The business column the wire exposes as `id`. */
  invoiceNumber: string;
  patientId: string;
  /** "Private" | "Insurance". */
  billingProfile: string;
  insurerName: string | null;
  policyNumber: string | null;
  paCode: string | null;
  subtotal: number;
  discount: number;
  vat: number;
  total: number;
  amountPaid: number;
  balance: number;
  issuedAt: Date;
  voidedAt: Date | null;
  voidReason: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An invoice after the include resolves `patient`. */
export type FakeInvoiceRowWithPatient = FakeInvoiceRow & { patient: FakePatientRow };

/** A `claims` row as the repository reads it (scalars only). */
export type FakeClaimRow = {
  id: string;
  facilityId: string;
  /** The business id — `CLM/16/05/0501` — the wire exposes as `id`. */
  claimId: string;
  patientId: string;
  invoiceId: string | null;
  insurerName: string;
  insurerCode: string | null;
  policyNumber: string | null;
  paCode: string | null;
  amount: number;
  approvedAmount: number | null;
  /** "Draft" | "Open" | "Paid", plus "Rejected" once an insurer declines. */
  state: string;
  /** Denormalised count so the list renders without a join. */
  lineCount: number;
  raisedAt: Date;
  submittedAt: Date | null;
  paidAt: Date | null;
  rejectedAt: Date | null;
  rejectedReason: string | null;
  responseDueAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A claim after the include resolves `patient`. */
export type FakeClaimRowWithPatient = FakeClaimRow & { patient: FakePatientRow };

/** A `physiotherapy_sessions` row as the repository reads it (scalars only). */
export type FakePhysiotherapySessionRow = {
  id: string;
  facilityId: string;
  /** The business id — `PT/16/05/0001` — the wire exposes as `id`. */
  physiotherapyId: string;
  patientId: string;
  therapistId: string | null;
  bookedAt: Date;
  sessionsAvailable: number;
  sessionsUsed: number;
  /** Session-by-session notes, JSONB in the schema; read as an opaque value. */
  sessionNotes: unknown;
  dischargedAt: Date | null;
  outcome: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A physiotherapy session row after the include resolves `patient`. */
export type FakePhysiotherapySessionRowWithPatient = FakePhysiotherapySessionRow & {
  patient: FakePatientRow;
};

/** An `antenatal_enrollments` row as the repository reads it (scalars only). */
export type FakeAntenatalEnrollmentRow = {
  id: string;
  facilityId: string;
  /** Unique per facility — one active enrollment per patient. */
  patientId: string;
  bookedAt: Date;
  /** "Routine" | "Complication". */
  reason: string;
  complicationNote: string | null;
  obstetricianId: string | null;
  /** Denormalised display name the wire renders as `obstetrician`. */
  obstetricianName: string;
  /** `@db.Date` — a date, not a timestamp. */
  lmp: Date | null;
  /** "Patient" | "Scan" | "Unknown". */
  lmpSource: string;
  edd: Date;
  fatherName: string;
  fatherPhone: string;
  fatherBloodGroup: string | null;
  gravida: number | null;
  para: number | null;
  miscarriages: number | null;
  packagePlan: string | null;
  /** Booking visits, JSONB; the wire has no home for them today. */
  visits: unknown;
  outcomeRecorded: boolean;
  outcome: string | null;
  outcomeAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** An antenatal enrollment row after the include resolves `patient`. */
export type FakeAntenatalEnrollmentRowWithPatient = FakeAntenatalEnrollmentRow & {
  patient: FakePatientRow;
};

/** A `medical_report_notes` row as the nested `include.notes` returns it. */
export type FakeMedicalReportNoteRow = {
  /** The row UUID — the wire never sees it fabricated (the mock's `MRN-1`). */
  id: string;
  facilityId: string;
  reportId: string;
  body: string;
  at: Date;
  authoredById: string | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A `medical_reports` row as the repository reads it (scalars only). */
export type FakeMedicalReportRow = {
  id: string;
  facilityId: string;
  /** The business id — `MR/16/05/0601` — the wire exposes as `id`. */
  reportId: string;
  patientId: string;
  clinicId: string | null;
  requestedById: string | null;
  businessCentre: string;
  medicalExam: string;
  requestNote: string | null;
  referredBy: string | null;
  referralCompanyId: string | null;
  /** "Open" | "Approved" | "Cancelled". */
  state: string;
  requestedAt: Date;
  approvedAt: Date | null;
  approvedById: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  releasedAt: Date | null;
  billLineId: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A medical report row after the patient, notes and company are resolved. */
export type FakeMedicalReportRowWithRelations = FakeMedicalReportRow & {
  patient: FakePatientRow;
  notes: FakeMedicalReportNoteRow[];
  referralCompany: FakeReferralCompanyRow | null;
};

/** A `referrals` row as the repository reads it (scalars only). */
export type FakeReferralRow = {
  /** The row UUID — there is no business-id column, so the wire's `id`. */
  id: string;
  facilityId: string;
  companyId: string;
  patientId: string | null;
  referrerName: string;
  phone: string;
  reason: string | null;
  responseDueAt: Date;
  respondedAt: Date | null;
  responseNotes: string | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A referral row after the include resolves its `company` and `patient`. */
export type FakeReferralRowWithCompany = FakeReferralRow & {
  company: FakeReferralCompanyRow;
  patient: FakePatientRow | null;
};

/** A `Department` row (tenant-scoped). */
export type FakeDepartmentRow = {
  id: string;
  facilityId: string;
  name: string;
  code: string | null;
  description: string | null;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

/** A `FeeItem` row (tenant-scoped). `unitPrice` is a decimal on the real client. */
export type FakeFeeItemRow = {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  category: string;
  groupName: string | null;
  unitPrice: number;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

/** A `UserCategory` row (tenant-scoped). */
export type FakeUserCategoryRow = {
  id: string;
  facilityId: string;
  name: string;
  key: string;
  description: string | null;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

/** An `InventoryItem` row (tenant-scoped). */
export type FakeInventoryItemRow = {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  category: string | null;
  unit: string;
  unitCost: number;
  reorderLevel: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/** An `InventoryStore` row (tenant-scoped). */
export type FakeInventoryStoreRow = {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  location: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/** An `InventorySupplier` row (tenant-scoped). */
export type FakeInventorySupplierRow = {
  id: string;
  facilityId: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/** An `InventoryStockLevel` row (tenant-scoped). */
export type FakeInventoryStockLevelRow = {
  id: string;
  facilityId: string;
  itemId: string;
  storeId: string;
  quantity: number;
  updatedAt: Date;
};

/** An `InventoryStockMove` row (tenant-scoped, append-only). */
export type FakeInventoryStockMoveRow = {
  id: string;
  facilityId: string;
  itemId: string;
  storeId: string;
  reason: string;
  quantity: number;
  balanceAfter: number | null;
  referenceType: string | null;
  referenceId: string | null;
  performedById: string | null;
  notes: string | null;
  occurredAt: Date;
  createdAt: Date;
};

/** A stock level after its `item` + `store` includes resolve. */
export type FakeInventoryStockLevelRowWithRelations = FakeInventoryStockLevelRow & {
  item: FakeInventoryItemRow;
  store: FakeInventoryStoreRow;
};

/** A stock move after its `item` + `store` includes resolve. */
export type FakeInventoryStockMoveRowWithRelations = FakeInventoryStockMoveRow & {
  item: FakeInventoryItemRow;
  store: FakeInventoryStoreRow;
};

/** A `facilities` row (global, extension/RLS-exempt). */
export type FakeFacilityRow = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  currency: string;
  active: boolean;
  settings: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `payments` row (scalars plus the two include targets). */
export type FakePaymentRow = {
  id: string;
  facilityId: string;
  invoiceId: string | null;
  patientId: string;
  amount: number;
  method: string;
  reference: string | null;
  receivedById: string | null;
  receivedAt: Date;
  reversedAt: Date | null;
  createdAt: Date;
} & Record<string, unknown>;

/** A payment after the `invoice` + `patient` includes resolve. */
export type FakePaymentRowWithRelations = FakePaymentRow & {
  invoice: { invoiceNumber: string } | null;
  allocations: FakePaymentAllocationRowWithInvoice[];
  patient: FakePatientRow;
};

/** A `payment_allocations` row and the invoice number exposed by payment reads. */
export type FakePaymentAllocationRow = {
  id: string;
  facilityId: string;
  paymentId: string;
  invoiceId: string;
  amount: number;
  createdAt: Date;
};

export type FakePaymentAllocationRowWithInvoice = FakePaymentAllocationRow & {
  invoice: { invoiceNumber: string };
};

/** A `payment_transactions` row (scalars only). */
export type FakePaymentTransactionRow = {
  id: string;
  facilityId: string;
  invoiceId: string | null;
  patientId: string | null;
  provider: string;
  providerReference: string;
  providerTransactionId: string | null;
  amount: number;
  currency: string;
  status: string;
  authorizationUrl: string | null;
  accessCode: string | null;
  channel: string | null;
  gatewayResponse: string | null;
  failureReason: string | null;
  paymentId: string | null;
  initiatedById: string | null;
  metadata: unknown;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
} & Record<string, unknown>;

/** A `Role` row (system or facility). */
export type FakeRoleRow = {
  id: string;
  facilityId: string | null;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

/** A `Permission` row (global catalogue). */
export type FakePermissionRow = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  category: string;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

/** A `RolePermission` mapping row. */
export type FakeRolePermissionRow = {
  id: string;
  roleId: string;
  permissionId: string;
  permissionKey: string;
  createdAt: Date;
};

/** A `UserRole` mapping row. */
export type FakeUserRoleRow = {
  id: string;
  userId: string;
  facilityId: string;
  roleId: string;
  roleKey: string;
  assignedById: string | null;
  assignedAt: Date;
};

/** A `VerificationToken` row. */
export type FakeVerificationTokenRow = {
  id: string;
  facilityId: string | null;
  userId: string | null;
  targetEmail: string | null;
  tokenDigest: string;
  purpose: string;
  expiresAt: Date;
  consumedAt: Date | null;
  metadata: unknown;
  createdAt: Date;
  createdById: string | null;
  ipAddress: string | null;
  userAgent: string | null;
};

export interface FakeState {
  users: FakeUser[];
  sessions: FakeSession[];
  memberships: FakeMembership[];
  audit: FakeAuditRow[];
  patients: FakePatientRow[];
  allergens: FakeAllergenRow[];
  clinics: FakeClinicRow[];
  resources: FakeResourceRow[];
  referralCompanies: FakeReferralCompanyRow[];
  appointments: FakeAppointmentRow[];
  drugs: FakeDrugRow[];
  drugBatches: FakeDrugBatchRow[];
  drugStockMoves: FakeDrugStockMoveRow[];
  medicalHistory: FakeMedicalHistoryRow[];
  wards: FakeWardRow[];
  beds: FakeBedRow[];
  admissions: FakeAdmissionRow[];
  encounters: FakeEncounterRow[];
  vitalReadings: FakeVitalReadingRow[];
  clinicalTasks: FakeClinicalTaskRow[];
  marEntries: FakeMarEntryRow[];
  fluidEntries: FakeFluidEntryRow[];
  specialEvents: FakeSpecialEventRow[];
  labRequests: FakeLabRequestRow[];
  labResults: FakeLabResultRow[];
  imagingRequests: FakeImagingRequestRow[];
  attachments: FakeAttachmentRow[];
  prescriptions: FakePrescriptionRow[];
  prescriptionLines: FakePrescriptionLineRow[];
  procedureRequests: FakeProcedureRequestRow[];
  procedureResources: FakeProcedureResourceRow[];
  procedureConsumables: FakeProcedureConsumableRow[];
  procedureMedications: FakeProcedureMedicationRow[];
  procedureNotes: FakeProcedureNoteRow[];
  consumableRequests: FakeConsumableRequestRow[];
  billLines: FakeBillLineRow[];
  invoices: FakeInvoiceRow[];
  claims: FakeClaimRow[];
  physiotherapySessions: FakePhysiotherapySessionRow[];
  antenatalEnrollments: FakeAntenatalEnrollmentRow[];
  medicalReports: FakeMedicalReportRow[];
  medicalReportNotes: FakeMedicalReportNoteRow[];
  referrals: FakeReferralRow[];
  departments: FakeDepartmentRow[];
  feeItems: FakeFeeItemRow[];
  inventoryItems: FakeInventoryItemRow[];
  inventoryStores: FakeInventoryStoreRow[];
  inventorySuppliers: FakeInventorySupplierRow[];
  inventoryStockLevels: FakeInventoryStockLevelRow[];
  inventoryStockMoves: FakeInventoryStockMoveRow[];
  facilities: FakeFacilityRow[];
  payments: FakePaymentRow[];
  paymentAllocations: FakePaymentAllocationRow[];
  paymentTransactions: FakePaymentTransactionRow[];
  userCategories: FakeUserCategoryRow[];
  roles: FakeRoleRow[];
  permissions: FakePermissionRow[];
  rolePermissions: FakeRolePermissionRow[];
  userRoles: FakeUserRoleRow[];
  verificationTokens: FakeVerificationTokenRow[];
}

export interface FakeSeed {
  users?: readonly FakeUser[];
  sessions?: readonly FakeSession[];
  memberships?: readonly FakeMembership[];
  patients?: readonly FakePatientRow[];
  allergens?: readonly FakeAllergenRow[];
  clinics?: readonly FakeClinicRow[];
  resources?: readonly FakeResourceRow[];
  referralCompanies?: readonly FakeReferralCompanyRow[];
  appointments?: readonly FakeAppointmentRow[];
  drugs?: readonly FakeDrugRow[];
  drugBatches?: readonly FakeDrugBatchRow[];
  drugStockMoves?: readonly FakeDrugStockMoveRow[];
  medicalHistory?: readonly FakeMedicalHistoryRow[];
  wards?: readonly FakeWardRow[];
  beds?: readonly FakeBedRow[];
  admissions?: readonly FakeAdmissionRow[];
  encounters?: readonly FakeEncounterRow[];
  vitalReadings?: readonly FakeVitalReadingRow[];
  clinicalTasks?: readonly FakeClinicalTaskRow[];
  marEntries?: readonly FakeMarEntryRow[];
  fluidEntries?: readonly FakeFluidEntryRow[];
  specialEvents?: readonly FakeSpecialEventRow[];
  labRequests?: readonly FakeLabRequestRow[];
  labResults?: readonly FakeLabResultRow[];
  imagingRequests?: readonly FakeImagingRequestRow[];
  attachments?: readonly FakeAttachmentRow[];
  prescriptions?: readonly FakePrescriptionRow[];
  prescriptionLines?: readonly FakePrescriptionLineRow[];
  procedureRequests?: readonly FakeProcedureRequestRow[];
  procedureResources?: readonly FakeProcedureResourceRow[];
  procedureConsumables?: readonly FakeProcedureConsumableRow[];
  procedureMedications?: readonly FakeProcedureMedicationRow[];
  procedureNotes?: readonly FakeProcedureNoteRow[];
  consumableRequests?: readonly FakeConsumableRequestRow[];
  billLines?: readonly FakeBillLineRow[];
  invoices?: readonly FakeInvoiceRow[];
  claims?: readonly FakeClaimRow[];
  physiotherapySessions?: readonly FakePhysiotherapySessionRow[];
  antenatalEnrollments?: readonly FakeAntenatalEnrollmentRow[];
  medicalReports?: readonly FakeMedicalReportRow[];
  medicalReportNotes?: readonly FakeMedicalReportNoteRow[];
  referrals?: readonly FakeReferralRow[];
  feeItems?: readonly FakeFeeItemRow[];
  inventoryItems?: readonly FakeInventoryItemRow[];
  inventoryStores?: readonly FakeInventoryStoreRow[];
  inventorySuppliers?: readonly FakeInventorySupplierRow[];
  inventoryStockLevels?: readonly FakeInventoryStockLevelRow[];
  inventoryStockMoves?: readonly FakeInventoryStockMoveRow[];
  facilities?: readonly FakeFacilityRow[];
  payments?: readonly FakePaymentRow[];
  paymentAllocations?: readonly FakePaymentAllocationRow[];
  paymentTransactions?: readonly FakePaymentTransactionRow[];
}

/* ---------------------------------------------------------------- factories */

export function fakeFacility(id: string, overrides: Partial<FakeSession["facility"]> = {}): FakeSession["facility"] {
  return {
    id,
    name: "Meridian General",
    slug: "meridian-general",
    timezone: "Africa/Lagos",
    currency: "NGN",
    ...overrides,
  };
}

export function fakeUser(overrides: Partial<FakeUser> = {}): FakeUser {
  return {
    id: "u-1",
    email: "alice@meridian.example",
    firstName: "Alice",
    lastName: "Adeyemi",
    title: null,
    speciality: null,
    status: "Active",
    passwordHash: "not-a-real-hash",
    passwordHistory: [],
    mfaEnabled: false,
    mustChangePassword: false,
    passwordChangedAt: null,
    passwordExpiresAt: null,
    failedLoginCount: 0,
    lockedUntil: null,
    deletedAt: null,
    roleBindings: [],
    ...overrides,
  };
}

export function fakeMembership(
  userId: string,
  facilityId: string,
  overrides: Partial<FakeMembership> = {},
): FakeMembership {
  return {
    userId,
    facilityId,
    isDefault: false,
    active: true,
    facility: { ...fakeFacility(facilityId), active: true },
    ...overrides,
  };
}

/** A live session, future-dated, belonging to `u-1` at `fac-1`. */
export function fakeSession(overrides: Partial<FakeSession> = {}): FakeSession {
  const now = new Date();
  const hour = 3_600_000;
  const facilityId = overrides.facilityId ?? "fac-1";
  return {
    id: randomUUID(),
    userId: "u-1",
    facilityId,
    refreshTokenHash: "sha256-of-a-refresh-token",
    rotatedFromId: null,
    ipAddress: "127.0.0.1",
    userAgent: "vitest",
    lastUsedAt: now,
    createdAt: now,
    expiresAt: new Date(now.getTime() + 12 * hour),
    absoluteExpiresAt: new Date(now.getTime() + 168 * hour),
    revokedAt: null,
    revokedReason: null,
    facility: fakeFacility(facilityId),
    ...overrides,
  };
}

/** The first seed patient (`EMR/16/05/0001`) as the repository reads it. */
export function fakePatient(overrides: Partial<FakePatientRow> = {}): FakePatientRow {
  return {
    id: "p-1",
    facilityId: "fac-1",
    emrId: "EMR/16/05/0001",
    firstName: "Amara",
    lastName: "Okonkwo",
    middleName: null,
    dateOfBirth: new Date("1984-03-12T00:00:00Z"),
    sex: "Female",
    phone: "+234 803 441 2287",
    email: "amara.okonkwo@email.com",
    bloodGroup: "O+",
    billingProfile: "Insurance",
    insurerName: "Zenith Health Assurance",
    policyNumber: "ZH/4471/88210",
    outstandingBalance: 148250,
    creditLimit: 0,
    registeredAt: new Date("2015-11-02T10:14:00Z"),
    lastVisitAt: new Date("2026-10-04T11:20:00Z"),
    deletedAt: null,
    createdAt: new Date("2015-11-02T10:14:00Z"),
    ...overrides,
  };
}

/** A current, unretired allergen for the patient default `p-1` at `fac-1`. */
export function fakeAllergen(patientId: string, overrides: Partial<FakeAllergenRow> = {}): FakeAllergenRow {
  return {
    id: randomUUID(),
    facilityId: "fac-1",
    patientId,
    category: "Drug",
    allergen: "Penicillin",
    reaction: "Urticaria",
    severity: "Severe",
    effectiveFrom: new Date("2016-01-18T09:30:00Z"),
    effectiveTo: null,
    enteredAt: new Date("2016-01-18T09:30:00Z"),
    retiredAt: null,
    ...overrides,
  };
}

/** The mock's first clinic — "General Outpatient", GOPD department. */
export function fakeClinic(overrides: Partial<FakeClinicRow> = {}): FakeClinicRow {
  return {
    id: "cl-1",
    facilityId: "fac-1",
    name: "General Outpatient",
    defaultDurationMinutes: 15,
    active: true,
    sortOrder: 0,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/** A bookable location, default "Consulting room 3". */
export function fakeResource(overrides: Partial<FakeResourceRow> = {}): FakeResourceRow {
  return {
    id: "res-1",
    facilityId: "fac-1",
    name: "Consulting room 3",
    kind: "Location",
    available: true,
    sortOrder: 0,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/** A referral company, default "Lakeside Medical Centre". */
export function fakeReferralCompany(overrides: Partial<FakeReferralCompanyRow> = {}): FakeReferralCompanyRow {
  return {
    id: "ref-1",
    facilityId: "fac-1",
    name: "Lakeside Medical Centre",
    contactPerson: "M. Bello",
    phone: "+234 800 000 0000",
    email: "referrals@lakeside.example",
    address: null,
    insurerCode: null,
    active: true,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/** A formulary drug, default "Lasix" — the mock's first brand. */
export function fakeDrug(overrides: Partial<FakeDrugRow> = {}): FakeDrugRow {
  return {
    id: "drug-1",
    facilityId: "fac-1",
    generic: "Furosemide",
    brand: "Lasix",
    strength: "40 mg",
    form: "tablet",
    formulary: null,
    unit: "tab",
    packSize: 1,
    unitPrice: 0,
    requiresColdChain: false,
    controlled: false,
    active: true,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/** A stock batch of `drug-1`, expiring 2018-04-30 with 240 units on hand. */
export function fakeDrugBatch(overrides: Partial<FakeDrugBatchRow> = {}): FakeDrugBatchRow {
  return {
    id: "batch-1",
    facilityId: "fac-1",
    drugId: "drug-1",
    batchNo: "FX-4471",
    expiryDate: new Date("2018-04-30T00:00:00Z"),
    stock: 240,
    reserved: 0,
    unitPrice: 0,
    supplier: null,
    receivedAt: new Date("2016-01-01T00:00:00Z"),
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/** A current medical-history entry for `p-1` (`MH-01`-style, `effectiveTo` null). */
export function fakeMedicalHistoryEntry(overrides: Partial<FakeMedicalHistoryRow> = {}): FakeMedicalHistoryRow {
  return {
    id: "mh-1",
    facilityId: "fac-1",
    patientId: "p-1",
    condition: "Type 2 diabetes mellitus",
    since: "2012-06-10",
    status: "Chronic",
    notes: "Poorly controlled on oral hypoglycaemics.",
    effectiveFrom: new Date("2012-06-10T10:00:00Z"),
    effectiveTo: null,
    recordedAt: new Date("2012-06-10T10:00:00Z"),
    enteredById: null,
    retiredAt: null,
    retireReason: null,
    ...overrides,
  };
}

/** The mock's first ward — "Male Medical Ward" (`MW`), the board's top group. */
export function fakeWard(overrides: Partial<FakeWardRow> = {}): FakeWardRow {
  return {
    id: "w-1",
    facilityId: "fac-1",
    name: "Male Medical Ward",
    code: "MW",
    clinicId: null,
    consultantId: null,
    dailyCharge: 0,
    active: true,
    sortOrder: 0,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/** A live bed in ward `w-1`, label "MW-01", currently Available. */
export function fakeBed(overrides: Partial<FakeBedRow> = {}): FakeBedRow {
  return {
    id: "bed-1",
    facilityId: "fac-1",
    wardId: "w-1",
    label: "MW-01",
    status: "Available",
    reservedForPatientId: null,
    reservedUntil: null,
    dailyCharge: 0,
    active: true,
    sortOrder: 0,
    notes: null,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...overrides,
  };
}

/**
 * The mock's first admission (`ADM/16/05/0201`): admitted, no bed assigned yet,
 * so the wire derives `inbound: true` from `admittedAt` set + `bedId` null.
 * `admittedAt` tracks `requestedAt` unless a test says otherwise — and an
 * explicit `admittedAt: null` in `overrides` still wins, which is how a row
 * that has been requested but not yet admitted is seeded.
 */
export function fakeAdmission(overrides: Partial<FakeAdmissionRow> = {}): FakeAdmissionRow {
  const requestedAt = overrides.requestedAt ?? new Date("2016-05-04T08:55:00Z");
  return {
    id: "adm-1",
    facilityId: "fac-1",
    admissionId: "ADM/16/05/0201",
    patientId: "p-1",
    wardId: null,
    bedId: null,
    consultantId: "u-2",
    referringDoctorName: null,
    admittingDoctorId: null,
    diagnosis: null,
    requestedAt,
    admittedAt: requestedAt,
    bedChargeStartsAt: null,
    expectedDischargeAt: null,
    dischargeType: null,
    dischargedAt: null,
    dischargeFormCompletedAt: null,
    dischargeSummary: null,
    dischargedToFacilityName: null,
    accruedBedCharges: 0,
    lastBedChargeAt: null,
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  };
}

/**
 * A `Confirmed`, non-cancelled appointment for patient `p-1` at `fac-1`, booked
 * into clinic `cl-1` / room `res-1` with clinician `u-2`. `endsAt` is derived
 * from `startsAt` + `durationMinutes` unless both are overridden.
 */
export function fakeAppointment(overrides: Partial<FakeAppointmentRow> = {}): FakeAppointmentRow {
  const startsAt = overrides.startsAt ?? new Date("2016-05-04T08:00:00Z");
  const durationMinutes = overrides.durationMinutes ?? 20;
  return {
    id: "a-1",
    facilityId: "fac-1",
    appointmentId: "APT/16/05/0101",
    patientId: "p-1",
    clinicId: "cl-1",
    clinicianId: "u-2",
    roomResourceId: "res-1",
    department: "GOPD",
    appointmentType: "Follow up visit",
    state: "Confirmed",
    startsAt,
    endsAt: new Date(startsAt.getTime() + durationMinutes * 60_000),
    durationMinutes,
    walkIn: false,
    referredBy: null,
    referralCompanyId: null,
    checkedIn: true,
    checkedInAt: null,
    cancelledAt: null,
    cancelReason: null,
    notes: null,
    createdAt: startsAt,
    updatedAt: startsAt,
    ...overrides,
  };
}

/**
 * A `Checked in` encounter for patient `p-1` at `fac-1`, chart at step 7 —
 * the mock's first row (`ENC/16/05/0041`).
 */
export function fakeEncounter(overrides: Partial<FakeEncounterRow> = {}): FakeEncounterRow {
  const scheduledAt = overrides.scheduledAt ?? new Date("2016-05-04T08:00:00Z");
  return {
    id: "enc-1",
    facilityId: "fac-1",
    encounterId: "ENC/16/05/0041",
    patientId: "p-1",
    clinicId: "cl-1",
    clinicianId: "u-2",
    appointmentId: null,
    encounterType: "Follow up visit",
    state: "Checked in",
    scheduledAt,
    startedAt: null,
    concludedAt: null,
    currentStep: 7,
    signedOff: false,
    signedOffAt: null,
    signedOffById: null,
    primaryDiagnosis: null,
    diagnosisCodes: [],
    referredTo: null,
    referredSpecialisation: null,
    referringFacilityName: null,
    disposition: null,
    summary: null,
    createdAt: scheduledAt,
    updatedAt: scheduledAt,
    ...overrides,
  };
}

/**
 * The mock's first observation (the `VR-01` values): a stable vitals set that
 * scores **EWS 4 — Medium risk** through `domain/ews.ts`, so a default row
 * exercises the derivation rather than hiding it at zero. `recordedAt` is
 * factored out so an ordering test can override the time alone.
 */
export function fakeVitalReading(overrides: Partial<FakeVitalReadingRow> = {}): FakeVitalReadingRow {
  const recordedAt = overrides.recordedAt ?? new Date("2016-05-04T09:30:00Z");
  return {
    id: "vr-1",
    facilityId: "fac-1",
    patientId: "p-1",
    admissionId: null,
    recordedAt,
    recordedById: "u-2",
    recordedByName: "N. Eze",
    respiratoryRate: 22,
    oxygenSaturation: 94,
    temperature: 37.4,
    systolic: 128,
    diastolic: 84,
    pulse: 96,
    avpu: "A",
    painScore: null,
    bloodGlucose: null,
    criticalFlag: false,
    notes: null,
    amendedFromId: null,
    voidedAt: null,
    voidReason: null,
    createdAt: recordedAt,
    ...overrides,
  };
}

/** The mock's first task (`CT-01`): Blood pressure, due, one result logged. */
export function fakeClinicalTask(overrides: Partial<FakeClinicalTaskRow> = {}): FakeClinicalTaskRow {
  const startsAt = overrides.startsAt ?? new Date("2016-05-04T08:00:00Z");
  return {
    id: "ct-1",
    facilityId: "fac-1",
    patientId: "p-1",
    admissionId: null,
    category: "Blood pressure",
    taskCount: 6,
    interval: "4 hourly",
    intervalMinutes: 240,
    startsAt,
    completedCount: 2,
    lastReading: "128/84",
    lastCompletedAt: null,
    status: "Due",
    dueTimes: [],
    assignedToId: null,
    completedById: null,
    completedAt: null,
    notes: null,
    createdAt: startsAt,
    updatedAt: startsAt,
    ...overrides,
  };
}

/** The mock's first MAR row (`MAR-01`): administered, dose recorded. */
export function fakeMarEntry(overrides: Partial<FakeMarEntryRow> = {}): FakeMarEntryRow {
  const dueAt = overrides.dueAt ?? new Date("2016-05-04T09:00:00Z");
  return {
    id: "mar-1",
    facilityId: "fac-1",
    patientId: "p-1",
    admissionId: null,
    prescriptionId: null,
    prescriptionLineId: null,
    drug: "Furosemide",
    strength: "40 mg",
    frequency: "12 hourly",
    route: "IV",
    dueAt,
    status: "Due",
    doseGiven: null,
    administeredAt: null,
    administeredById: null,
    notAdministeredReason: null,
    comment: null,
    prn: false,
    timesGiven: 0,
    createdAt: dueAt,
    updatedAt: dueAt,
    ...overrides,
  };
}

/** The mock's first balance entry (`FE-01`): 500 ml IV in, early morning. */
export function fakeFluidEntry(overrides: Partial<FakeFluidEntryRow> = {}): FakeFluidEntryRow {
  const recordedAt = overrides.recordedAt ?? new Date("2016-05-04T07:30:00Z");
  return {
    id: "fe-1",
    facilityId: "fac-1",
    patientId: "p-1",
    admissionId: null,
    direction: "Input",
    route: "IV",
    volumeMl: 500,
    recordedAt,
    recordedById: "u-2",
    recordedByName: "N. Eze",
    fluidType: null,
    notes: null,
    createdAt: recordedAt,
    ...overrides,
  };
}

/**
 * The mock's first event (`SE-01`): a patient-level falls assessment. Override
 * `patientId: null` (and set `wardId`) for a ward-level event.
 */
export function fakeSpecialEvent(overrides: Partial<FakeSpecialEventRow> = {}): FakeSpecialEventRow {
  const at = overrides.at ?? new Date("2016-05-04T06:20:00Z");
  return {
    id: "se-1",
    facilityId: "fac-1",
    patientId: "p-1",
    admissionId: null,
    wardId: null,
    title: "Falls risk assessment",
    details: "High falls risk. Bed rails raised, call bell within reach, attendant requested.",
    at,
    recordedById: "u-2",
    recordedByName: "N. Eze",
    actionTaken: null,
    resolvedAt: null,
    createdAt: at,
    ...overrides,
  };
}

/**
 * The mock's first lab request (`LAB/16/05/0301`): a panel member, urgent,
 * specimen collected, awaiting approval. `specimenTakenById` points at
 * `u-3` — a taker that is **not** seeded by default, so a bare row
 * exercises the raw-id fallback until a test seeds the `users` row.
 */
export function fakeLabRequest(overrides: Partial<FakeLabRequestRow> = {}): FakeLabRequestRow {
  const requestedAt = overrides.requestedAt ?? new Date("2016-05-04T09:34:00Z");
  return {
    id: "lr-1",
    facilityId: "fac-1",
    patientId: "p-1",
    labRequestId: "LAB/16/05/0301",
    clinicId: null,
    encounterId: null,
    orderedById: null,
    testId: null,
    panelId: null,
    testName: "Fasting blood sugar",
    panelName: "Diabetes panel",
    businessUnit: "Central Laboratory",
    orderedVia: "Chart/SOAP",
    requestedAt,
    state: "Awaiting approval",
    priority: "Urgent",
    clinicalNotes: null,
    specimenTakenAt: new Date("2016-05-04T09:41:00Z"),
    specimenTakenById: "u-3",
    specimenReceivedAt: new Date("2016-05-04T09:50:00Z"),
    resultFilledAt: null,
    resultFilledById: null,
    approvedAt: null,
    approvedById: null,
    rejectedAt: null,
    rejectedReason: null,
    cancelledAt: null,
    cancelReason: null,
    hasCriticalResult: false,
    billLineId: null,
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  };
}

/**
 * The mock's first result line (`11.4 mmol/L`, Abnormal High): a numeric
 * analyte stored in `valueNumeric`, so the default row exercises the
 * numeric-to-string mapping. Override with `valueText` for a textual result.
 */
export function fakeLabResult(overrides: Partial<FakeLabResultRow> = {}): FakeLabResultRow {
  const createdAt = overrides.createdAt ?? new Date("2016-05-04T09:45:00Z");
  return {
    id: "lres-1",
    facilityId: "fac-1",
    labRequestId: "lr-1",
    testId: null,
    test: "Fasting blood sugar",
    valueNumeric: 11.4,
    valueText: null,
    unit: "mmol/L",
    referenceRange: "3.9 – 5.5",
    refLow: null,
    refHigh: null,
    flag: "Abnormal High",
    isCritical: false,
    criticalAcknowledgedAt: null,
    criticalAcknowledgedById: null,
    performedAt: null,
    performedById: null,
    notes: null,
    voidedAt: null,
    voidReason: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

/**
 * The mock's first imaging request (`SC16/05/04/0003`): a chest X-ray,
 * captured, with no report yet. No attachments by default — the mock's seeds
 * never set them either; push a `fakeAttachment` and list its id in
 * `attachmentIds` to exercise the m2m.
 */
export function fakeImagingRequest(overrides: Partial<FakeImagingRequestRow> = {}): FakeImagingRequestRow {
  const requestedAt = overrides.requestedAt ?? new Date("2016-05-04T09:02:00Z");
  return {
    id: "ir-1",
    facilityId: "fac-1",
    patientId: "p-1",
    imagingRequestId: "SC16/05/04/0003",
    clinicId: null,
    encounterId: null,
    investigationId: null,
    requestedById: null,
    investigation: "Chest X-ray",
    businessUnit: "Radiology",
    orderedVia: "Chart/SOAP",
    requestedAt,
    state: "Captured",
    clinicalNotes: null,
    bookedResourceId: null,
    scheduledAt: null,
    capturedAt: new Date("2016-05-04T09:45:00Z"),
    reportedAt: null,
    reportedById: null,
    reportNotes: null,
    approvedAt: null,
    approvedById: null,
    rejectedAt: null,
    rejectedReason: null,
    cancelledAt: null,
    cancelReason: null,
    billLineId: null,
    attachmentIds: [],
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  };
}

/**
 * A stored study file. `scanStatus` defaults to `"pending"` — the schema's
 * own default — so nothing silently reads as cleared.
 */
export function fakeAttachment(overrides: Partial<FakeAttachmentRow> = {}): FakeAttachmentRow {
  const createdAt = overrides.createdAt ?? new Date("2016-05-04T09:46:00Z");
  return {
    id: "att-1",
    facilityId: "fac-1",
    patientId: "p-1",
    uploadedById: "u-2",
    ownerType: "imaging_request",
    ownerId: "ir-1",
    title: "Chest X-ray — PA view",
    category: "Imaging",
    fileName: "chest-xray-pa.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 248_113,
    driver: "local",
    bucket: null,
    key: "fac-1/imaging/ir-1/chest-xray-pa.jpg",
    checksum: "sha256:0f9c8a7d6e5b4c3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a",
    scanStatus: "pending",
    scanDetail: null,
    createdAt,
    updatedAt: createdAt,
    deletedAt: null,
    ...overrides,
  };
}

/**
 * The mock's first prescription (`RX/16/05/0401`): open, written through the
 * Chart/SOAP, no formulary, no substitution, no cost. Add lines with
 * `fakePrescriptionLine()` and list their `prescriptionId` as this row's UUID.
 */
export function fakePrescription(overrides: Partial<FakePrescriptionRow> = {}): FakePrescriptionRow {
  const writtenAt = overrides.writtenAt ?? new Date("2016-05-04T09:18:00Z");
  return {
    id: "rx-1",
    facilityId: "fac-1",
    prescriptionId: "RX/16/05/0401",
    patientId: "p-1",
    clinicId: null,
    encounterId: null,
    prescribedById: null,
    businessUnit: "Main Pharmacy",
    formulary: null,
    writtenAt,
    writtenVia: "Encounter Chart/SOAP",
    state: "Open",
    origin: "Internal",
    allergyAlert: null,
    allergyAlertAcknowledgedAt: null,
    substitutionFrom: null,
    substitutionTo: null,
    substitutionReason: null,
    substitutedAt: null,
    dispensedAt: null,
    dispensedById: null,
    cost: null,
    outstandingBill: null,
    billLineId: null,
    cancelledAt: null,
    cancelReason: null,
    notes: null,
    createdAt: writtenAt,
    updatedAt: writtenAt,
    ...overrides,
  };
}

/**
 * The mock's first prescription line (`Furosemide 40 mg`): `prescriptionId`
 * points at the parent's row UUID (`rx-1` by default), because the fake joins
 * lines to the parent by that column exactly as the schema's FK does.
 */
export function fakePrescriptionLine(overrides: Partial<FakePrescriptionLineRow> = {}): FakePrescriptionLineRow {
  return {
    id: "pl-1",
    facilityId: "fac-1",
    prescriptionId: "rx-1",
    drugId: null,
    generic: "Furosemide",
    brand: "Lasix",
    strength: "40 mg",
    frequency: "12 hourly",
    dose: "40 mg",
    durationDays: 5,
    quantity: 1,
    refillable: false,
    note: null,
    sortOrder: 0,
    createdAt: new Date("2016-05-04T09:18:00Z"),
    ...overrides,
  };
}

/**
 * The mock's first procedure (`RQ16/05/0112`): open, ordered via the Procedure
 * module, bill later. Add children with the `fakeProcedure*` factories, each
 * pointing its `procedureId` at this row's UUID (`pr-1` by default) the way the
 * schema's FK does.
 */
export function fakeProcedureRequest(overrides: Partial<FakeProcedureRequestRow> = {}): FakeProcedureRequestRow {
  const requestedAt = overrides.requestedAt ?? new Date("2016-05-04T11:00:00Z");
  return {
    id: "pr-1",
    facilityId: "fac-1",
    procedureId: "RQ16/05/0112",
    patientId: "p-1",
    clinicId: null,
    encounterId: null,
    procedureTypeId: null,
    requestedById: null,
    location: "Operating Theatre 2",
    businessUnit: "Surgery",
    category: "Major / surgical",
    procedureName: "Laparoscopic cholecystectomy",
    primaryDiagnosis: "Acute cholecystitis",
    requestNote: null,
    referredBy: null,
    status: "Open",
    billing: "Bill Later",
    orderedVia: "Procedure module",
    requestedAt,
    scheduledAt: null,
    startedAt: null,
    startedById: null,
    concludedAt: null,
    concludedById: null,
    cancelledAt: null,
    cancelReason: null,
    billLineId: null,
    attachmentIds: [],
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  };
}

/** A theatre-team member: `role` + `staffName`, pointed at the parent's UUID. */
export function fakeProcedureResource(overrides: Partial<FakeProcedureResourceRow> = {}): FakeProcedureResourceRow {
  return {
    id: "pres-1",
    facilityId: "fac-1",
    procedureId: "pr-1",
    role: "Surgeon",
    staffName: "Dr. T. Abubakar",
    staffId: null,
    createdAt: new Date("2016-05-04T11:00:00Z"),
    ...overrides,
  };
}

/** A consumable line (`item` / `quantity`) on a procedure request. */
export function fakeProcedureConsumable(overrides: Partial<FakeProcedureConsumableRow> = {}): FakeProcedureConsumableRow {
  return {
    id: "pc-1",
    facilityId: "fac-1",
    procedureId: "pr-1",
    item: "Surgicel",
    quantity: 4,
    unit: null,
    consumableRequestId: null,
    createdAt: new Date("2016-05-04T11:00:00Z"),
    ...overrides,
  };
}

/**
 * A `procedure_medications` row. The wire composes `drug` / `dose` / `route`
 * into one display string, so the default mirrors the mock's
 * `"Cefuroxime 1.5 g IV"`.
 */
export function fakeProcedureMedication(overrides: Partial<FakeProcedureMedicationRow> = {}): FakeProcedureMedicationRow {
  return {
    id: "pm-1",
    facilityId: "fac-1",
    procedureId: "pr-1",
    drug: "Cefuroxime",
    dose: "1.5 g",
    route: "IV",
    createdAt: new Date("2016-05-04T11:00:00Z"),
    ...overrides,
  };
}

/** A `procedure_notes` row — the wire exposes its row UUID as `note.id`. */
export function fakeProcedureNote(overrides: Partial<FakeProcedureNoteRow> = {}): FakeProcedureNoteRow {
  const at = overrides.at ?? new Date("2016-05-04T18:30:00Z");
  return {
    id: "pn-1",
    facilityId: "fac-1",
    procedureId: "pr-1",
    noteType: "Pre-procedure",
    specialty: "Surgeon",
    body: "Consent obtained and signed. Nil by mouth since 22:00.",
    at,
    authoredById: null,
    createdAt: at,
    ...overrides,
  };
}

/**
 * The mock's first consumable request (`NDC/16/05/0701`): open, not on a combo,
 * no quantity / batch / cancel reason yet.
 */
export function fakeConsumableRequest(overrides: Partial<FakeConsumableRequestRow> = {}): FakeConsumableRequestRow {
  const requestedAt = overrides.requestedAt ?? new Date("2016-05-04T08:35:00Z");
  return {
    id: "cr-1",
    facilityId: "fac-1",
    consumableRequestId: "NDC/16/05/0701",
    patientId: "p-1",
    clinicId: null,
    requestedById: null,
    item: "Sterile gauze 10 x 10 cm",
    onCombo: false,
    businessUnit: "Accident and Emergency",
    state: "Open",
    quantity: null,
    batch: null,
    requestedAt,
    filledAt: null,
    completedAt: null,
    cancelledAt: null,
    cancelReason: null,
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  };
}

/**
 * A loose `bill_lines` row for the default patient `p-1` at `fac-1`: an
 * unbilled lab charge, not voided, in the "Unbilled" tab.
 */
/** A `fee_items` row at `fac-1` — the default consultation fee. */
export function fakeFeeItem(overrides: Partial<FakeFeeItemRow> = {}): FakeFeeItemRow {
  const at = overrides.createdAt ?? new Date("2016-05-01T09:00:00Z");
  return {
    id: "fee-1",
    facilityId: "fac-1",
    code: "CONSULT",
    name: "General consultation",
    category: "Procedure",
    groupName: "Consultations",
    unitPrice: 5000,
    active: true,
    sortOrder: 0,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function fakeInventoryItem(overrides: Partial<FakeInventoryItemRow> = {}): FakeInventoryItemRow {
  const at = overrides.createdAt ?? new Date("2016-05-01T09:00:00Z");
  return {
    id: "inv-item-1",
    facilityId: "fac-1",
    code: "GLOVE-M",
    name: "Examination gloves (M)",
    category: "Consumable",
    unit: "Box",
    unitCost: 4500,
    reorderLevel: 10,
    active: true,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function fakeInventoryStore(overrides: Partial<FakeInventoryStoreRow> = {}): FakeInventoryStoreRow {
  const at = overrides.createdAt ?? new Date("2016-05-01T09:00:00Z");
  return {
    id: "inv-store-1",
    facilityId: "fac-1",
    code: "MAIN",
    name: "Main store",
    location: "Ground floor",
    active: true,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function fakeInventorySupplier(
  overrides: Partial<FakeInventorySupplierRow> = {},
): FakeInventorySupplierRow {
  const at = overrides.createdAt ?? new Date("2016-05-01T09:00:00Z");
  return {
    id: "inv-sup-1",
    facilityId: "fac-1",
    code: "MEDSUP",
    name: "MedSupply Ltd",
    phone: "+2348000000000",
    email: "sales@medsupply.example",
    address: "12 Marina Road, Lagos",
    active: true,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function fakeInventoryStockLevel(
  overrides: Partial<FakeInventoryStockLevelRow> = {},
): FakeInventoryStockLevelRow {
  return {
    id: "inv-level-1",
    facilityId: "fac-1",
    itemId: "inv-item-1",
    storeId: "inv-store-1",
    quantity: 24,
    updatedAt: new Date("2016-05-04T08:14:00Z"),
    ...overrides,
  };
}

export function fakeInventoryStockMove(
  overrides: Partial<FakeInventoryStockMoveRow> = {},
): FakeInventoryStockMoveRow {
  const at = overrides.createdAt ?? new Date("2016-05-04T08:14:00Z");
  return {
    id: "inv-move-1",
    facilityId: "fac-1",
    itemId: "inv-item-1",
    storeId: "inv-store-1",
    reason: "Receipt",
    quantity: 24,
    balanceAfter: 24,
    referenceType: null,
    referenceId: null,
    performedById: null,
    notes: null,
    occurredAt: at,
    createdAt: at,
    ...overrides,
  };
}

/** A `facilities` row (global). `settings` defaults to a Paystack/test gateway. */
export function fakeFacilityRow(overrides: Partial<FakeFacilityRow> = {}): FakeFacilityRow {
  const at = overrides.createdAt ?? new Date("2016-01-01T00:00:00Z");
  return {
    id: "fac-1",
    name: "Meridian General",
    slug: "meridian-general",
    timezone: "Africa/Lagos",
    currency: "NGN",
    active: true,
    settings: { payments: { activeProvider: "Paystack", mode: "test" } },
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

/** A `payments` row for invoice `inv-1` / patient `p-1` at `fac-1`. */
export function fakePayment(overrides: Partial<FakePaymentRow> = {}): FakePaymentRow {
  return {
    id: "pay-1",
    facilityId: "fac-1",
    invoiceId: "inv-1",
    patientId: "p-1",
    amount: 50000,
    method: "Cash",
    reference: null,
    receivedById: "u-1",
    receivedAt: new Date("2016-05-04T11:00:00Z"),
    reversedAt: null,
    createdAt: new Date("2016-05-04T11:00:00Z"),
    ...overrides,
  };
}

export function fakePaymentAllocation(
  overrides: Partial<FakePaymentAllocationRow> = {},
): FakePaymentAllocationRow {
  return {
    id: "payment-allocation-1",
    facilityId: "fac-1",
    paymentId: "pay-1",
    invoiceId: "inv-1",
    amount: 50000,
    createdAt: new Date("2016-05-04T11:00:00Z"),
    ...overrides,
  };
}

/** An initiated Paystack `payment_transactions` row for invoice `inv-1`. */
export function fakePaymentTransaction(
  overrides: Partial<FakePaymentTransactionRow> = {},
): FakePaymentTransactionRow {
  const at = overrides.createdAt ?? new Date("2016-05-04T11:00:00Z");
  return {
    id: "ptx-1",
    facilityId: "fac-1",
    invoiceId: "inv-1",
    patientId: "p-1",
    provider: "Paystack",
    providerReference: "fac-1_01HZTEST",
    providerTransactionId: null,
    amount: 50000,
    currency: "NGN",
    status: "Initiated",
    authorizationUrl: "https://checkout.paystack.com/abc123",
    accessCode: "abc123",
    channel: null,
    gatewayResponse: null,
    failureReason: null,
    paymentId: null,
    initiatedById: "u-1",
    metadata: null,
    paidAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function fakeBillLine(overrides: Partial<FakeBillLineRow> = {}): FakeBillLineRow {
  const orderedAt = overrides.orderedAt ?? new Date("2016-05-04T08:14:00Z");
  return {
    id: "bl-1",
    facilityId: "fac-1",
    patientId: "p-1",
    encounterId: null,
    admissionId: null,
    clinicId: null,
    category: "Lab",
    serviceCentre: "Central Laboratory",
    description: "Urine microscopy",
    quantity: 1,
    unitPrice: 8500,
    discount: 0,
    amount: 8500,
    orderedAt,
    billed: false,
    billedAt: null,
    invoiceId: null,
    claimId: null,
    sourceType: null,
    sourceId: null,
    tab: "Unbilled",
    voidedAt: null,
    voidReason: null,
    createdAt: orderedAt,
    updatedAt: orderedAt,
    ...overrides,
  };
}

/** An `invoices` row for the patient default `p-1` at `fac-1`, unpaid. */
export function fakeInvoice(overrides: Partial<FakeInvoiceRow> = {}): FakeInvoiceRow {
  const issuedAt = overrides.issuedAt ?? new Date("2016-05-04T10:00:00Z");
  return {
    id: "inv-1",
    facilityId: "fac-1",
    invoiceNumber: "INV-2016-0001",
    patientId: "p-1",
    billingProfile: "Insurance",
    insurerName: "Zenith Health Assurance",
    policyNumber: "ZH/4471/88210",
    paCode: null,
    subtotal: 148250,
    discount: 0,
    vat: 0,
    total: 148250,
    amountPaid: 0,
    balance: 148250,
    issuedAt,
    voidedAt: null,
    voidReason: null,
    createdAt: issuedAt,
    updatedAt: issuedAt,
    ...overrides,
  };
}

/**
 * A `claims` row for the patient default `p-1` at `fac-1` — open, one line,
 * no PA code and no payment yet. Mirrors the mock's `CLM/16/05/0502` shape but
 * with the seed patient's insurer.
 */
export function fakeClaim(overrides: Partial<FakeClaimRow> = {}): FakeClaimRow {
  const raisedAt = overrides.raisedAt ?? new Date("2016-05-04T08:40:00Z");
  return {
    id: "clm-1",
    facilityId: "fac-1",
    claimId: "CLM/16/05/0501",
    patientId: "p-1",
    invoiceId: null,
    insurerName: "Zenith Health Assurance",
    insurerCode: "ZH",
    policyNumber: "ZH/4471/88210",
    paCode: null,
    amount: 148250,
    approvedAmount: null,
    state: "Draft",
    lineCount: 4,
    raisedAt,
    submittedAt: null,
    paidAt: null,
    rejectedAt: null,
    rejectedReason: null,
    responseDueAt: null,
    notes: null,
    createdAt: raisedAt,
    updatedAt: raisedAt,
    ...overrides,
  };
}

/**
 * The mock's first physiotherapy registration (`PT/16/05/0001`): six sessions
 * available, a post-operative knee note. `therapistId` is unset by default.
 */
export function fakePhysiotherapySession(
  overrides: Partial<FakePhysiotherapySessionRow> = {},
): FakePhysiotherapySessionRow {
  const bookedAt = overrides.bookedAt ?? new Date("2016-05-04T13:00:00Z");
  return {
    id: "phy-1",
    facilityId: "fac-1",
    physiotherapyId: "PT/16/05/0001",
    patientId: "p-1",
    therapistId: null,
    bookedAt,
    sessionsAvailable: 6,
    sessionsUsed: 0,
    sessionNotes: [],
    dischargedAt: null,
    outcome: null,
    notes: "Post-operative knee ROM. Continue active quadriceps strengthening.",
    createdAt: bookedAt,
    updatedAt: bookedAt,
    ...overrides,
  };
}

/**
 * The mock's first antenatal enrollment (`EMR/16/05/0009`, Adaeze Nwankwo):
 * routine, a scan-sourced LMP of `2015-11-06` and EDD `2016-08-13`.
 */
export function fakeAntenatalEnrollment(
  overrides: Partial<FakeAntenatalEnrollmentRow> = {},
): FakeAntenatalEnrollmentRow {
  const bookedAt = overrides.bookedAt ?? new Date("2016-05-02T11:30:00Z");
  return {
    id: "anc-1",
    facilityId: "fac-1",
    patientId: "p-1",
    bookedAt,
    reason: "Routine",
    complicationNote: null,
    obstetricianId: null,
    obstetricianName: "Dr. F. Lawal",
    lmp: new Date("2015-11-06T00:00:00Z"),
    lmpSource: "Scan",
    edd: new Date("2016-08-13T00:00:00Z"),
    fatherName: "Chidi Nwankwo",
    fatherPhone: "+234 803 226 1187",
    fatherBloodGroup: "O+",
    gravida: 2,
    para: 1,
    miscarriages: null,
    packagePlan: "Standard ANC package",
    visits: [],
    outcomeRecorded: false,
    outcome: null,
    outcomeAt: null,
    createdAt: bookedAt,
    updatedAt: bookedAt,
    ...overrides,
  };
}

/**
 * The mock's first medical-report note (`MRN-1`): the accreditation note on the
 * approved `MR/16/05/0602` report. The wire exposes the row UUID, not `MRN-1`.
 */
export function fakeMedicalReportNote(
  overrides: Partial<FakeMedicalReportNoteRow> = {},
): FakeMedicalReportNoteRow {
  const at = overrides.at ?? new Date("2016-05-02T14:30:00Z");
  return {
    id: "mrn-1",
    facilityId: "fac-1",
    /** FK to the **row UUID** of `medical_reports`, not its business id. */
    reportId: "mr-1",
    body: "Patient has established chronic kidney disease, stage 4. Unable to resume previous occupation.",
    at,
    authoredById: null,
    createdAt: at,
    ...overrides,
  };
}

/**
 * The mock's first medical report (`MR/16/05/0601`): open, occupational health,
 * referred by Lakeside's HR. Add notes with `fakeMedicalReportNote`, pointing
 * `reportId` at this row's UUID (`mr-1` by default).
 */
export function fakeMedicalReport(overrides: Partial<FakeMedicalReportRow> = {}): FakeMedicalReportRow {
  const requestedAt = overrides.requestedAt ?? new Date("2016-05-03T10:00:00Z");
  return {
    id: "mr-1",
    facilityId: "fac-1",
    reportId: "MR/16/05/0601",
    patientId: "p-1",
    clinicId: null,
    requestedById: null,
    businessCentre: "Occupational Health",
    medicalExam: "Pre-employment medical examination",
    requestNote: "Employment clearance requested by employer",
    referredBy: "Human Resources, Lakeside",
    referralCompanyId: null,
    state: "Open",
    requestedAt,
    approvedAt: null,
    approvedById: null,
    cancelledAt: null,
    cancelReason: null,
    releasedAt: null,
    billLineId: null,
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  };
}

/**
 * The mock's first referral (`RF-01`): Lakeside referrer, forty-eight hour
 * response window. There is no business-id column — the wire's `id` is this
 * row's UUID; `RF-01` was only a mock placeholder.
 */
export function fakeReferral(overrides: Partial<FakeReferralRow> = {}): FakeReferralRow {
  const createdAt = overrides.createdAt ?? new Date("2016-04-30T09:00:00Z");
  return {
    id: "ref-1",
    facilityId: "fac-1",
    companyId: "ref-1",
    patientId: null,
    referrerName: "Dr. B. Adeyemi",
    phone: "+234 1 448 2200",
    reason: null,
    responseDueAt: new Date("2016-05-02T09:00:00Z"),
    respondedAt: null,
    responseNotes: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

/* --------------------------------------------------------------- matching */

type Row = Record<string, unknown>;

function asTime(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return typeof value === "number" ? value : null;
}

function equalValues(a: unknown, b: unknown): boolean {
  if (a instanceof Date && typeof b === "string") return a.toISOString() === b;
  if (b instanceof Date && typeof a === "string") return b.toISOString() === a;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

/**
 * Ordering for `gt/gte/lt/lte`: dates and timestamps via `asTime`, everything
 * else by string comparison. Prisma sorts text columns this way, so a keyset
 * tiebreaker on `id` (a UUID) legitimately builds `{ id: { gt: cursorId } }` —
 * the fake must answer `gt` on a UUID, not assume every ordering is a timestamp.
 */
function compareOrdered(a: unknown, b: unknown): number | null {
  const at = asTime(a);
  const bt = asTime(b);
  if (at !== null && bt !== null) return at - bt;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

/** Prisma's substring test, honouring the sibling `mode: "insensitive"`. */
function stringContains(actual: unknown, operand: unknown, mode?: unknown): boolean {
  if (typeof actual !== "string" || typeof operand !== "string") return false;
  const subject = mode === "insensitive" ? actual.toLowerCase() : actual;
  const needle = mode === "insensitive" ? operand.toLowerCase() : operand;
  return subject.includes(needle);
}

function matchesOperator(actual: unknown, operator: string, operand: unknown, mode?: unknown): boolean {
  switch (operator) {
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const cmp = compareOrdered(actual, operand);
      if (cmp === null) return false;
      return (
        operator === "gt" ? cmp > 0 :
        operator === "gte" ? cmp >= 0 :
        operator === "lt" ? cmp < 0 :
        cmp <= 0
      );
    }
    case "not":
      return !equalValues(actual, operand);
    case "in":
      return Array.isArray(operand) && operand.some((candidate) => equalValues(actual, candidate));
    case "contains":
      // The patient-search candidate query (`{ emrId: { contains: q, mode: "insensitive" } }`).
      return stringContains(actual, operand, mode);
    default:
      throw new Error(`fake-db: unsupported where operator "${operator}"`);
  }
}

/** Prisma's `where` grammar, including the `AND`/`OR` a keyset cursor builds and
 * the `contains` / `mode` pair the patient-search candidate query uses. */
const OPERATOR_KEYS = new Set(["gt", "gte", "lt", "lte", "not", "in", "contains"]);

function matchesWhere(row: Row, where: Row): boolean {
  for (const [key, value] of Object.entries(where)) {
    if (key === "AND") {
      const clauses = Array.isArray(value) ? value : [value];
      if (!clauses.every((clause) => matchesWhere(row, clause as Row))) return false;
      continue;
    }
    if (key === "OR") {
      if (!Array.isArray(value) || !value.some((clause) => matchesWhere(row, clause as Row))) return false;
      continue;
    }
    const actual = row[key];
    if (value !== null && typeof value === "object" && !(value instanceof Date)) {
      const inner = value as Row;
      // `mode` ("insensitive") is a sibling modifier, not an operator — peel it
      // off before the operator test so `{ contains: q, mode: "insensitive" }`
      // still lands in the operator branch.
      const mode = inner.mode;
      const keys = Object.keys(inner).filter((k) => k !== "mode");
      if (keys.length > 0 && keys.every((k) => OPERATOR_KEYS.has(k))) {
        for (const [op, operand] of Object.entries(inner)) {
          if (op === "mode") continue;
          if (!matchesOperator(actual, op, operand, mode)) return false;
        }
      } else {
        // A nested relation condition (`{ patient: { emrId } }`): the row's
        // field must itself be an object satisfying the sub-where. `AND`/`OR`
        // inside the sub-where are handled by the recursive call.
        if (actual === null || typeof actual !== "object") return false;
        if (!matchesWhere(actual as Row, inner)) return false;
      }
    } else if (!equalValues(actual, value)) {
      return false;
    }
  }
  return true;
}

function compareValues(a: unknown, b: unknown): number {
  if (a instanceof Date || b instanceof Date) {
    const at = asTime(a);
    const bt = asTime(b);
    if (at === null || bt === null) return 0;
    return at - bt;
  }
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  const at = asTime(a);
  const bt = asTime(b);
  if (at !== null && bt !== null) return at - bt;
  return 0;
}

interface OrderSpec {
  field: string;
  direction: "asc" | "desc";
}

/** Prisma `orderBy` is `{ [field]: "asc" | "desc" }[]`; normalise to specs. */
function normaliseOrder(orderBy: unknown): OrderSpec[] {
  const list =
    orderBy === undefined || orderBy === null ? [] : Array.isArray(orderBy) ? orderBy : [orderBy];
  const specs: OrderSpec[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    for (const [field, direction] of Object.entries(entry as Row)) {
      specs.push({ field, direction: direction === "asc" ? "asc" : "desc" });
    }
  }
  return specs;
}

function sortRows(rows: Row[], orderBy: unknown): Row[] {
  const specs = normaliseOrder(orderBy);
  if (specs.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const cmp = compareValues(a[spec.field], b[spec.field]);
      if (cmp !== 0) return spec.direction === "asc" ? cmp : -cmp;
    }
    return 0;
  });
}

/** Applies Prisma `update` data, honouring `{ increment: n }`. */
function applyData(row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && !(value instanceof Date)) {
      const increment = (value as Row)["increment"];
      if (typeof increment === "number") {
        const current = row[key];
        row[key] = (typeof current === "number" ? current : 0) + increment;
        continue;
      }
    }
    row[key] = value;
  }
}

/* ------------------------------------------------------------ the database */

type AllergenIncludeSpec = { where?: Row; orderBy?: unknown };
type PatientIncludeSpec = { allergens?: AllergenIncludeSpec };
type WardIncludeSpec = { beds?: { where?: Row; orderBy?: unknown } };
/** The nested list spec `include.results` / `include.attachments` carries. */
type NestedListIncludeSpec = { where?: Row; orderBy?: unknown };

export interface FakeDb {
  /** The object the tests install as the mocked Prisma client. */
  client: {
    user: {
      findUnique(input: { where: { email?: string; id?: string } }): Promise<FakeUser | null>;
      findMany(input: { where: Row; select?: Row }): Promise<FakeUser[]>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeUser>;
    };
    session: {
      findUnique(input: { where: { id?: string; refreshTokenHash?: string } }): Promise<FakeSession | null>;
      findFirst(
        input: { where: Row },
      ): Promise<(FakeSession & { user?: FakeSessionUser }) | null>;
      findMany(input: { where?: Row; orderBy?: unknown; take?: number }): Promise<FakeSession[]>;
      create(input: { data: Row }): Promise<FakeSession>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeSession>;
      updateMany(input: { where: Row; data: Row }): Promise<{ count: number }>;
    };
    userFacility: {
      findMany(input: { where: { userId: string } }): Promise<FakeMembership[]>;
      findFirst(input: { where: Row; select?: Row }): Promise<FakeMembership | null>;
    };
    auditLog: {
      findFirst(input: { where: { facilityId: string } }): Promise<{ sequence: bigint; hash: string | null } | null>;
      create(input: { data: Row }): Promise<FakeAuditRow>;
    };
    patient: {
      findFirst(
        input: { where: Row; include?: PatientIncludeSpec; select?: Row },
      ): Promise<(FakePatientRow & { allergens: FakeAllergenRow[] }) | null>;
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: PatientIncludeSpec },
      ): Promise<Array<FakePatientRow & { allergens: FakeAllergenRow[] }>>;
    };
    appointment: {
      findFirst(
        input: { where: Row; include?: Row },
      ): Promise<FakeAppointmentRowWithRelations | null>;
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeAppointmentRowWithRelations[]>;
      create(input: { data: Row }): Promise<FakeAppointmentRow>;
    };
    encounter: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeEncounterRowWithRelations[]>;
      findFirst(input: { where: Row; include?: Row }): Promise<FakeEncounterRowWithRelations | null>;
      create(input: { data: Row; include?: Row }): Promise<FakeEncounterRowWithRelations>;
    };
    clinic: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeClinicRow[]>;
      findFirst(input: { where: Row; select?: Row }): Promise<FakeClinicRow | null>;
    };
    department: {
      findMany(input: { where?: Row; orderBy?: unknown; select?: Row }): Promise<FakeDepartmentRow[]>;
    };
    resource: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeResourceRow[]>;
    };
    referralCompany: {
      findFirst(input?: { where?: Row }): Promise<FakeReferralCompanyRow | null>;
      findMany(input?: { where?: Row; orderBy?: unknown }): Promise<FakeReferralCompanyRow[]>;
      create(input: { data: Row }): Promise<FakeReferralCompanyRow>;
    };
    medicalHistoryEntry: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeMedicalHistoryRowWithPatient[]>;
    };
    drugBatch: {
      findMany(input: { where?: Row; orderBy?: unknown; include?: Row }): Promise<FakeDrugBatchRowWithDrug[]>;
      findFirst(input: { where: Row }): Promise<FakeDrugBatchRow | null>;
      upsert(input: { where: Row; create: Row; update: Row }): Promise<FakeDrugBatchRow>;
    };
    drugStockMove: {
      create(input: { data: Row }): Promise<FakeDrugStockMoveRow>;
    };
    bed: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeBedRow[]>;
      findFirst(input: { where: Row; select?: Row }): Promise<(FakeBedRow & { ward: FakeWardRow }) | null>;
      updateMany(input: { where: Row; data: Row }): Promise<{ count: number }>;
      create(input: { data: Row }): Promise<FakeBedRow>;
      update(input: { where: Row; data: Row }): Promise<FakeBedRow>;
      delete(input: { where: Row }): Promise<FakeBedRow>;
    };
    ward: {
      findMany(
        input: { where?: Row; orderBy?: unknown; include?: WardIncludeSpec },
      ): Promise<FakeWardRowWithBeds[]>;
      findFirst(input: { where: Row; include?: WardIncludeSpec }): Promise<FakeWardRowWithBeds | null>;
      create(input: { data: Row }): Promise<FakeWardRow>;
      update(input: { where: Row; data: Row }): Promise<FakeWardRow>;
      delete(input: { where: Row }): Promise<FakeWardRow>;
    };
    admission: {
      findFirst(input: { where: Row; select?: Row }): Promise<FakeAdmissionRow | null>;
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeAdmissionRowWithRelations[]>;
      count(input: { where?: Row }): Promise<number>;
      create(input: { data: Row; include?: Row }): Promise<FakeAdmissionRowWithRelations>;
      update(input: { where: Row; data: Row; include?: Row }): Promise<FakeAdmissionRowWithRelations>;
    };
    vitalReading: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeVitalReadingRowWithPatient[]>;
    };
    clinicalTask: {
      findFirst(input?: { where?: Row; include?: Row }): Promise<FakeClinicalTaskRowWithPatient | null>;
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeClinicalTaskRowWithPatient[]>;
      create(input: { data: Row; include?: Row }): Promise<FakeClinicalTaskRowWithPatient>;
      update(input: { where: Row; data: Row; include?: Row }): Promise<FakeClinicalTaskRowWithPatient>;
      delete(input: { where: Row }): Promise<void>;
      count(input: { where?: Row }): Promise<number>;
    };
    marEntry: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeMarEntryRowWithPatient[]>;
    };
    fluidEntry: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeFluidEntryRowWithPatient[]>;
    };
    specialEvent: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeSpecialEventRowWithPatient[]>;
    };
    labRequest: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeLabRequestRowWithRelations[]>;
      count(input: { where?: Row }): Promise<number>;
    };
    imagingRequest: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeImagingRequestRowWithRelations[]>;
      count(input: { where?: Row }): Promise<number>;
    };
    prescription: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakePrescriptionRowWithRelations[]>;
      count(input: { where?: Row }): Promise<number>;
    };
    procedureRequest: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeProcedureRequestRowWithRelations[]>;
      count(input: { where?: Row }): Promise<number>;
    };
    consumableRequest: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeConsumableRequestRowWithRelations[]>;
    };
    billLine: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeBillLineRowWithPatient[]>;
      findFirst(input: { where: Row; include?: Row }): Promise<FakeBillLineRowWithPatient | null>;
      create(input: { data: Row; include?: Row }): Promise<FakeBillLineRowWithPatient>;
    };
    feeItem: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeFeeItemRow[]>;
      findFirst(input: { where: Row }): Promise<FakeFeeItemRow | null>;
      create(input: { data: Row }): Promise<FakeFeeItemRow>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeFeeItemRow>;
      delete(input: { where: { id: string } }): Promise<FakeFeeItemRow>;
    };
    inventoryItem: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeInventoryItemRow[]>;
      findFirst(input: { where: Row }): Promise<FakeInventoryItemRow | null>;
      create(input: { data: Row }): Promise<FakeInventoryItemRow>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeInventoryItemRow>;
      delete(input: { where: { id: string } }): Promise<FakeInventoryItemRow>;
    };
    inventoryStore: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeInventoryStoreRow[]>;
      findFirst(input: { where: Row }): Promise<FakeInventoryStoreRow | null>;
      create(input: { data: Row }): Promise<FakeInventoryStoreRow>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeInventoryStoreRow>;
      delete(input: { where: { id: string } }): Promise<FakeInventoryStoreRow>;
    };
    inventorySupplier: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeInventorySupplierRow[]>;
      findFirst(input: { where: Row }): Promise<FakeInventorySupplierRow | null>;
      create(input: { data: Row }): Promise<FakeInventorySupplierRow>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeInventorySupplierRow>;
      delete(input: { where: { id: string } }): Promise<FakeInventorySupplierRow>;
    };
    inventoryStockLevel: {
      findMany(input: { where?: Row; orderBy?: unknown; include?: Row }): Promise<FakeInventoryStockLevelRowWithRelations[]>;
      findFirst(input: { where: Row }): Promise<FakeInventoryStockLevelRow | null>;
      upsert(input: { where: Row; create: Row; update: Row }): Promise<FakeInventoryStockLevelRow>;
    };
    inventoryStockMove: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeInventoryStockMoveRowWithRelations[]>;
      create(input: { data: Row; include?: Row }): Promise<FakeInventoryStockMoveRowWithRelations>;
    };
    invoice: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeInvoiceRowWithPatient[]>;
      findFirst(input: { where?: Row; include?: Row }): Promise<FakeInvoiceRowWithPatient | null>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeInvoiceRowWithPatient>;
    };
    claim: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeClaimRowWithPatient[]>;
      count(input: { where?: Row }): Promise<number>;
    };
    physiotherapySession: {
      findFirst(input?: { where?: Row; include?: Row }): Promise<FakePhysiotherapySessionRowWithPatient | null>;
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakePhysiotherapySessionRowWithPatient[]>;
      create(input: { data: Row; include?: Row }): Promise<FakePhysiotherapySessionRowWithPatient>;
      update(input: { where: Row; data: Row; include?: Row }): Promise<FakePhysiotherapySessionRowWithPatient>;
      delete(input: { where: Row }): Promise<void>;
    };
    antenatalEnrollment: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeAntenatalEnrollmentRowWithPatient[]>;
      upsert(input: { where: Row; create: Row; update: Row; include?: Row }): Promise<FakeAntenatalEnrollmentRowWithPatient>;
    };
    medicalReport: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeMedicalReportRowWithRelations[]>;
      create(input: { data: Row; include?: Row }): Promise<FakeMedicalReportRowWithRelations>;
    };
    referral: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakeReferralRowWithCompany[]>;
    };
    drug: {
      findMany(input: { where?: Row; orderBy?: unknown }): Promise<FakeDrugRow[]>;
    };
    facility: {
      findUnique(input: { where: Row; select?: Row }): Promise<Row | null>;
      update(input: { where: { id: string }; data: Row }): Promise<FakeFacilityRow>;
    };
    payment: {
      findMany(
        input: { where?: Row; orderBy?: unknown; take?: number; include?: Row },
      ): Promise<FakePaymentRowWithRelations[]>;
      findFirst(input: { where?: Row; include?: Row }): Promise<FakePaymentRowWithRelations | null>;
      create(input: { data: Row; include?: Row }): Promise<FakePaymentRowWithRelations>;
    };
    paymentAllocation: {
      create(input: { data: Row }): Promise<FakePaymentAllocationRow>;
    };
    paymentTransaction: {
      create(input: { data: Row }): Promise<FakePaymentTransactionRow>;
      findFirst(input: { where: Row }): Promise<FakePaymentTransactionRow | null>;
      update(input: { where: { id: string }; data: Row }): Promise<FakePaymentTransactionRow>;
    };
    $transaction(arg: unknown, options?: unknown): Promise<unknown>;
    $queryRaw(...args: unknown[]): Promise<unknown[]>;
    $executeRaw(...args: unknown[]): Promise<unknown[]>;
    $queryRawUnsafe(...args: unknown[]): Promise<unknown[]>;
    $executeRawUnsafe(...args: unknown[]): Promise<unknown>;
  };
  state: FakeState;
  reset(seed?: FakeSeed): void;
}

export function createFakeDb(): FakeDb {
  const state: FakeState = {
    users: [],
    sessions: [],
    memberships: [],
    audit: [],
    patients: [],
    allergens: [],
    clinics: [],
    resources: [],
    referralCompanies: [],
    appointments: [],
    drugs: [],
    drugBatches: [],
    drugStockMoves: [],
    medicalHistory: [],
    wards: [],
    beds: [],
    admissions: [],
    encounters: [],
    vitalReadings: [],
    clinicalTasks: [],
    marEntries: [],
    fluidEntries: [],
    specialEvents: [],
    labRequests: [],
    labResults: [],
    imagingRequests: [],
    attachments: [],
    prescriptions: [],
    prescriptionLines: [],
    procedureRequests: [],
    procedureResources: [],
    procedureConsumables: [],
    procedureMedications: [],
    procedureNotes: [],
    consumableRequests: [],
    billLines: [],
    invoices: [],
    claims: [],
    physiotherapySessions: [],
    antenatalEnrollments: [],
    medicalReports: [],
    medicalReportNotes: [],
    referrals: [],
    departments: [],
    feeItems: [],
    inventoryItems: [],
    inventoryStores: [],
    inventorySuppliers: [],
    inventoryStockLevels: [],
    inventoryStockMoves: [],
    facilities: [],
    payments: [],
    paymentAllocations: [],
    paymentTransactions: [],
    userCategories: [],
    roles: [],
    permissions: [],
    rolePermissions: [],
    userRoles: [],
    verificationTokens: [],
  };

  /**
   * Per-(facility, series, period, periodKey) counters backing `nextBusinessId`.
   * The real implementation is one `INSERT … ON CONFLICT … RETURNING`; the fake
   * keeps the same "monotonic per key" contract in memory so a create test is
   * deterministic (`ENC/16/05/0001` for the first encounter of the month).
   */
  const idCounters = new Map<string, number>();

  /** Attaches the `include.allergens` sub-query result to one patient row. */
  function withAllergens(
    row: FakePatientRow,
    include: PatientIncludeSpec | undefined,
  ): FakePatientRow & { allergens: FakeAllergenRow[] } {
    const spec = include?.allergens;
    if (spec === undefined) return { ...row, allergens: [] };
    // Local consts so narrowing survives into the filter callbacks (a property
    // access is not narrowed inside a closure).
    const allergenWhere = spec.where;
    const allergenOrder = spec.orderBy;
    let rows = state.allergens.filter((a) => a.patientId === row.id);
    if (allergenWhere !== undefined) rows = rows.filter((a) => matchesWhere(a, allergenWhere));
    if (allergenOrder !== undefined) rows = sortRows(rows, allergenOrder) as FakeAllergenRow[];
    return { ...row, allergens: rows };
  }

  /**
   * Resolves the five relations an appointment row carries on the wire. Because
   * the appointment `where` can reference relations (`{ patient: { emrId } }`),
   * the fake attaches these **before** filtering — like a real query planner,
   * only in reverse order.
   */
  function withAppointmentRelations(
    row: FakeAppointmentRow,
    _include: Row | undefined,
  ): FakeAppointmentRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: appointment ${row.appointmentId} references patient ${row.patientId}, not seeded`);
    }
    const clinic = row.clinicId === null ? null : state.clinics.find((c) => c.id === row.clinicId) ?? null;
    const clinician = row.clinicianId === null ? null : state.users.find((u) => u.id === row.clinicianId) ?? null;
    const room = row.roomResourceId === null ? null : state.resources.find((r) => r.id === row.roomResourceId) ?? null;
    const referralCompany =
      row.referralCompanyId === null
        ? null
        : state.referralCompanies.find((rc) => rc.id === row.referralCompanyId) ?? null;
    return { ...row, patient, clinic, clinician, room, referralCompany };
  }

  /** Attaches the `include.drug` result to a drug-batch row before matching. */
  function withDrugRelations(row: FakeDrugBatchRow): FakeDrugBatchRowWithDrug {
    const drug = state.drugs.find((d) => d.id === row.drugId);
    if (drug === undefined) {
      throw new Error(`fake-db: drug batch ${row.batchNo} references drug ${row.drugId}, not seeded`);
    }
    return { ...row, drug };
  }

  /**
   * Resolves the three relations an encounter row carries on the wire. Because
   * the encounter `where` can reference relations (`{ patient: { emrId } }`),
   * the fake attaches these **before** filtering — like a real query planner,
   * only in reverse order. `clinic` / `clinician` resolve-or-null (their
   * columns are nullable); a missing `patient` is a seed bug and says so.
   */
  function withEncounterRelations(
    row: FakeEncounterRow,
    _include: Row | undefined,
  ): FakeEncounterRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: encounter ${row.encounterId} references patient ${row.patientId}, not seeded`);
    }
    const clinic = row.clinicId === null ? null : state.clinics.find((c) => c.id === row.clinicId) ?? null;
    const clinician = row.clinicianId === null ? null : state.users.find((u) => u.id === row.clinicianId) ?? null;
    return { ...row, patient, clinic, clinician };
  }

  /**
   * Resolves the relations an admission row carries on the wire. Because the
   * admission `where` can reference relations (`{ patient: { emrId } }`), the
   * fake attaches the patient **before** filtering — like a real query planner,
   * only in reverse order. `bedId` / `consultantId` are plain foreign keys the
   * wire reads as values, so they resolve through their own reads instead.
   */
  function withAdmissionRelations(
    row: FakeAdmissionRow,
    _include: Row | undefined,
  ): FakeAdmissionRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: admission ${row.admissionId} references patient ${row.patientId}, not seeded`);
    }
    return { ...row, patient };
  }

  /**
   * Resolves the `beds` include on a ward, mirroring `withAllergens`: the nested
   * spec's `where` / `orderBy` are applied here, so the board's
   * `sortOrder` / `label` ordering is the fake's ordering too. Without the spec
   * the ward carries an empty list, the way a scalar-only read would.
   */
  function withWardRelations(
    row: FakeWardRow,
    include: WardIncludeSpec | undefined,
  ): FakeWardRowWithBeds {
    const spec = include?.beds;
    if (spec === undefined) return { ...row, beds: [] };
    // Local consts so narrowing survives into the filter callbacks (a property
    // access is not narrowed inside a closure).
    const bedsWhere = spec.where;
    const bedsOrder = spec.orderBy;
    let beds = state.beds.filter((b) => b.wardId === row.id);
    if (bedsWhere !== undefined) beds = beds.filter((b) => matchesWhere(b, bedsWhere));
    if (bedsOrder !== undefined) beds = sortRows(beds, bedsOrder) as FakeBedRow[];
    return { ...row, beds };
  }

  /** Attaches the `include.patient` (`emrId` + `deletedAt`) to a medical-history row. */
  function withMedicalHistoryPatient(row: FakeMedicalHistoryRow): FakeMedicalHistoryRowWithPatient {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: medical history ${row.id} references patient ${row.patientId}, not seeded`);
    }
    // `deletedAt` is included so the EMR-branch relation filter
    // (`{ patient: { emrId, deletedAt: null } }`) can run before the wire maps.
    return { ...row, patient: { emrId: patient.emrId, deletedAt: patient.deletedAt } };
  }

  /**
   * Attaches `include.patient` to one of the four nursing models whose
   * `patientId` is required (vitals, tasks, MAR, fluids). Like every other
   * relation helper the attach happens **before** matching, so the `?patient=`
   * relation filter (`{ patient: { emrId, deletedAt: null } }`) runs the way it
   * does in SQL. A missing patient is a seed bug and says so.
   */
  function withRequiredPatient<T extends { patientId: string }>(
    row: T,
    description: string,
  ): T & { patient: FakePatientRow } {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: ${description} references patient ${row.patientId}, not seeded`);
    }
    return { ...row, patient };
  }

  /**
   * The same attach for `special_events`, where `patientId` is nullable: a
   * ward-level event resolves its relation to **null** (a valid row, not a seed
   * bug) and must still be matchable by the relation filter.
   */
  function withSpecialEventPatient(
    row: FakeSpecialEventRow,
  ): FakeSpecialEventRowWithPatient {
    if (row.patientId === null) return { ...row, patient: null };
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: special event ${row.id} references patient ${row.patientId}, not seeded`);
    }
    return { ...row, patient };
  }

  /**
   * Resolves the two relations a lab request carries — `patient` and the
   * nested `results` sub-query — **before** matching, like every other
   * relation helper (a query planner, only in reverse order), so the
   * `?patient=` relation filter runs as it does in SQL. The nested spec's
   * `where` (`voidedAt: null`) and `orderBy` are applied here, mirroring
   * `withAllergens`; without the spec the request carries no results, the
   * way a scalar-only read would.
   */
  function withLabRequestRelations(
    row: FakeLabRequestRow,
    include: Row | undefined,
  ): FakeLabRequestRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: lab request ${row.labRequestId} references patient ${row.patientId}, not seeded`);
    }
    const spec = (include as { results?: NestedListIncludeSpec } | undefined)?.results;
    if (spec === undefined) return { ...row, patient, results: [] };
    // Local consts so narrowing survives into the filter callbacks (a property
    // access is not narrowed inside a closure).
    const resultsWhere = spec.where;
    const resultsOrder = spec.orderBy;
    let results = state.labResults.filter((r) => r.labRequestId === row.id);
    if (resultsWhere !== undefined) results = results.filter((r) => matchesWhere(r, resultsWhere));
    if (resultsOrder !== undefined) results = sortRows(results, resultsOrder) as FakeLabResultRow[];
    return { ...row, patient, results };
  }

  /**
   * Resolves the two relations an imaging request carries — `patient` and
   * the implicit-m2m `attachments` (joined through the fake-only
   * `attachmentIds`, since there is no join-table column to filter on) —
   * before matching, so the `?patient=` relation filter runs as it does in
   * SQL. The nested spec's `where` (`deletedAt: null`) and `orderBy` are
   * applied here, mirroring `withAllergens`.
   */
  function withImagingRequestRelations(
    row: FakeImagingRequestRow,
    include: Row | undefined,
  ): FakeImagingRequestRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: imaging request ${row.imagingRequestId} references patient ${row.patientId}, not seeded`);
    }
    const spec = (include as { attachments?: NestedListIncludeSpec } | undefined)?.attachments;
    if (spec === undefined) return { ...row, patient, attachments: [] };
    // Local consts so narrowing survives into the filter callbacks (a property
    // access is not narrowed inside a closure).
    const attachmentsWhere = spec.where;
    const attachmentsOrder = spec.orderBy;
    let attachments = state.attachments.filter((a) => row.attachmentIds.includes(a.id));
    if (attachmentsWhere !== undefined) attachments = attachments.filter((a) => matchesWhere(a, attachmentsWhere));
    if (attachmentsOrder !== undefined) attachments = sortRows(attachments, attachmentsOrder) as FakeAttachmentRow[];
    return { ...row, patient, attachments };
  }

  /**
   * Resolves the `patient` relation and the nested `lines` sub-query on a
   * prescription, mirroring `withLabRequestRelations`: the patient is attached
   * **before** matching so the `{ patient: { emrId, deletedAt: null } }`
   * relation filter runs as it does in SQL, and the nested spec's `where` /
   * `orderBy` are applied to the parent's lines (joined by the line's
   * `prescriptionId` FK, which points at the parent's row UUID).
   */
  function withPrescriptionRelations(
    row: FakePrescriptionRow,
    include: Row | undefined,
  ): FakePrescriptionRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: prescription ${row.prescriptionId} references patient ${row.patientId}, not seeded`);
    }
    const spec = (include as { lines?: NestedListIncludeSpec } | undefined)?.lines;
    if (spec === undefined) return { ...row, patient, lines: [] };
    // Local consts so narrowing survives into the filter callbacks (a property
    // access is not narrowed inside a closure).
    const linesWhere = spec.where;
    const linesOrder = spec.orderBy;
    let lines = state.prescriptionLines.filter((l) => l.prescriptionId === row.id);
    if (linesWhere !== undefined) lines = lines.filter((l) => matchesWhere(l, linesWhere));
    if (linesOrder !== undefined) lines = sortRows(lines, linesOrder) as FakePrescriptionLineRow[];
    return { ...row, patient, lines };
  }

  /**
   * Resolves the six relations a procedure request carries — `patient`, the
   * `resources` / `consumables` / `medications` / `notes` child tables and the
   * implicit-m2m `attachments` (joined through the fake-only `attachmentIds`,
   * as imaging does) — **before** matching, so the `?patient=` relation filter
   * runs as it does in SQL. Each nested spec's `where` / `orderBy` is applied
   * here, mirroring `withLabRequestRelations`; a child spec left off the
   * include yields an empty list, the way a scalar-only read would.
   */
  function withProcedureRequestRelations(
    row: FakeProcedureRequestRow,
    include: Row | undefined,
  ): FakeProcedureRequestRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: procedure request ${row.procedureId} references patient ${row.patientId}, not seeded`);
    }
    const specs = include as
      | {
          resources?: NestedListIncludeSpec;
          consumables?: NestedListIncludeSpec;
          medications?: NestedListIncludeSpec;
          notes?: NestedListIncludeSpec;
          attachments?: NestedListIncludeSpec;
        }
      | undefined;

    // Local consts (the spec's `where` / `orderBy`) so narrowing survives into
    // the filter callbacks — a property access is not narrowed in a closure.
    function resolveChildren<T extends { procedureId: string }>(
      source: T[],
      spec: NestedListIncludeSpec | undefined,
    ): T[] {
      if (spec === undefined) return [];
      const childWhere = spec.where;
      const childOrder = spec.orderBy;
      let children = source.filter((c) => c.procedureId === row.id);
      if (childWhere !== undefined) children = children.filter((c) => matchesWhere(c, childWhere));
      if (childOrder !== undefined) children = sortRows(children, childOrder) as T[];
      return children;
    }

    const resources = resolveChildren(state.procedureResources, specs?.resources);
    const consumables = resolveChildren(state.procedureConsumables, specs?.consumables);
    const medications = resolveChildren(state.procedureMedications, specs?.medications);
    const notes = resolveChildren(state.procedureNotes, specs?.notes);

    const attachmentSpec = specs?.attachments;
    let attachments: FakeAttachmentRow[] = [];
    if (attachmentSpec !== undefined) {
      const attachmentWhere = attachmentSpec.where;
      const attachmentOrder = attachmentSpec.orderBy;
      attachments = state.attachments.filter((a) => row.attachmentIds.includes(a.id));
      if (attachmentWhere !== undefined) attachments = attachments.filter((a) => matchesWhere(a, attachmentWhere));
      if (attachmentOrder !== undefined) attachments = sortRows(attachments, attachmentOrder) as FakeAttachmentRow[];
    }

    return { ...row, patient, resources, consumables, medications, notes, attachments };
  }

  /**
   * Resolves the `patient` relation on a consumable request **before**
   * matching, so the `{ patient: { emrId, deletedAt: null } }` relation filter
   * runs as it does in SQL. A missing patient is a seed bug and says so.
   */
  function withConsumableRequestRelations(
    row: FakeConsumableRequestRow,
    _include: Row | undefined,
  ): FakeConsumableRequestRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: consumable request ${row.consumableRequestId} references patient ${row.patientId}, not seeded`);
    }
    return { ...row, patient };
  }

  /**
   * Resolves the `patient` relation on a bill line / invoice / claim **before**
   * matching, so the `{ patient: { emrId, deletedAt: null } }` relation filter
   * runs as it does in SQL. A missing patient is a seed bug and says so.
   */
  function withBillLinePatient(row: FakeBillLineRow): FakeBillLineRowWithPatient {
    return withRequiredPatient(row, "bill line");
  }

  function withInvoicePatient(row: FakeInvoiceRow): FakeInvoiceRowWithPatient {
    return withRequiredPatient(row, "invoice");
  }

  function withClaimPatient(row: FakeClaimRow): FakeClaimRowWithPatient {
    return withRequiredPatient(row, "claim");
  }

  /**
   * Resolves the `patient` relation on a physiotherapy session **before**
   * matching, so the `{ patient: { emrId, deletedAt: null } }` relation filter
   * runs as it does in SQL. A missing patient is a seed bug and says so.
   */
  function withPhysiotherapySessionPatient(
    row: FakePhysiotherapySessionRow,
  ): FakePhysiotherapySessionRowWithPatient {
    return withRequiredPatient(row, `physiotherapy session ${row.physiotherapyId}`);
  }

  /**
   * Resolves the `patient` relation on an antenatal enrollment **before**
   * matching, so the `{ patient: { emrId, deletedAt: null } }` relation filter
   * runs as it does in SQL. A missing patient is a seed bug and says so.
   */
  function withAntenatalEnrollmentPatient(
    row: FakeAntenatalEnrollmentRow,
  ): FakeAntenatalEnrollmentRowWithPatient {
    return withRequiredPatient(row, `antenatal enrollment ${row.id}`);
  }

  /**
   * Resolves the three relations a medical report carries — `patient`, the
   * nested `notes` sub-query and the nullable `referralCompany` — **before**
   * matching, so the `?patient=` relation filter runs as it does in SQL. The
   * nested spec's `where` / `orderBy` are applied here, mirroring
   * `withLabRequestRelations`; without the spec the report carries no notes.
   */
  function withMedicalReportRelations(
    row: FakeMedicalReportRow,
    include: Row | undefined,
  ): FakeMedicalReportRowWithRelations {
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (patient === undefined) {
      throw new Error(`fake-db: medical report ${row.reportId} references patient ${row.patientId}, not seeded`);
    }
    const referralCompany =
      row.referralCompanyId === null
        ? null
        : state.referralCompanies.find((rc) => rc.id === row.referralCompanyId) ?? null;
    const spec = (include as { notes?: NestedListIncludeSpec } | undefined)?.notes;
    if (spec === undefined) return { ...row, patient, notes: [], referralCompany };
    // Local consts so narrowing survives into the filter callbacks (a property
    // access is not narrowed inside a closure).
    const notesWhere = spec.where;
    const notesOrder = spec.orderBy;
    let notes = state.medicalReportNotes.filter((n) => n.reportId === row.id);
    if (notesWhere !== undefined) notes = notes.filter((n) => matchesWhere(n, notesWhere));
    if (notesOrder !== undefined) notes = sortRows(notes, notesOrder) as FakeMedicalReportNoteRow[];
    return { ...row, patient, notes, referralCompany };
  }

  /**
   * Resolves the `company` relation on a referral **before** matching. The
   * column is required (no null company), so a missing company is a seed bug
   * and says so.
   */
  function withReferralCompanyRelation(row: FakeReferralRow): FakeReferralRowWithCompany {
    const company = state.referralCompanies.find((rc) => rc.id === row.companyId);
    if (company === undefined) {
      throw new Error(`fake-db: referral ${row.id} references company ${row.companyId}, not seeded`);
    }
    const patient = row.patientId ? (state.patients.find((p) => p.id === row.patientId) ?? null) : null;
    return { ...row, company, patient };
  }

  /** Attaches the `item` + `store` an inventory stock level embeds on the wire. */
  function withStockLevelRelations(
    row: FakeInventoryStockLevelRow,
  ): FakeInventoryStockLevelRowWithRelations {
    const item = state.inventoryItems.find((i) => i.id === row.itemId);
    const store = state.inventoryStores.find((s) => s.id === row.storeId);
    if (item === undefined) throw new Error(`fake-db: stock level references item ${row.itemId}, not seeded`);
    if (store === undefined) throw new Error(`fake-db: stock level references store ${row.storeId}, not seeded`);
    return { ...row, item, store };
  }

  /** Attaches the `item` + `store` an inventory stock move embeds on the wire. */
  function withStockMoveRelations(
    row: FakeInventoryStockMoveRow,
  ): FakeInventoryStockMoveRowWithRelations {
    const item = state.inventoryItems.find((i) => i.id === row.itemId);
    const store = state.inventoryStores.find((s) => s.id === row.storeId);
    if (item === undefined) throw new Error(`fake-db: stock move references item ${row.itemId}, not seeded`);
    if (store === undefined) throw new Error(`fake-db: stock move references store ${row.storeId}, not seeded`);
    return { ...row, item, store };
  }

  /** Attaches the `invoice` + `patient` a payment embeds on the wire. */
  function withPaymentRelations(row: FakePaymentRow): FakePaymentRowWithRelations {
    const invoice =
      row.invoiceId === null
        ? null
        : state.invoices.find((i) => i.id === row.invoiceId) ?? null;
    const patient = state.patients.find((p) => p.id === row.patientId);
    if (row.invoiceId !== null && invoice === null) {
      throw new Error(`fake-db: payment references invoice ${row.invoiceId}, not seeded`);
    }
    if (patient === undefined) throw new Error(`fake-db: payment references patient ${row.patientId}, not seeded`);
    const allocations = state.paymentAllocations
      .filter((allocation) => allocation.paymentId === row.id)
      .map((allocation): FakePaymentAllocationRowWithInvoice => {
        const allocatedInvoice = state.invoices.find(
          (candidate) => candidate.id === allocation.invoiceId,
        );
        if (allocatedInvoice === undefined) {
          throw new Error(
            `fake-db: payment allocation references invoice ${allocation.invoiceId}, not seeded`,
          );
        }
        return { ...allocation, invoice: { invoiceNumber: allocatedInvoice.invoiceNumber } };
      });
    return {
      ...row,
      invoice: invoice === null ? null : { invoiceNumber: invoice.invoiceNumber },
      allocations,
      patient,
    };
  }

  const client: FakeDb["client"] = {
    user: {
      findUnique: ({ where }) => {
        if (where.email !== undefined) return Promise.resolve(state.users.find((u) => u.email === where.email) ?? null);
        if (where.id !== undefined) return Promise.resolve(state.users.find((u) => u.id === where.id) ?? null);
        return Promise.resolve(null);
      },
      // The inpatient lists resolve `consultantId` with one batched read
      // (`id: { in: [...] }`), which is why this delegate exists at all.
      findMany: ({ where }) => Promise.resolve(state.users.filter((u) => matchesWhere(u, where))),
      update: ({ where, data }) => {
        const row = state.users.find((u) => u.id === where.id);
        if (!row) throw new Error("fake-db: user.update matched no row");
        applyData(row, data);
        return Promise.resolve({ ...row });
      },
    },
    session: {
      findUnique: ({ where }) => {
        if (where.id !== undefined) return Promise.resolve(state.sessions.find((s) => s.id === where.id) ?? null);
        if (where.refreshTokenHash !== undefined)
          return Promise.resolve(state.sessions.find((s) => s.refreshTokenHash === where.refreshTokenHash) ?? null);
        return Promise.resolve(null);
      },
      findFirst: ({ where }) => {
        const row = state.sessions.find((s) => matchesWhere(s, where));
        if (row === undefined) return Promise.resolve(null);
        // `authenticate` selects the owning `user` in the same query; attach it so
        // the row genuinely carries what the real select would.
        const user = state.users.find((u) => u.id === row.userId);
        return Promise.resolve(
          user === undefined
            ? { ...row }
            : {
                ...row,
                user: {
                  id: user.id,
                  email: user.email,
                  firstName: user.firstName,
                  lastName: user.lastName,
                  status: user.status,
                  passwordChangedAt: user.passwordChangedAt,
                  deletedAt: user.deletedAt,
                  roleBindings: user.roleBindings,
                },
              },
        );
      },
      findMany: ({ where = {}, orderBy, take }) => {
        const filtered = state.sessions.filter((s) => matchesWhere(s, where));
        const ordered = sortRows(filtered, orderBy) as FakeSession[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      create: ({ data }) => {
        const now = new Date();
        const rawFacilityId = data["facilityId"];
        const facilityId = typeof rawFacilityId === "string" ? rawFacilityId : "fac-1";
        const row: FakeSession = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          userId: data["userId"] as string,
          facilityId,
          refreshTokenHash: data["refreshTokenHash"] as string,
          rotatedFromId: (data["rotatedFromId"] as string | null | undefined) ?? null,
          ipAddress: (data["ipAddress"] as string | null | undefined) ?? null,
          userAgent: (data["userAgent"] as string | null | undefined) ?? null,
          lastUsedAt: now,
          createdAt: now,
          expiresAt: data["expiresAt"] as Date,
          absoluteExpiresAt: data["absoluteExpiresAt"] as Date,
          revokedAt: null,
          revokedReason: null,
          facility: fakeFacility(facilityId),
        };
        state.sessions.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.sessions.find((s) => s.id === where.id);
        if (!row) throw new Error("fake-db: session.update matched no row");
        applyData(row, data);
        return Promise.resolve({ ...row });
      },
      updateMany: ({ where, data }) => {
        const matched = state.sessions.filter((s) => matchesWhere(s, where));
        for (const row of matched) applyData(row, data);
        return Promise.resolve({ count: matched.length });
      },
    },
    userFacility: {
      findMany: ({ where }) => Promise.resolve(state.memberships.filter((m) => m.userId === where.userId)),
      findFirst: ({ where }) => {
        const row = state.memberships.find(
          (m) =>
            (where["userId"] === undefined || m.userId === where["userId"]) &&
            (where["facilityId"] === undefined || m.facilityId === where["facilityId"]) &&
            (where["staffNumber"] === undefined || m.staffNumber === where["staffNumber"]),
        );
        return Promise.resolve(row === undefined ? null : { ...row });
      },
    },
    auditLog: {
      // `writeAudit` reads the facility's current tail to chain the next row.
      findFirst: ({ where }) => {
        const rows = state.audit.filter((a) => a.facilityId === where.facilityId);
        if (rows.length === 0) return Promise.resolve(null);
        const head = [...rows].sort((a, b) => Number(b.sequence - a.sequence))[0];
        return Promise.resolve(head === undefined ? null : { sequence: head.sequence, hash: head.hash });
      },
      create: ({ data }) => {
        const row = {
          ...data,
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
        } as unknown as FakeAuditRow;
        state.audit.push(row);
        return Promise.resolve(row);
      },
    },
    patient: {
      findFirst: ({ where, include }) => {
        const row = state.patients.find((p) => matchesWhere(p, where));
        if (row === undefined) return Promise.resolve(null);
        return Promise.resolve(withAllergens(row, include));
      },
      findMany: ({ where = {}, orderBy, take, include }) => {
        const filtered = state.patients.filter((p) => matchesWhere(p, where));
        const ordered = sortRows(filtered, orderBy) as FakePatientRow[];
        const page = take === undefined ? ordered : ordered.slice(0, take);
        return Promise.resolve(page.map((p) => withAllergens(p, include)));
      },
    },
    appointment: {
      findFirst: ({ where, include }) => {
        const row = state.appointments
          .map((a) => withAppointmentRelations(a, include))
          .find((a) => matchesWhere(a, where));
        if (row === undefined) return Promise.resolve(null);
        return Promise.resolve(row);
      },
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Relations are attached before matching so relation-filters and the
        // keyset sort both see the complete row, as the real include would.
        const withRelations = state.appointments.map((a) => withAppointmentRelations(a, include));
        const filtered = withRelations.filter((a) => matchesWhere(a, where));
        const ordered = sortRows(filtered, orderBy) as FakeAppointmentRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      create: ({ data }) => {
        const row = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          appointmentId: String(data["appointmentId"]),
          patientId: String(data["patientId"]),
          clinicId: data["clinicId"] === undefined ? null : (data["clinicId"] as string | null),
          clinicianId: data["clinicianId"] === undefined ? null : (data["clinicianId"] as string | null),
          roomResourceId: data["roomResourceId"] === undefined ? null : (data["roomResourceId"] as string | null),
          department: data["department"] === undefined ? null : (data["department"] as string | null),
          appointmentType: String(data["appointmentType"]),
          state: String(data["state"]),
          startsAt: new Date(data["startsAt"] as Date | string),
          endsAt: new Date(data["endsAt"] as Date | string),
          durationMinutes: Number(data["durationMinutes"]),
          walkIn: Boolean(data["walkIn"]),
          referredBy: data["referredBy"] === undefined ? null : (data["referredBy"] as string | null),
          referralCompanyId:
            data["referralCompanyId"] === undefined ? null : (data["referralCompanyId"] as string | null),
          checkedIn: Boolean(data["checkedIn"]),
          checkedInAt: data["checkedInAt"] === undefined ? null : (data["checkedInAt"] as Date | null),
          cancelledAt: data["cancelledAt"] === undefined ? null : (data["cancelledAt"] as Date | null),
          cancelReason: data["cancelReason"] === undefined ? null : (data["cancelReason"] as string | null),
          notes: data["notes"] === undefined ? null : (data["notes"] as string | null),
          createdAt: new Date(data["createdAt"] as Date | string),
          updatedAt: new Date(data["updatedAt"] as Date | string),
        } as FakeAppointmentRow;
        state.appointments.push(row);
        return Promise.resolve(row);
      },
    },
    encounter: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        const withRelations = state.encounters.map((e) => withEncounterRelations(e, include));
        const filtered = withRelations.filter((e) => matchesWhere(e, where));
        const ordered = sortRows(filtered, orderBy) as FakeEncounterRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      findFirst: ({ where, include }) => {
        const row = state.encounters.find((e) => matchesWhere(e, where));
        return Promise.resolve(row === undefined ? null : withEncounterRelations(row, include));
      },
      create: ({ data, include }) => {
        const at = (data["createdAt"] as Date | undefined) ?? new Date();
        const row: FakeEncounterRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          encounterId: String(data["encounterId"]),
          patientId: String(data["patientId"]),
          clinicId: (data["clinicId"] as string | null | undefined) ?? null,
          clinicianId: (data["clinicianId"] as string | null | undefined) ?? null,
          appointmentId: null,
          encounterType: String(data["encounterType"]),
          state: typeof data["state"] === "string" ? data["state"] : "Scheduled",
          scheduledAt: new Date(data["scheduledAt"] as Date | string),
          startedAt: (data["startedAt"] as Date | null | undefined) ?? null,
          concludedAt: (data["concludedAt"] as Date | null | undefined) ?? null,
          currentStep: Number(data["currentStep"] ?? 1),
          signedOff: false,
          signedOffAt: null,
          signedOffById: null,
          primaryDiagnosis: null,
          diagnosisCodes: [],
          referredTo: null,
          referredSpecialisation: null,
          referringFacilityName: null,
          disposition: null,
          summary: null,
          createdAt: at,
          updatedAt: (data["updatedAt"] as Date | undefined) ?? at,
        };
        state.encounters.push(row);
        return Promise.resolve(withEncounterRelations(row, include));
      },
    },
    clinic: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.clinics.filter((c) => matchesWhere(c, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeClinicRow[]);
      },
      findFirst: ({ where }) => {
        const row = state.clinics.find((c) => matchesWhere(c, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
    },
    department: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.departments.filter((department) => matchesWhere(department, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeDepartmentRow[]);
      },
    },
    resource: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.resources.filter((r) => matchesWhere(r, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeResourceRow[]);
      },
    },
    referralCompany: {
      findFirst: ({ where = {} } = {}) => {
        const row = state.referralCompanies.find((rc) => matchesWhere(rc, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      findMany: ({ where = {}, orderBy } = {}) => {
        const filtered = state.referralCompanies.filter((rc) => matchesWhere(rc, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeReferralCompanyRow[]);
      },
      create: ({ data }) => {
        const row = fakeReferralCompany(data as Partial<FakeReferralCompanyRow>);
        state.referralCompanies.push(row);
        return Promise.resolve({ ...row });
      },
    },
    medicalHistoryEntry: {
      findMany: ({ where = {}, orderBy }) => {
        const withPatient = state.medicalHistory.map((m) => withMedicalHistoryPatient(m));
        const filtered = withPatient.filter((m) => matchesWhere(m, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeMedicalHistoryRowWithPatient[]);
      },
    },
    drugBatch: {
    findMany: ({ where = {}, orderBy }) => {
      const withDrug = state.drugBatches.map((b) => withDrugRelations(b));
      const filtered = withDrug.filter((b) => matchesWhere(b, where));
      return Promise.resolve(sortRows(filtered, orderBy) as FakeDrugBatchRowWithDrug[]);
    },
    findFirst: ({ where }) => {
      const batch = state.drugBatches.find((candidate) => matchesWhere(candidate, where));
      return Promise.resolve(batch === undefined ? null : { ...batch });
    },
    upsert: ({ where, create, update }) => {
      const unique = where["facilityId_drugId_batchNo"] as Row | undefined;
      const existing = state.drugBatches.find((candidate) =>
        matchesWhere(candidate, unique ?? where),
      );
      if (existing) {
        const increment = update["stock"] as { increment?: number } | undefined;
        const patch = { ...update };
        if (increment?.increment !== undefined) patch["stock"] = existing.stock + increment.increment;
        applyData(existing, patch);
        existing.updatedAt = new Date();
        return Promise.resolve({ ...existing });
      }
      const row = {
        ...fakeDrugBatch(),
        ...create,
        id: typeof create["id"] === "string" ? create["id"] : randomUUID(),
        facilityId: typeof create["facilityId"] === "string" ? create["facilityId"] : "fac-1",
      } as FakeDrugBatchRow;
      state.drugBatches.push(row);
      return Promise.resolve({ ...row });
    },
    },
    drugStockMove: {
      create: ({ data }) => {
        const row = {
          id: randomUUID(),
          facilityId: "fac-1",
          drugId: "",
          batchId: null,
          reason: "",
          quantity: 0,
          balanceAfter: null,
          referenceType: null,
          referenceId: null,
          performedById: null,
          notes: null,
          occurredAt: new Date(),
          createdAt: new Date(),
          ...data,
        } as FakeDrugStockMoveRow;
        state.drugStockMoves.push(row);
        return Promise.resolve(row);
      },
    },
    drug: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.drugs.filter((d) => matchesWhere(d, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeDrugRow[]);
      },
    },
    bed: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.beds.filter((b) => matchesWhere(b, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeBedRow[]);
      },
      findFirst: ({ where }) => {
        const bed = state.beds.find((candidate) => matchesWhere(candidate, where));
        if (bed === undefined) return Promise.resolve(null);
        const ward = state.wards.find((candidate) => candidate.id === bed.wardId);
        if (ward === undefined) return Promise.resolve(null);
        return Promise.resolve({ ...bed, ward: { ...ward } });
      },
      updateMany: ({ where, data }) => {
        const matching = state.beds.filter((candidate) => matchesWhere(candidate, where));
        for (const bed of matching) applyData(bed, data);
        return Promise.resolve({ count: matching.length });
      },
      create: ({ data }) => {
        const row = {
          ...fakeBed(),
          ...data,
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as FakeBedRow;
        state.beds.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.beds.find((candidate) => matchesWhere(candidate, where));
        if (row === undefined) return Promise.reject(new Error("Bed not found"));
        applyData(row, data);
        return Promise.resolve({ ...row });
      },
      delete: ({ where }) => {
        const idx = state.beds.findIndex((candidate) => matchesWhere(candidate, where));
        if (idx === -1) return Promise.reject(new Error("Bed not found"));
        const [deleted] = state.beds.splice(idx, 1);
        return Promise.resolve({ ...deleted! });
      },
    },
    ward: {
      findMany: ({ where = {}, orderBy, include }) => {
        // Relations (the ward's beds) are attached before matching, so a
        // relation-filter and the nested `orderBy` both see the complete row.
        const withRelations = state.wards.map((w) => withWardRelations(w, include));
        const filtered = withRelations.filter((w) => matchesWhere(w, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeWardRowWithBeds[]);
      },
      findFirst: ({ where, include }) => {
        const withRelations = state.wards.map((w) => withWardRelations(w, include));
        const row = withRelations.find((candidate) => matchesWhere(candidate, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      create: ({ data }) => {
        const row = {
          ...fakeWard(),
          ...data,
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as FakeWardRow;
        state.wards.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.wards.find((candidate) => matchesWhere(candidate, where));
        if (row === undefined) return Promise.reject(new Error("Ward not found"));
        applyData(row, data);
        return Promise.resolve({ ...row });
      },
      delete: ({ where }) => {
        const idx = state.wards.findIndex((candidate) => matchesWhere(candidate, where));
        if (idx === -1) return Promise.reject(new Error("Ward not found"));
        const [deleted] = state.wards.splice(idx, 1);
        return Promise.resolve({ ...deleted! });
      },
    },
    admission: {
      findFirst: ({ where }) => {
        const row = state.admissions.find((candidate) => matchesWhere(candidate, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      findMany: ({ where = {}, orderBy, take, include }) => {
        const withRelations = state.admissions.map((a) => withAdmissionRelations(a, include));
        const filtered = withRelations.filter((a) => matchesWhere(a, where));
        const ordered = sortRows(filtered, orderBy) as FakeAdmissionRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      // The dashboard counts inbound admissions without loading the rows. Scalar
      // filters only, so no relation attach is needed before matching.
      count: ({ where = {} }) =>
        Promise.resolve(state.admissions.filter((a) => matchesWhere(a, where)).length),
      create: ({ data, include }) => {
        const row = {
          ...fakeAdmission(),
          ...data,
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
        } as unknown as FakeAdmissionRow;
        state.admissions.push(row);
        return Promise.resolve(withAdmissionRelations(row, include));
      },
      update: ({ where, data, include }) => {
        const row = state.admissions.find((candidate) => matchesWhere(candidate, where));
        if (row === undefined) return Promise.reject(new Error("Admission not found"));
        applyData(row, data);
        return Promise.resolve(withAdmissionRelations(row, include));
      },
    },
    vitalReading: {
      findMany: ({ where = {}, orderBy, take }) => {
        // Patient attached before matching, so the `?patient=` relation filter
        // runs as it would in SQL (same shape as the encounter delegate above).
        const withRelations = state.vitalReadings.map((r) =>
          withRequiredPatient(r, `vital reading ${r.id}`),
        );
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeVitalReadingRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    clinicalTask: {
      findFirst: ({ where = {} }: { where?: Row; include?: Row } = {}) => {
        const withRelations = state.clinicalTasks.map((t) =>
          withRequiredPatient(t, `clinical task ${t.id}`),
        );
        const match = withRelations.find((t) => matchesWhere(t, where));
        return Promise.resolve(match ?? null);
      },
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.clinicalTasks.map((t) =>
          withRequiredPatient(t, `clinical task ${t.id}`),
        );
        const filtered = withRelations.filter((t) => matchesWhere(t, where));
        const ordered = sortRows(filtered, orderBy) as FakeClinicalTaskRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      create: ({ data }: { data: Row; include?: Row }) => {
        const row = {
          id: typeof data["id"] === "string" ? data["id"] : "ct-new",
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          patientId: typeof data["patientId"] === "string" ? data["patientId"] : "p-1",
          admissionId: (data["admissionId"] as string | null) ?? null,
          category: String(data["category"] ?? "Blood pressure"),
          taskCount: Number(data["taskCount"] ?? 4),
          interval: String(data["interval"] ?? "4 hourly"),
          intervalMinutes: Number(data["intervalMinutes"] ?? 240),
          startsAt: data["startsAt"] instanceof Date ? data["startsAt"] : new Date(),
          completedCount: Number(data["completedCount"] ?? 0),
          lastReading: (data["lastReading"] as string | null) ?? null,
          lastCompletedAt: (data["lastCompletedAt"] as Date | null) ?? null,
          status: String(data["status"] ?? "Due"),
          dueTimes: [],
          assignedToId: null,
          completedById: null,
          completedAt: (data["completedAt"] as Date | null) ?? null,
        } as unknown as FakeClinicalTaskRow;
        state.clinicalTasks.push(row);
        return Promise.resolve(withRequiredPatient(row, `clinical task ${row.id}`));
      },
      update: ({ where, data }: { where: Row; data: Row; include?: Row }) => {
        const row = state.clinicalTasks.find((candidate) => matchesWhere(candidate, where));
        if (row === undefined) return Promise.reject(new Error("ClinicalTask not found"));
        applyData(row, data);
        return Promise.resolve(withRequiredPatient(row, `clinical task ${row.id}`));
      },
      delete: ({ where }: { where: Row }) => {
        const idx = state.clinicalTasks.findIndex((candidate) => matchesWhere(candidate, where));
        if (idx !== -1) state.clinicalTasks.splice(idx, 1);
        return Promise.resolve();
      },
      count: ({ where = {} }) =>
        Promise.resolve(state.clinicalTasks.filter((t) => matchesWhere(t, where)).length),
    },
    marEntry: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.marEntries.map((m) =>
          withRequiredPatient(m, `MAR entry ${m.id}`),
        );
        const filtered = withRelations.filter((m) => matchesWhere(m, where));
        const ordered = sortRows(filtered, orderBy) as FakeMarEntryRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    fluidEntry: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.fluidEntries.map((f) =>
          withRequiredPatient(f, `fluid entry ${f.id}`),
        );
        const filtered = withRelations.filter((f) => matchesWhere(f, where));
        const ordered = sortRows(filtered, orderBy) as FakeFluidEntryRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    specialEvent: {
      findMany: ({ where = {}, orderBy, take }) => {
        // Nullable patient: a ward-level event resolves to null and is simply
        // filtered out by a relation condition, as SQL would filter it.
        const withRelations = state.specialEvents.map((e) => withSpecialEventPatient(e));
        const filtered = withRelations.filter((e) => matchesWhere(e, where));
        const ordered = sortRows(filtered, orderBy) as FakeSpecialEventRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    labRequest: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Patient + results attached before matching, so relation filters and
        // the nested sub-query both see the complete row, as SQL would.
        const withRelations = state.labRequests.map((r) => withLabRequestRelations(r, include));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeLabRequestRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      count: ({ where = {} }) =>
        Promise.resolve(state.labRequests.filter((r) => matchesWhere(r, where)).length),
    },
    imagingRequest: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Patient + attachments attached before matching, same shape as above.
        const withRelations = state.imagingRequests.map((r) => withImagingRequestRelations(r, include));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeImagingRequestRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      count: ({ where = {} }) =>
        Promise.resolve(state.imagingRequests.filter((r) => matchesWhere(r, where)).length),
    },
    prescription: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Patient + lines attached before matching, same shape as above.
        const withRelations = state.prescriptions.map((r) => withPrescriptionRelations(r, include));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakePrescriptionRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      count: ({ where = {} }) =>
        Promise.resolve(state.prescriptions.filter((r) => matchesWhere(r, where)).length),
    },
    procedureRequest: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Patient + five child lists attached before matching, same shape.
        const withRelations = state.procedureRequests.map((r) => withProcedureRequestRelations(r, include));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeProcedureRequestRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      count: ({ where = {} }) =>
        Promise.resolve(state.procedureRequests.filter((r) => matchesWhere(r, where)).length),
    },
    consumableRequest: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Patient attached before matching, same shape as above.
        const withRelations = state.consumableRequests.map((r) => withConsumableRequestRelations(r, include));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeConsumableRequestRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    billLine: {
      findMany: ({ where = {}, orderBy, take }) => {
        // Patient attached before matching, so the `?patient=` relation filter
        // and the `voidedAt: null` predicate run as they do in SQL.
        const withRelations = state.billLines.map((r) => withBillLinePatient(r));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeBillLineRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      findFirst: ({ where }) => {
        const row = state.billLines
          .map((billLine) => withBillLinePatient(billLine))
          .find((billLine) => matchesWhere(billLine, where));
        return Promise.resolve(row ?? null);
      },
      create: ({ data }) => {
        const now = new Date();
        const row: FakeBillLineRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          patientId: typeof data["patientId"] === "string" ? data["patientId"] : "p-1",
          encounterId: typeof data["encounterId"] === "string" ? data["encounterId"] : null,
          admissionId: typeof data["admissionId"] === "string" ? data["admissionId"] : null,
          clinicId: typeof data["clinicId"] === "string" ? data["clinicId"] : null,
          category: typeof data["category"] === "string" ? data["category"] : "Misc",
          serviceCentre:
            typeof data["serviceCentre"] === "string" ? data["serviceCentre"] : "General",
          description: typeof data["description"] === "string" ? data["description"] : "",
          quantity: typeof data["quantity"] === "number" ? data["quantity"] : 1,
          unitPrice: typeof data["unitPrice"] === "number" ? data["unitPrice"] : 0,
          discount: typeof data["discount"] === "number" ? data["discount"] : 0,
          amount: typeof data["amount"] === "number" ? data["amount"] : 0,
          orderedAt: data["orderedAt"] instanceof Date ? data["orderedAt"] : now,
          billed: typeof data["billed"] === "boolean" ? data["billed"] : false,
          billedAt: data["billedAt"] instanceof Date ? data["billedAt"] : null,
          invoiceId: typeof data["invoiceId"] === "string" ? data["invoiceId"] : null,
          claimId: typeof data["claimId"] === "string" ? data["claimId"] : null,
          sourceType: typeof data["sourceType"] === "string" ? data["sourceType"] : null,
          sourceId: typeof data["sourceId"] === "string" ? data["sourceId"] : null,
          tab: typeof data["tab"] === "string" ? data["tab"] : "Unbilled",
          voidedAt: data["voidedAt"] instanceof Date ? data["voidedAt"] : null,
          voidReason: typeof data["voidReason"] === "string" ? data["voidReason"] : null,
          createdAt: data["createdAt"] instanceof Date ? data["createdAt"] : now,
          updatedAt: data["updatedAt"] instanceof Date ? data["updatedAt"] : now,
        };
        state.billLines.push(row);
        return Promise.resolve(withBillLinePatient(row));
      },
    },
    feeItem: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.feeItems.filter((f) => matchesWhere(f, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeFeeItemRow[]);
      },
      findFirst: ({ where }) => {
        const row = state.feeItems.find((f) => matchesWhere(f, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      create: ({ data }) => {
        const now = new Date();
        const row: FakeFeeItemRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          code: String(data["code"]),
          name: String(data["name"]),
          category: String(data["category"]),
          groupName: data["groupName"] === undefined ? null : (data["groupName"] as string | null),
          unitPrice: Number(data["unitPrice"]),
          active: data["active"] === undefined ? true : Boolean(data["active"]),
          sortOrder: data["sortOrder"] === undefined ? 0 : Number(data["sortOrder"]),
          createdAt: (data["createdAt"] as Date | undefined) ?? now,
          updatedAt: (data["updatedAt"] as Date | undefined) ?? now,
        };
        state.feeItems.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.feeItems.find((f) => f.id === where.id);
        if (row === undefined) throw new Error("fake-db: feeItem.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve({ ...row });
      },
      delete: ({ where }) => {
        const index = state.feeItems.findIndex((f) => f.id === where.id);
        const removed = index === -1 ? undefined : state.feeItems[index];
        if (removed === undefined) throw new Error("fake-db: feeItem.delete matched no row");
        state.feeItems.splice(index, 1);
        return Promise.resolve({ ...removed });
      },
    },
    inventoryItem: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.inventoryItems.filter((i) => matchesWhere(i, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeInventoryItemRow[]);
      },
      findFirst: ({ where }) => {
        const row = state.inventoryItems.find((i) => matchesWhere(i, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      create: ({ data }) => {
        const now = new Date();
        const row: FakeInventoryItemRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          code: String(data["code"]),
          name: String(data["name"]),
          category: data["category"] === undefined ? null : (data["category"] as string | null),
          unit: typeof data["unit"] === "string" ? data["unit"] : "Unit",
          unitCost: data["unitCost"] === undefined ? 0 : Number(data["unitCost"]),
          reorderLevel: data["reorderLevel"] === undefined ? 0 : Number(data["reorderLevel"]),
          active: data["active"] === undefined ? true : Boolean(data["active"]),
          createdAt: (data["createdAt"] as Date | undefined) ?? now,
          updatedAt: (data["updatedAt"] as Date | undefined) ?? now,
        };
        state.inventoryItems.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.inventoryItems.find((i) => i.id === where.id);
        if (row === undefined) throw new Error("fake-db: inventoryItem.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve({ ...row });
      },
      delete: ({ where }) => {
        const index = state.inventoryItems.findIndex((i) => i.id === where.id);
        const removed = index === -1 ? undefined : state.inventoryItems[index];
        if (removed === undefined) throw new Error("fake-db: inventoryItem.delete matched no row");
        state.inventoryItems.splice(index, 1);
        return Promise.resolve({ ...removed });
      },
    },
    inventoryStore: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.inventoryStores.filter((s) => matchesWhere(s, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeInventoryStoreRow[]);
      },
      findFirst: ({ where }) => {
        const row = state.inventoryStores.find((s) => matchesWhere(s, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      create: ({ data }) => {
        const now = new Date();
        const row: FakeInventoryStoreRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          code: String(data["code"]),
          name: String(data["name"]),
          location: data["location"] === undefined ? null : (data["location"] as string | null),
          active: data["active"] === undefined ? true : Boolean(data["active"]),
          createdAt: (data["createdAt"] as Date | undefined) ?? now,
          updatedAt: (data["updatedAt"] as Date | undefined) ?? now,
        };
        state.inventoryStores.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.inventoryStores.find((s) => s.id === where.id);
        if (row === undefined) throw new Error("fake-db: inventoryStore.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve({ ...row });
      },
      delete: ({ where }) => {
        const index = state.inventoryStores.findIndex((s) => s.id === where.id);
        const removed = index === -1 ? undefined : state.inventoryStores[index];
        if (removed === undefined) throw new Error("fake-db: inventoryStore.delete matched no row");
        state.inventoryStores.splice(index, 1);
        return Promise.resolve({ ...removed });
      },
    },
    inventorySupplier: {
      findMany: ({ where = {}, orderBy }) => {
        const filtered = state.inventorySuppliers.filter((s) => matchesWhere(s, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeInventorySupplierRow[]);
      },
      findFirst: ({ where }) => {
        const row = state.inventorySuppliers.find((s) => matchesWhere(s, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      create: ({ data }) => {
        const now = new Date();
        const row: FakeInventorySupplierRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          code: String(data["code"]),
          name: String(data["name"]),
          phone: data["phone"] === undefined ? null : (data["phone"] as string | null),
          email: data["email"] === undefined ? null : (data["email"] as string | null),
          address: data["address"] === undefined ? null : (data["address"] as string | null),
          active: data["active"] === undefined ? true : Boolean(data["active"]),
          createdAt: (data["createdAt"] as Date | undefined) ?? now,
          updatedAt: (data["updatedAt"] as Date | undefined) ?? now,
        };
        state.inventorySuppliers.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({ where, data }) => {
        const row = state.inventorySuppliers.find((s) => s.id === where.id);
        if (row === undefined) throw new Error("fake-db: inventorySupplier.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve({ ...row });
      },
      delete: ({ where }) => {
        const index = state.inventorySuppliers.findIndex((s) => s.id === where.id);
        const removed = index === -1 ? undefined : state.inventorySuppliers[index];
        if (removed === undefined) throw new Error("fake-db: inventorySupplier.delete matched no row");
        state.inventorySuppliers.splice(index, 1);
        return Promise.resolve({ ...removed });
      },
    },
    inventoryStockLevel: {
      findMany: ({ where = {}, orderBy }) => {
        const withRelations = state.inventoryStockLevels.map((l) => withStockLevelRelations(l));
        const filtered = withRelations.filter((l) => matchesWhere(l, where));
        return Promise.resolve(sortRows(filtered, orderBy) as FakeInventoryStockLevelRowWithRelations[]);
      },
      findFirst: ({ where }) => {
        const row = state.inventoryStockLevels.find((l) => matchesWhere(l, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      upsert: ({ where, create, update }) => {
        const key = (where["facilityId_itemId_storeId"] ?? {}) as Row;
        const existing = state.inventoryStockLevels.find(
          (l) =>
            l.facilityId === key["facilityId"] &&
            l.itemId === key["itemId"] &&
            l.storeId === key["storeId"],
        );
        if (existing !== undefined) {
          applyData(existing, update);
          existing.updatedAt = new Date();
          return Promise.resolve({ ...existing });
        }
        const row: FakeInventoryStockLevelRow = {
          id: typeof create["id"] === "string" ? create["id"] : randomUUID(),
          facilityId: String(create["facilityId"]),
          itemId: String(create["itemId"]),
          storeId: String(create["storeId"]),
          quantity: Number(create["quantity"] ?? 0),
          updatedAt: new Date(),
        };
        state.inventoryStockLevels.push(row);
        return Promise.resolve({ ...row });
      },
    },
    inventoryStockMove: {
      create: ({ data }) => {
        const row: FakeInventoryStockMoveRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          itemId: String(data["itemId"]),
          storeId: String(data["storeId"]),
          reason: String(data["reason"]),
          quantity: Number(data["quantity"]),
          balanceAfter: data["balanceAfter"] === undefined ? null : Number(data["balanceAfter"]),
          referenceType:
            data["referenceType"] === undefined ? null : (data["referenceType"] as string | null),
          referenceId: data["referenceId"] === undefined ? null : (data["referenceId"] as string | null),
          performedById:
            data["performedById"] === undefined ? null : (data["performedById"] as string | null),
          notes: data["notes"] === undefined ? null : (data["notes"] as string | null),
          occurredAt: new Date(data["occurredAt"] as Date | string),
          createdAt: (data["createdAt"] as Date | undefined) ?? new Date(),
        };
        state.inventoryStockMoves.push(row);
        return Promise.resolve(withStockMoveRelations(row));
      },
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.inventoryStockMoves.map((m) => withStockMoveRelations(m));
        const filtered = withRelations.filter((m) => matchesWhere(m, where));
        const ordered = sortRows(filtered, orderBy) as FakeInventoryStockMoveRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    invoice: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.invoices.map((r) => withInvoicePatient(r));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeInvoiceRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      findFirst: ({ where = {}, include }: { where?: Row; include?: Row } = {}) => {
        const baseRow = state.invoices
          .map((invoice) => withInvoicePatient(invoice))
          .find((invoice) => matchesWhere(invoice, where));
        if (!baseRow) return Promise.resolve(null);
        if (include) {
          const row: any = { ...baseRow };
          const inc = include as Record<string, any>;
          if (inc.lines) {
            row.lines = state.billLines.filter(
              (l) =>
                l.invoiceId === baseRow.id &&
                (inc.lines.where?.voidedAt === null ? l.voidedAt === null : true),
            );
          }
          if (inc.payments) {
            row.payments = state.payments.filter(
              (p) =>
                p.invoiceId === baseRow.id &&
                (inc.payments.where?.reversedAt === null ? p.reversedAt === null : true),
            );
          }
          if (inc.claims) {
            row.claims = state.claims.filter((c) => c.invoiceId === baseRow.id);
          }
          return Promise.resolve(row);
        }
        return Promise.resolve(baseRow);
      },
      update: ({ where, data }) => {
        const row = state.invoices.find((invoice) => invoice.id === where.id);
        if (row === undefined) throw new Error("fake-db: invoice.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve(withInvoicePatient(row));
      },
    },
    claim: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.claims.map((r) => withClaimPatient(r));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeClaimRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      count: ({ where = {} }) =>
        Promise.resolve(state.claims.filter((r) => matchesWhere(r, where)).length),
    },
    physiotherapySession: {
      findFirst: ({ where = {} }: { where?: Row; include?: Row } = {}) => {
        const withRelations = state.physiotherapySessions.map((r) =>
          withPhysiotherapySessionPatient(r),
        );
        const match = withRelations.find((r) => matchesWhere(r, where));
        return Promise.resolve(match ?? null);
      },
      findMany: ({ where = {}, orderBy, take }) => {
        // Patient attached before matching, so the `?patient=` relation filter
        // runs as it would in SQL.
        const withRelations = state.physiotherapySessions.map((r) =>
          withPhysiotherapySessionPatient(r),
        );
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakePhysiotherapySessionRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      create: ({ data }: { data: Row; include?: Row }) => {
        const row = {
          id: typeof data["id"] === "string" ? data["id"] : "pt-new",
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          physiotherapyId: String(data["physiotherapyId"] ?? "PT/26/10/0001"),
          patientId: String(data["patientId"] ?? "p-1"),
          therapistId: (data["therapistId"] as string | null) ?? null,
          bookedAt: data["bookedAt"] instanceof Date ? data["bookedAt"] : new Date(),
          sessionsAvailable: Number(data["sessionsAvailable"] ?? 5),
          sessionsUsed: Number(data["sessionsUsed"] ?? 0),
          sessionNotes: Array.isArray(data["sessionNotes"]) ? data["sessionNotes"] : [],
          dischargedAt: (data["dischargedAt"] as Date | null) ?? null,
          outcome: (data["outcome"] as string | null) ?? null,
          notes: (data["notes"] as string | null) ?? null,
        } as unknown as FakePhysiotherapySessionRow;
        state.physiotherapySessions.push(row);
        return Promise.resolve(withPhysiotherapySessionPatient(row));
      },
      update: ({ where, data }: { where: Row; data: Row; include?: Row }) => {
        const row = state.physiotherapySessions.find((candidate) => matchesWhere(candidate, where));
        if (row === undefined) return Promise.reject(new Error("PhysiotherapySession not found"));
        applyData(row, data);
        return Promise.resolve(withPhysiotherapySessionPatient(row));
      },
      delete: ({ where }: { where: Row }) => {
        const idx = state.physiotherapySessions.findIndex((candidate) => matchesWhere(candidate, where));
        if (idx !== -1) state.physiotherapySessions.splice(idx, 1);
        return Promise.resolve();
      },
    },
    antenatalEnrollment: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.antenatalEnrollments.map((r) =>
          withAntenatalEnrollmentPatient(r),
        );
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeAntenatalEnrollmentRowWithPatient[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      upsert: ({ where, create, update }) => {
        let row = state.antenatalEnrollments.find((candidate) => matchesWhere(candidate, where));
        if (row === undefined) {
          row = {
            id: typeof create["id"] === "string" ? create["id"] : "anc-new",
            facilityId: typeof create["facilityId"] === "string" ? create["facilityId"] : "fac-1",
            patientId: String(create["patientId"]),
            bookedAt: create["bookedAt"] instanceof Date ? create["bookedAt"] : new Date(),
            reason: String(create["reason"] ?? "Routine"),
            complicationNote: (create["complicationNote"] as string | null) ?? null,
            obstetricianId: (create["obstetricianId"] as string | null) ?? null,
            obstetricianName: String(create["obstetricianName"] ?? "Dr. Obstetrician"),
            lmp: create["lmp"] instanceof Date ? create["lmp"] : null,
            lmpSource: String(create["lmpSource"] ?? "Patient"),
            edd: create["edd"] instanceof Date ? create["edd"] : new Date(),
            fatherName: String(create["fatherName"] ?? "Not specified"),
            fatherPhone: String(create["fatherPhone"] ?? "—"),
            fatherBloodGroup: (create["fatherBloodGroup"] as string | null) ?? null,
            gravida: typeof create["gravida"] === "number" ? create["gravida"] : null,
            para: typeof create["para"] === "number" ? create["para"] : null,
            miscarriages: typeof create["miscarriages"] === "number" ? create["miscarriages"] : null,
            packagePlan: (create["packagePlan"] as string | null) ?? null,
            visits: Array.isArray(create["visits"]) ? create["visits"] : [],
            outcomeRecorded: false,
            outcome: null,
            outcomeAt: null,
          } as FakeAntenatalEnrollmentRow;
          state.antenatalEnrollments.push(row);
        } else {
          applyData(row, update);
        }
        return Promise.resolve(withAntenatalEnrollmentPatient(row));
      },
    },
    medicalReport: {
      findMany: ({ where = {}, orderBy, take, include }) => {
        // Patient + notes + company attached before matching, so relation
        // filters and the nested `notes` sub-query both see the complete row.
        const withRelations = state.medicalReports.map((r) => withMedicalReportRelations(r, include));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeMedicalReportRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      create: ({ data, include }) => {
        const row = fakeMedicalReport(data as Partial<FakeMedicalReportRow>);
        state.medicalReports.push(row);
        return Promise.resolve(withMedicalReportRelations(row, include));
      },
    },
    referral: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.referrals.map((r) => withReferralCompanyRelation(r));
        const filtered = withRelations.filter((r) => matchesWhere(r, where));
        const ordered = sortRows(filtered, orderBy) as FakeReferralRowWithCompany[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
    },
    facility: {
      findUnique: ({ where, select }) => {
        const row = state.facilities.find((f) => f.id === where["id"]);
        if (row === undefined) return Promise.resolve(null);
        if (select === undefined) return Promise.resolve({ ...row });
        const out: Row = {};
        for (const key of Object.keys(select)) if (select[key]) out[key] = row[key];
        return Promise.resolve(out);
      },
      update: ({ where, data }) => {
        const row = state.facilities.find((f) => f.id === where.id);
        if (!row) throw new Error("fake-db: facility.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve({ ...row });
      },
    },
    payment: {
      findMany: ({ where = {}, orderBy, take }) => {
        const withRelations = state.payments.map((p) => withPaymentRelations(p));
        const filtered = withRelations.filter((p) => matchesWhere(p, where));
        const ordered = sortRows(filtered, orderBy) as FakePaymentRowWithRelations[];
        return Promise.resolve(take === undefined ? ordered : ordered.slice(0, take));
      },
      findFirst: ({ where = {} }) => {
        const row = state.payments
          .map((payment) => withPaymentRelations(payment))
          .find((payment) => matchesWhere(payment, where));
        return Promise.resolve(row ?? null);
      },
      create: ({ data }) => {
        const row: FakePaymentRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          invoiceId: typeof data["invoiceId"] === "string" ? data["invoiceId"] : null,
          patientId: String(data["patientId"]),
          amount: Number(data["amount"]),
          method: String(data["method"]),
          reference: data["reference"] === undefined ? null : (data["reference"] as string | null),
          receivedById:
            data["receivedById"] === undefined ? null : (data["receivedById"] as string | null),
          receivedAt: new Date(data["receivedAt"] as Date | string),
          reversedAt: null,
          createdAt: new Date(),
        };
        state.payments.push(row);
        return Promise.resolve(withPaymentRelations(row));
      },
    },
    paymentAllocation: {
      create: ({ data }) => {
        const row: FakePaymentAllocationRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          paymentId: String(data["paymentId"]),
          invoiceId: String(data["invoiceId"]),
          amount: Number(data["amount"]),
          createdAt: (data["createdAt"] as Date | undefined) ?? new Date(),
        };
        state.paymentAllocations.push(row);
        return Promise.resolve({ ...row });
      },
    },
    paymentTransaction: {
      create: ({ data }) => {
        const now = new Date();
        const row: FakePaymentTransactionRow = {
          id: typeof data["id"] === "string" ? data["id"] : randomUUID(),
          facilityId: typeof data["facilityId"] === "string" ? data["facilityId"] : "fac-1",
          invoiceId: data["invoiceId"] === undefined ? null : (data["invoiceId"] as string | null),
          patientId: data["patientId"] === undefined ? null : (data["patientId"] as string | null),
          provider: String(data["provider"]),
          providerReference: String(data["providerReference"]),
          providerTransactionId:
            data["providerTransactionId"] === undefined
              ? null
              : (data["providerTransactionId"] as string | null),
          amount: Number(data["amount"]),
          currency: typeof data["currency"] === "string" ? data["currency"] : "NGN",
          status: String(data["status"]),
          authorizationUrl:
            data["authorizationUrl"] === undefined ? null : (data["authorizationUrl"] as string | null),
          accessCode: data["accessCode"] === undefined ? null : (data["accessCode"] as string | null),
          channel: data["channel"] === undefined ? null : (data["channel"] as string | null),
          gatewayResponse:
            data["gatewayResponse"] === undefined ? null : (data["gatewayResponse"] as string | null),
          failureReason:
            data["failureReason"] === undefined ? null : (data["failureReason"] as string | null),
          paymentId: data["paymentId"] === undefined ? null : (data["paymentId"] as string | null),
          initiatedById:
            data["initiatedById"] === undefined ? null : (data["initiatedById"] as string | null),
          metadata: data["metadata"] ?? null,
          paidAt: data["paidAt"] === undefined ? null : (data["paidAt"] as Date | null),
          createdAt: (data["createdAt"] as Date | undefined) ?? now,
          updatedAt: now,
        };
        state.paymentTransactions.push(row);
        return Promise.resolve({ ...row });
      },
      findFirst: ({ where }) => {
        const row = state.paymentTransactions.find((t) => matchesWhere(t, where));
        return Promise.resolve(row === undefined ? null : { ...row });
      },
      update: ({ where, data }) => {
        const row = state.paymentTransactions.find((t) => t.id === where.id);
        if (!row) throw new Error("fake-db: paymentTransaction.update matched no row");
        applyData(row, data);
        row.updatedAt = new Date();
        return Promise.resolve({ ...row });
      },
    },
    $transaction: (arg: unknown) => {
      if (typeof arg === "function") return (arg as (tx: FakeDb["client"]) => Promise<unknown>)(client);
      throw new Error("fake-db: only interactive $transaction is implemented");
    },
    $queryRaw: (...args: unknown[]) => {
      const strings = args[0];
      const text = Array.isArray(strings) ? (strings as string[]).join(" ") : String(strings);
      // `nextBusinessId` is the only raw tagged query the platform issues in a
      // write path. It is one `INSERT … ON CONFLICT … RETURNING current`; the
      // fake answers with the next value for the (facility, series, period,
      // periodKey) key, ignoring the throwaway `id` the template interpolates.
      if (text.includes("id_counters")) {
        const values = args.slice(1);
        const key = values.slice(1, 5).map((v) => String(v)).join("|");
        const current = (idCounters.get(key) ?? 0) + 1;
        idCounters.set(key, current);
        return Promise.resolve([{ current }]);
      }
      return Promise.resolve([]);
    },
    $executeRaw: () => Promise.resolve([]),
    // `withTenantTransaction` opens with `SET LOCAL ROLE` + `set_config`, both
    // through the raw API. The fake never runs SQL, but the methods have to
    // EXIST: a missing one throws inside every tenant transaction and turns a
    // green router into a 500.
    $queryRawUnsafe: () => Promise.resolve([]),
    $executeRawUnsafe: () => Promise.resolve(0),
  };

  return {
    client,
    state,
    reset(seed: FakeSeed = {}): void {
      state.users.length = 0;
      state.sessions.length = 0;
      state.memberships.length = 0;
      state.audit.length = 0;
      state.patients.length = 0;
      state.allergens.length = 0;
      state.clinics.length = 0;
      state.resources.length = 0;
      state.referralCompanies.length = 0;
      state.appointments.length = 0;
      state.drugs.length = 0;
      state.drugBatches.length = 0;
      state.drugStockMoves.length = 0;
      state.medicalHistory.length = 0;
      state.wards.length = 0;
      state.beds.length = 0;
      state.admissions.length = 0;
      state.encounters.length = 0;
      state.vitalReadings.length = 0;
      state.clinicalTasks.length = 0;
      state.marEntries.length = 0;
      state.fluidEntries.length = 0;
      state.specialEvents.length = 0;
      state.labRequests.length = 0;
      state.labResults.length = 0;
      state.imagingRequests.length = 0;
      state.attachments.length = 0;
      state.prescriptions.length = 0;
      state.prescriptionLines.length = 0;
      state.procedureRequests.length = 0;
      state.procedureResources.length = 0;
      state.procedureConsumables.length = 0;
      state.procedureMedications.length = 0;
      state.procedureNotes.length = 0;
      state.consumableRequests.length = 0;
      state.billLines.length = 0;
      state.invoices.length = 0;
      state.claims.length = 0;
      state.physiotherapySessions.length = 0;
      state.antenatalEnrollments.length = 0;
      state.medicalReports.length = 0;
      state.medicalReportNotes.length = 0;
      state.referrals.length = 0;
      state.feeItems.length = 0;
      state.inventoryItems.length = 0;
      state.inventoryStores.length = 0;
      state.inventorySuppliers.length = 0;
      state.inventoryStockLevels.length = 0;
      state.inventoryStockMoves.length = 0;
      state.facilities.length = 0;
      state.payments.length = 0;
      state.paymentAllocations.length = 0;
      state.paymentTransactions.length = 0;
      idCounters.clear();
      state.users.push(...(seed.users ?? []));
      state.sessions.push(...(seed.sessions ?? []));
      state.memberships.push(...(seed.memberships ?? []));
      state.patients.push(...(seed.patients ?? []));
      state.allergens.push(...(seed.allergens ?? []));
      state.clinics.push(...(seed.clinics ?? []));
      state.resources.push(...(seed.resources ?? []));
      state.referralCompanies.push(...(seed.referralCompanies ?? []));
      state.appointments.push(...(seed.appointments ?? []));
      state.drugs.push(...(seed.drugs ?? []));
      state.drugBatches.push(...(seed.drugBatches ?? []));
      state.drugStockMoves.push(...(seed.drugStockMoves ?? []));
      state.medicalHistory.push(...(seed.medicalHistory ?? []));
      state.wards.push(...(seed.wards ?? []));
      state.beds.push(...(seed.beds ?? []));
      state.admissions.push(...(seed.admissions ?? []));
      state.encounters.push(...(seed.encounters ?? []));
      state.vitalReadings.push(...(seed.vitalReadings ?? []));
      state.clinicalTasks.push(...(seed.clinicalTasks ?? []));
      state.marEntries.push(...(seed.marEntries ?? []));
      state.fluidEntries.push(...(seed.fluidEntries ?? []));
      state.specialEvents.push(...(seed.specialEvents ?? []));
      state.labRequests.push(...(seed.labRequests ?? []));
      state.labResults.push(...(seed.labResults ?? []));
      state.imagingRequests.push(...(seed.imagingRequests ?? []));
      state.attachments.push(...(seed.attachments ?? []));
      state.prescriptions.push(...(seed.prescriptions ?? []));
      state.prescriptionLines.push(...(seed.prescriptionLines ?? []));
      state.procedureRequests.push(...(seed.procedureRequests ?? []));
      state.procedureResources.push(...(seed.procedureResources ?? []));
      state.procedureConsumables.push(...(seed.procedureConsumables ?? []));
      state.procedureMedications.push(...(seed.procedureMedications ?? []));
      state.procedureNotes.push(...(seed.procedureNotes ?? []));
      state.consumableRequests.push(...(seed.consumableRequests ?? []));
      state.billLines.push(...(seed.billLines ?? []));
      state.invoices.push(...(seed.invoices ?? []));
      state.claims.push(...(seed.claims ?? []));
      state.physiotherapySessions.push(...(seed.physiotherapySessions ?? []));
      state.antenatalEnrollments.push(...(seed.antenatalEnrollments ?? []));
      state.medicalReports.push(...(seed.medicalReports ?? []));
      state.medicalReportNotes.push(...(seed.medicalReportNotes ?? []));
      state.referrals.push(...(seed.referrals ?? []));
      state.feeItems.push(...(seed.feeItems ?? []));
      state.inventoryItems.push(...(seed.inventoryItems ?? []));
      state.inventoryStores.push(...(seed.inventoryStores ?? []));
      state.inventorySuppliers.push(...(seed.inventorySuppliers ?? []));
      state.inventoryStockLevels.push(...(seed.inventoryStockLevels ?? []));
      state.inventoryStockMoves.push(...(seed.inventoryStockMoves ?? []));
      state.facilities.push(...(seed.facilities ?? []));
      state.payments.push(...(seed.payments ?? []));
      state.paymentAllocations.push(...(seed.paymentAllocations ?? []));
      state.paymentTransactions.push(...(seed.paymentTransactions ?? []));
    },
  };
}

/** One database per test file: vitest isolates modules per file. */
export const db = createFakeDb();