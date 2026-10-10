-- ═══════════════════════════════════════════════════════════════════════════
--  0004 — the application role
--
--  HAND-WRITTEN, like 0003, and never touched by `db:generate`.
--
--  Why this migration exists
--  ─────────────────────────
--  0003 enabled FORCE ROW LEVEL SECURITY on 61 tables and wrote a policy for
--  each of them. On Neon every one of those policies was INERT, because the
--  connection authenticates as `neondb_owner` and that role carries
--  `BYPASSRLS`. PostgreSQL ignores policies for such a role, with no error and
--  no warning:
--
--    "Superusers and roles with the BYPASSRLS attribute always bypass the row
--     security system when accessing a table."        (PostgreSQL, §5.9)
--
--  `FORCE ROW LEVEL SECURITY` does not help. FORCE only pulls the TABLE OWNER
--  back under its own policies; `BYPASSRLS` outranks it. The policies still
--  listed correctly in `pg_policies` while filtering nothing — which is exactly
--  the failure `npm run db:verify` was written to catch, and did.
--
--  Neon grants BYPASSRLS to roles created through its API, CLI or Console,
--  `neondb_owner` included. A role created by plain `CREATE ROLE` in SQL is not
--  given it (neondatabase/neon#12926). So:
--
--    • `hms_app`  — NOLOGIN, and deliberately without BYPASSRLS. Every tenant
--                   transaction drops to it with `SET LOCAL ROLE`, which is
--                   what makes 0003 bite. NOLOGIN on purpose: it is never
--                   dialled, so it needs no password, no secret in `.env`,
--                   and nothing to rotate.
--    • the connecting role — keeps BYPASSRLS so that migrations, seeding,
--                   backups and the operator scripts still see the whole
--                   database. A tenant policy must not filter a migration.
--
--  The switch lives in `withTenantTransaction`, in the same `SET LOCAL` scope
--  as `app.current_facility`, so it is transaction-scoped and can never leak
--  across a pooled connection (ADR-002 layer 2).
--
--  Idempotent: every statement is guarded or a no-op on a second run.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. the role, and the one property it must never gain ─────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_app') THEN
    CREATE ROLE hms_app NOLOGIN;
  END IF;

  -- Fail closed, here rather than at runtime: if this ever holds, 0003 is
  -- decorative again, and the failure would otherwise stay invisible — the
  -- policies would still be listed by pg_policies and would still do nothing.
  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'hms_app' AND rolbypassrls
  ) THEN
    RAISE EXCEPTION
      'role hms_app has BYPASSRLS; row-level security would be silently bypassed';
  END IF;
END $$;

-- ── 2. the connecting role must be able to become it ─────────────────────────
--
-- `current_user` is whoever ran `prisma migrate deploy`. On Neon that is
-- `neondb_owner`; on a local database it is whatever the URL says. Written
-- through format() so neither name is hard-coded.

DO $$
BEGIN
  EXECUTE format('GRANT hms_app TO %I', current_user);
END $$;

-- ── 3. what the role may actually do ─────────────────────────────────────────
--
-- Least privilege for a clinical API: rows in, rows out, nothing else. No
-- TRUNCATE (seeding is an owner job) and no TRIGGER (the app creates no
-- triggers). REFERENCES is required, not optional — inserting a row into a
-- table with foreign keys needs REFERENCES on the tables it points at.

GRANT USAGE ON SCHEMA public TO hms_app;
GRANT USAGE ON SCHEMA app TO hms_app;

GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES
  ON ALL TABLES IN SCHEMA public TO hms_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hms_app;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO hms_app;

-- Tables created by future migrations are owned by the role that ran this
-- file, so the defaults must be set by that same role or every new table
-- would leave the application with a permission denied it cannot explain.

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES ON TABLES TO hms_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO hms_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA app
  GRANT EXECUTE ON FUNCTIONS TO hms_app;
