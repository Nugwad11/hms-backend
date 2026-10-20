-- ═══════════════════════════════════════════════════════════════════════════
--  0008 — staff shifts and blood bank
--
--  HAND-WRITTEN and IDEMPOTENT.
--  Contents:
--    1. staff_shifts        — staff shift schedules & duty roster
--    2. transfusion_requests — blood transfusion orders from inpatient, surgery, emergency
--    3. blood_units         — blood inventory units and bag tracking
--    4. indexes, unique constraints, and foreign keys
--    5. row-level security & grants for hms_app
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. staff_shifts ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "staff_shifts" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "shiftType" VARCHAR(32) NOT NULL,
    "startTime" VARCHAR(32) NOT NULL,
    "endTime" VARCHAR(32) NOT NULL,
    "station" VARCHAR(128) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'scheduled',
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_shifts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "staff_shifts_facilityId_date_idx"
  ON "staff_shifts"("facilityId", "date");
CREATE INDEX IF NOT EXISTS "staff_shifts_facilityId_departmentId_date_idx"
  ON "staff_shifts"("facilityId", "departmentId", "date");
CREATE INDEX IF NOT EXISTS "staff_shifts_facilityId_userId_date_idx"
  ON "staff_shifts"("facilityId", "userId", "date");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_shifts_facilityId_fkey') THEN
    ALTER TABLE "staff_shifts" ADD CONSTRAINT "staff_shifts_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_shifts_userId_fkey') THEN
    ALTER TABLE "staff_shifts" ADD CONSTRAINT "staff_shifts_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_shifts_departmentId_fkey') THEN
    ALTER TABLE "staff_shifts" ADD CONSTRAINT "staff_shifts_departmentId_fkey"
      FOREIGN KEY ("departmentId") REFERENCES "departments"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;


-- ── 2. transfusion_requests ──────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "transfusion_requests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "encounterId" UUID,
    "admissionId" UUID,
    "procedureRequestId" UUID,
    "bloodGroup" VARCHAR(8) NOT NULL,
    "component" VARCHAR(64) NOT NULL,
    "unitsRequested" INTEGER NOT NULL DEFAULT 1,
    "unitsIssued" INTEGER NOT NULL DEFAULT 0,
    "priority" VARCHAR(32) NOT NULL DEFAULT 'Routine',
    "reason" TEXT,
    "requestingDoctorId" UUID,
    "departmentId" UUID,
    "crossMatchStatus" VARCHAR(32) NOT NULL DEFAULT 'Cross-Matching',
    "status" VARCHAR(32) NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfusion_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "transfusion_requests_facilityId_status_idx"
  ON "transfusion_requests"("facilityId", "status");
CREATE INDEX IF NOT EXISTS "transfusion_requests_facilityId_patientId_idx"
  ON "transfusion_requests"("facilityId", "patientId");
CREATE INDEX IF NOT EXISTS "transfusion_requests_facilityId_crossMatchStatus_idx"
  ON "transfusion_requests"("facilityId", "crossMatchStatus");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_facilityId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_patientId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_patientId_fkey"
      FOREIGN KEY ("patientId") REFERENCES "patients"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_encounterId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_encounterId_fkey"
      FOREIGN KEY ("encounterId") REFERENCES "encounters"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_admissionId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_admissionId_fkey"
      FOREIGN KEY ("admissionId") REFERENCES "admissions"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_procedureRequestId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_procedureRequestId_fkey"
      FOREIGN KEY ("procedureRequestId") REFERENCES "procedure_requests"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_requestingDoctorId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_requestingDoctorId_fkey"
      FOREIGN KEY ("requestingDoctorId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transfusion_requests_departmentId_fkey') THEN
    ALTER TABLE "transfusion_requests" ADD CONSTRAINT "transfusion_requests_departmentId_fkey"
      FOREIGN KEY ("departmentId") REFERENCES "departments"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;


-- ── 3. blood_units ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "blood_units" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "bagId" VARCHAR(64) NOT NULL,
    "bloodGroup" VARCHAR(8) NOT NULL,
    "component" VARCHAR(64) NOT NULL,
    "volumeMl" INTEGER NOT NULL DEFAULT 450,
    "collectionDate" DATE NOT NULL,
    "expiryDate" DATE NOT NULL,
    "storageLocation" VARCHAR(128) NOT NULL,
    "screeningStatus" VARCHAR(32) NOT NULL DEFAULT 'Cleared',
    "status" VARCHAR(32) NOT NULL DEFAULT 'available',
    "donorCode" VARCHAR(64),
    "reservedForPatientId" UUID,
    "transfusionRequestId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_units_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "blood_units_facilityId_bagId_key"
  ON "blood_units"("facilityId", "bagId");
CREATE INDEX IF NOT EXISTS "blood_units_facilityId_bloodGroup_status_idx"
  ON "blood_units"("facilityId", "bloodGroup", "status");
CREATE INDEX IF NOT EXISTS "blood_units_facilityId_status_idx"
  ON "blood_units"("facilityId", "status");
CREATE INDEX IF NOT EXISTS "blood_units_facilityId_transfusionRequestId_idx"
  ON "blood_units"("facilityId", "transfusionRequestId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'blood_units_facilityId_fkey') THEN
    ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'blood_units_reservedForPatientId_fkey') THEN
    ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_reservedForPatientId_fkey"
      FOREIGN KEY ("reservedForPatientId") REFERENCES "patients"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'blood_units_transfusionRequestId_fkey') THEN
    ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_transfusionRequestId_fkey"
      FOREIGN KEY ("transfusionRequestId") REFERENCES "transfusion_requests"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;


-- ── 4. row-level security ───────────────────────────────────────────────────

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['staff_shifts', 'transfusion_requests', 'blood_units']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', target || '_tenant_isolation', target);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("facilityId" = app.current_facility()) '
      'WITH CHECK ("facilityId" = app.current_facility())',
      target || '_tenant_isolation', target
    );
  END LOOP;
END $$;

-- ── 5. grants ───────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES
      ON TABLE "staff_shifts", "transfusion_requests", "blood_units"
      TO hms_app;
  END IF;
END $$;
