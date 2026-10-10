-- ═══════════════════════════════════════════════════════════════════════════
--  0003 — tenancy enforcement and integrity guards
--
--  HAND-WRITTEN. Prisma cannot express RLS policies, triggers, exclusion
--  constraints or partial indexes, so none of this appears in a schema diff and
--  none of it is generated. It is maintained by hand and reviewed by eye.
--
--  Contents
--    1. btree_gist, for the resource-booking exclusion constraint
--    2. app.current_facility() — the tenant resolver, which FAILS LOUDLY
--    3. inbound-admission partial index (replaces the deleted admissions.state)
--    4. resource-booking exclusion constraint — no double-booking a theatre
--    5. audit_logs append-only trigger (ADR-007)
--    6. row-level security over every tenant table
--
--  ADR-002 layers:
--    1. Prisma extension injects facilityId         src/platform/db/prisma.ts
--    2. SET LOCAL app.current_facility             src/platform/db/transaction.ts
--    3. RLS policies (this file)                   ← the backstop
--
--  ✅ VERIFIED. Applied to the current database and checked by `npm run db:verify`
--  (17/17 checks, both behavioural RLS probes included). Verification proved one
--  non-obvious thing: policy presence is not enforcement. The connecting role
--  (Neon: `neondb_owner`) carries BYPASSRLS, which outranks FORCE ROW LEVEL
--  SECURITY, so every policy here was inert until 0004_app_role created
--  `hms_app` (NOLOGIN, NOBYPASSRLS) and the tenant transaction began dropping
--  to it with SET LOCAL ROLE. See 0004's header for the full story.
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 1. extensions ───────────────────────────────────────────────────────────

-- Gives GiST an equality operator for uuid, so `resourceId WITH =` can be
-- combined with a range operator in one exclusion constraint. Without this the
-- constraint cannot be expressed at all.
CREATE EXTENSION IF NOT EXISTS "btree_gist";


-- ── 2. the tenant resolver ──────────────────────────────────────────────────

CREATE SCHEMA IF NOT EXISTS "app";

-- Why a function rather than inlining current_setting() in each policy:
--
--   `current_setting('app.current_facility', true)::uuid` returns NULL when the
--   GUC is unset, so `facilityId = NULL` evaluates to NULL, the row is filtered
--   out, and the caller sees an EMPTY TABLE. That is fail-closed, but it is
--   indistinguishable from "this facility has no patients", which is the worst
--   possible failure mode for a clinical system — a bug in one query reads as
--   quiet, plausible data loss.
--
--   Raising instead turns a forgotten transaction into an immediate, explained
--   error. That is also the realistic failure: `SET LOCAL` is transaction-scoped,
--   so any query issued outside withTenantTransaction() has no GUC at all.
CREATE OR REPLACE FUNCTION "app"."current_facility"() RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE
  raw text;
BEGIN
  raw := current_setting('app.current_facility', true);
  IF raw IS NULL OR raw = '' THEN
    RAISE EXCEPTION
      'app.current_facility is not set: this query has no tenant context.'
      USING HINT = 'Run tenant reads and writes inside withTenantTransaction(), '
                   'which issues SET LOCAL app.current_facility (ADR-002 layer 2). '
                   'Platform tables are exempt from RLS; this one is not.';
  END IF;
  RETURN raw::uuid;
END;
$$;

COMMENT ON FUNCTION "app"."current_facility"() IS
  'Tenant id for the current transaction. Raises when unset so a missing tenant context is an error rather than a silently empty result set.';


-- ── 3. inbound admissions ───────────────────────────────────────────────────

-- "Inbound = admitted but no bed assigned yet" (Inpatient Care, p4) is DERIVED,
-- not stored — lib/types.ts models it as an `inbound` boolean and the schema
-- deliberately carries no admissions.state. The derivation is the admission's
-- only representation, so the dashboard's inbound queue needs an index that
-- matches the predicate exactly.
CREATE INDEX IF NOT EXISTS "idx_admissions_inbound"
  ON "admissions" ("facilityId", "requestedAt")
  WHERE "admittedAt" IS NOT NULL AND "bedId" IS NULL;

COMMENT ON INDEX "idx_admissions_inbound" IS
  'Partial index for the inbound queue: admitted, no bed assigned. Replaces the deleted admissions.state column.';


-- ── 4. resource bookings ────────────────────────────────────────────────────

-- A booking must end after it starts. Without this, endsAt < startsAt yields an
-- empty tstzrange, which the `&&` operator treats as non-overlapping — a
-- zero-width booking would slip past the exclusion constraint entirely.
ALTER TABLE "resource_bookings"
  ADD CONSTRAINT "ck_resource_bookings_positive_duration"
  CHECK ("endsAt" > "startsAt");

-- ResourceBooking is the single booking authority: a clinic-room slot
-- (Appointment) and a theatre slot (ProcedureRequest) both land here, so one
-- constraint covers both.
--
-- The range is half-open '[)', so back-to-back bookings — 09:00–09:30 and
-- 09:30–10:00 — do NOT collide. A closed range would make every consecutive
-- pair in a full clinic list collide at the shared instant.
ALTER TABLE "resource_bookings"
  ADD CONSTRAINT "ex_resource_bookings_no_overlap"
  EXCLUDE USING gist (
    "facilityId" WITH =,
    "resourceId"  WITH =,
    tstzrange("startsAt", "endsAt", '[)') WITH &&
  );

COMMENT ON CONSTRAINT "ex_resource_bookings_no_overlap" ON "resource_bookings" IS
  'A resource cannot be double-booked. Cancellation deletes the row (FK cascade), so there is no cancelled state to exclude.';


-- ── 5. audit log immutability ───────────────────────────────────────────────

-- ADR-007: the audit trail is hash-chained per facility, so an UPDATE would
-- silently invalidate every hash after it and a DELETE would remove the link.
-- Both are refused outright rather than merely discouraged.
--
-- No purge path is provided. Retention has to preserve the chain — archive a
-- prefix and record its final hash as an anchor — and that design is not
-- settled. See BUILD_STATUS.md "Open questions".
CREATE OR REPLACE FUNCTION "app"."audit_logs_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'audit_logs is append-only: % is not permitted.', TG_OP
    USING HINT = 'Record a correcting action instead of editing or removing history.';
END;
$$;

CREATE TRIGGER "trg_audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "app"."audit_logs_append_only"();


-- ── 6. row-level security ───────────────────────────────────────────────────

-- Policy-scoped tables are every table carrying facilityId EXCEPT the four
-- read BEFORE a tenant is chosen. If these were scoped, nobody could sign in:
-- validating a token means loading the session, and choosing a tenant means
-- loading the user's facilities — both happen before app.current_facility can
-- possibly be set.
--
--   user_facilities  which facilities may this user choose from?
--   sessions         is this refresh token still valid, and for which facility?
--   roles            what may this user do once a facility is chosen?
--   outbox_events    claimed by the background worker, which spans tenants
--
-- The domain tables that the Prisma extension already scopes (55 of them) get
-- the same protection here from a different direction: the extension is
-- application code and can be bypassed by a raw query, a script or a future
-- endpoint. This is the layer that cannot be bypassed.
DO $$
DECLARE
  target text;
  exempt constant text[] := ARRAY[
    'user_facilities', 'sessions', 'roles', 'outbox_events'
  ];
BEGIN
  FOR target IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r'
      AND n.nspname = 'public'
      AND NOT (c.relname = ANY (exempt))
      AND EXISTS (
        SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = c.oid
          AND a.attname = 'facilityId'
          AND NOT a.attisdropped
      )
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    -- FORCE is essential: table owners bypass RLS by default, and Prisma
    -- connects as the owner. Without this the policies are decorative.
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    -- The column must be quoted inside the generated SQL: an unquoted
    -- `facilityId` is folded to lowercase by PostgreSQL and would match no
    -- column at all, silently enabling RLS on zero tables.
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("facilityId" = app.current_facility()) '
      'WITH CHECK ("facilityId" = app.current_facility())',
      target || '_tenant_isolation', target
    );
  END LOOP;
END $$;

-- ⚠️ A PostgreSQL SUPERUSER bypasses RLS even with FORCE. The Neon role
-- `neondb_owner` is not a superuser, so the policies apply. A local superuser
-- connection would not see them, which is a property of PostgreSQL, not a bug
-- here — but it means "RLS is on" cannot be verified from a psql superuser
-- session. See prisma/migrations/README.md.
