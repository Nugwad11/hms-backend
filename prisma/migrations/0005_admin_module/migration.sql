-- ═══════════════════════════════════════════════════════════════════════════
--  0005 — admin module: departments, user categories, membership links
--
--  HAND-WRITTEN and IDEMPOTENT. `prisma migrate deploy` never re-runs an applied
--  migration, so the already-live database needs this incremental file even
--  though a regenerated 0001 also carries the two tables for fresh databases.
--  Every statement is guarded, so applying this to a database that already has
--  the shape (a fresh replay: 0001 → 0003 → this) is a no-op, not an error.
--
--  Contents
--    1. departments     — tenant-scoped staff departments
--    2. user_categories — tenant-scoped, configurable staff categories
--    3. user_facilities."departmentId" / "categoryId" (nullable: the invite
--       flow requires them, the column keeps existing memberships valid)
--    4. indexes, unique constraints and foreign keys
--    5. row-level security, mirroring 0003's policy for both new tables
--
--  No CHECK constraints are added here on purpose: these tables carry no status
--  vocabulary (only a boolean `active`), so 0002 and status-constraints.test.ts
--  stay untouched.
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 1. departments ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "departments" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);


-- ── 2. user_categories ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "user_categories" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_categories_pkey" PRIMARY KEY ("id")
);


-- ── 3. membership link columns ──────────────────────────────────────────────

-- Nullable so existing memberships survive the migration. The admin invite flow
-- enforces "every staff member has a department" at the API boundary; a NOT NULL
-- column would need a fabricated default for the demo seed and would make a
-- future department deletion impossible without touching the membership.
ALTER TABLE "user_facilities" ADD COLUMN IF NOT EXISTS "departmentId" UUID;
ALTER TABLE "user_facilities" ADD COLUMN IF NOT EXISTS "categoryId" UUID;


-- ── 4. indexes and constraints ──────────────────────────────────────────────

CREATE UNIQUE INDEX IF NOT EXISTS "departments_facilityId_name_key"
  ON "departments"("facilityId", "name");

CREATE INDEX IF NOT EXISTS "departments_facilityId_active_sortOrder_idx"
  ON "departments"("facilityId", "active", "sortOrder");

CREATE UNIQUE INDEX IF NOT EXISTS "user_categories_facilityId_key_key"
  ON "user_categories"("facilityId", "key");

CREATE INDEX IF NOT EXISTS "user_categories_facilityId_active_sortOrder_idx"
  ON "user_categories"("facilityId", "active", "sortOrder");

CREATE INDEX IF NOT EXISTS "user_facilities_departmentId_idx"
  ON "user_facilities"("departmentId");

CREATE INDEX IF NOT EXISTS "user_facilities_categoryId_idx"
  ON "user_facilities"("categoryId");

-- Foreign keys are added through a guard: PostgreSQL has no
-- `ADD CONSTRAINT IF NOT EXISTS`, and a fresh replay already created them in
-- 0001.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'departments_facilityId_fkey') THEN
    ALTER TABLE "departments" ADD CONSTRAINT "departments_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_categories_facilityId_fkey') THEN
    ALTER TABLE "user_categories" ADD CONSTRAINT "user_categories_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_facilities_departmentId_fkey') THEN
    ALTER TABLE "user_facilities" ADD CONSTRAINT "user_facilities_departmentId_fkey"
      FOREIGN KEY ("departmentId") REFERENCES "departments"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_facilities_categoryId_fkey') THEN
    ALTER TABLE "user_facilities" ADD CONSTRAINT "user_facilities_categoryId_fkey"
      FOREIGN KEY ("categoryId") REFERENCES "user_categories"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;


-- ── 5. row-level security ───────────────────────────────────────────────────

-- 0003's loop scopes a table by the presence of a `facilityId` column. On a fresh
-- database the two tables above are created by the regenerated 0001 and 0003
-- already writes their policy. On the live database 0001 already ran and this
-- file must install the same policy itself. DROP-then-CREATE makes both paths
-- converge on one policy without a "policy already exists" error, and `app`
-- exists by the time this file runs (0003 precedes it).
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['departments', 'user_categories']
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
