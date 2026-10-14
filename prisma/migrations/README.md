# Migrations

Applied in filename order by `prisma migrate deploy`.

| Migration | Origin | Covers |
|---|---|---|
| `0001_init` | **generated** from `schema.prisma` | 83 tables, 200 indexes, FKs, `citext` + `pg_trgm` |
| `0002_status_checks` | **generated** from `status-registry.ts` | 38 CHECK constraints over 36 vocabularies |
| `0003_tenancy_and_guards` | **hand-written** | RLS (70 policies over 74 tenant tables), append-only audit trigger, booking exclusion constraint, partial indexes |
| `0004_app_role` | **hand-written** | the `hms_app` role — NOBYPASSRLS — plus its grants |
| `0005_admin_module` | **hand-written** | departments, user categories, membership links, RLS |
| `0006_fees_payments_inventory` | **hand-written** | `fee_items`, `payment_transactions`, the inventory tables, enums, RLS |

`npm run db:generate` regenerates the two generated files. It is offline and
idempotent, and it never touches `0003`–`0006` — a schema diff cannot express
RLS, triggers, roles, enums-as-additions or exclusion constraints, so those
would silently vanish if they were generated. Each hand-written file after
`0001` is idempotent and guarded, so it is a no-op on a database whose fresh
replay already created the same shape.

## Why not `prisma migrate dev`

`migrate dev` needs a **shadow database** to diff against, which requires
`CREATE DATABASE`. Neon does not permit it. `migrate deploy` applies checked-in
SQL and needs no shadow, so:

- authoring a migration = edit `schema.prisma`, then `npm run db:generate`
- applying one = `npm run db:deploy`
- `npm run db:verify` = the §6.10 checklist, executable and exit-code honest
- `npm run db:reset` drops and replays everything (destructive)

### Connection strings

Two are used, and the distinction matters on Neon:

- `DATABASE_URL` — the **pooled** endpoint (`-pooler.` host). The datasource's
  `url`, retained for anything that wants a pool.
- `DIRECT_DATABASE_URL` — the direct endpoint. Both the migrations (`directUrl`)
  and the Prisma client (`src/platform/db/prisma.ts` prefers it) use this one.

The client deliberately runs on the direct endpoint: the pooler multiplexes many
clients over one server connection, and every tenant transaction here issues
`SET LOCAL` statements (role + facility GUC, ADR-002 layer 2). Those are
transaction-scoped and therefore pool-safe in theory, but a multiplexed pool is
exactly where silent session-state bugs live, so the client does not go near it.

## Why 0004 exists: the role that makes 0003 bite

`0003` enabled FORCE ROW LEVEL SECURITY on 61 tables and wrote a policy for each.
On Neon every one of those policies was **inert**: the connection authenticates
as `neondb_owner`, and that role carries `BYPASSRLS`. PostgreSQL ignores row
security for such a role, even when the table says `FORCE`:

> Superusers and roles with the BYPASSRLS attribute always bypass the row
> security system when accessing a table.  — PostgreSQL §5.9

`FORCE` does not help: it only pulls the *table owner* back under its own
policies, and `BYPASSRLS` outranks that. The policies still listed correctly in
`pg_policies` while filtering nothing — a failure with no error message, which
is exactly the kind `npm run db:verify` exists to catch. (It caught it: every
other check passed while both behavioural RLS checks failed.)

Neon grants `BYPASSRLS` to roles created through its own API/CLI/Console — a
role created by plain `CREATE ROLE` in SQL is not given it
(neondatabase/neon#12926). So `0004`:

1. creates `hms_app`, a NOLOGIN role with no `BYPASSRLS`, and grants the
   connecting role membership in it (`SET ROLE` requires membership);
2. grants it least-privilege table access (SELECT/INSERT/UPDATE/DELETE/
   REFERENCES + schema usage + function execute, plus default privileges so
   future migrations keep it working);
3. raises during the migration if `hms_app` ever has `BYPASSRLS`.

Every tenant transaction runs `SET LOCAL ROLE hms_app` alongside `SET LOCAL
app.current_facility` (`withTenantTransaction`, ADR-002 layer 2). `SET LOCAL`
is transaction-scoped, so the downgraded role can never outlive the transaction.
Migrations, seeding, backups and the operator scripts keep running as the owner,
which still bypasses — correctly, because a migration must not be filtered.

## Verification — `npm run db:verify` is the source of truth

The SQL below is a readable translation; the script (and `status-constraints`
tests) enforce the same facts and exit non-zero on any failure.

### RLS is actually enforced

```sql
-- 70 policies expected.
SELECT count(*) FROM pg_policies WHERE schemaname = 'public';

-- Every policy-enabled table must also be FORCEd.
SELECT c.relname
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relrowsecurity AND NOT c.relforcerowsecurity
  AND n.nspname = 'public';
-- expect 0 rows

-- The four bootstrap tables must NOT be policy-enabled.
SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE relrowsecurity AND n.nspname = 'public'
  AND relname IN ('user_facilities','sessions','roles','outbox_events');
-- expect 0 rows
```

### The role making it real

```sql
-- hms_app must exist, NOBYPASSRLS, NOLOGIN, and the connecting role must be
-- a member of it (otherwise SET LOCAL ROLE fails at runtime).
SELECT rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'hms_app';
SELECT pg_has_role(current_user, 'hms_app', 'MEMBER');
```

### The tenant resolver fails loudly, not silently

```sql
-- Must RAISE, not return zero.
BEGIN;
SET LOCAL ROLE hms_app;
SELECT app.current_facility();
ROLLBACK;
```

The same refusal through a policy, which is how it reaches the application.
PostgreSQL evaluates a policy **per row**, so an empty table never invokes the
resolver — the row has to exist first, and it is planted while still the
connecting role (which bypasses row security, so it needs no tenant context):

```sql
BEGIN;
INSERT INTO facilities (id, slug, name, "updatedAt")
VALUES (gen_random_uuid(), 'probe-a', 'Probe A', now());
INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
VALUES (gen_random_uuid(), '<some-uuid>', 'Theatre', 'Location', now());

SET LOCAL ROLE hms_app;             -- become the application role
SELECT count(*) FROM resources;     -- must RAISE: GUC is genuinely UNSET
ROLLBACK;
```

⚠️ Two traps that both look like progress and are not:

- `SELECT count(*) FROM patients` on an empty table returns `0` without ever
  touching the resolver — it proves nothing (this README used to show exactly
  that, green and worthless, until seeded).
- Do **not** "clear" the variable with `set_config('app.current_facility', '',
  true)`. That leaves it SET to the empty string, which
  `current_setting('app.current_facility', true)` returns as `''` — not NULL —
  so the resolver does not fire and the query quietly filters everything out.

If `app.current_facility()` returns a value instead of raising, it has
regressed and a bug in the application layer will read as empty clinical data.

### Isolation, both directions

```sql
BEGIN;
-- rows for two facilities, planted as the connecting role
INSERT INTO facilities (id, slug, name, "updatedAt")
VALUES (gen_random_uuid(), 'iso-a', 'Iso A', now());
INSERT INTO facilities (id, slug, name, "updatedAt")
VALUES (gen_random_uuid(), 'iso-b', 'Iso B', now());
INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
VALUES (gen_random_uuid(), '<facility-a-uuid>', 'Theatre A', 'Location', now());
INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
VALUES (gen_random_uuid(), '<facility-b-uuid>', 'Theatre B', 'Location', now());

SET LOCAL ROLE hms_app;
SELECT set_config('app.current_facility', '<facility-a-uuid>', true);
SELECT count(*) FROM resources;     -- only A's
SELECT count(*) FROM resources WHERE id = '<b-resource-uuid>'::uuid;
                                    -- 0 even when the row exists
ROLLBACK;
```

### No double-booking

```sql
-- must raise ex_resource_bookings_no_overlap
INSERT INTO resource_bookings (id, "facilityId", "resourceId", "startsAt", "endsAt")
VALUES (gen_random_uuid(), '<facility>', '<resource>',
        '2026-01-01 09:00+00', '2026-01-01 09:30+00');

-- must SUCCEED: back-to-back, shares the 09:30 instant
INSERT INTO resource_bookings (id, "facilityId", "resourceId", "startsAt", "endsAt")
VALUES (gen_random_uuid(), '<facility>', '<resource>',
        '2026-01-01 09:30+00', '2026-01-01 10:00+00');
```

### Audit log is append-only

```sql
UPDATE audit_logs SET action = 'tampered' WHERE sequence = 1;  -- must raise
DELETE FROM audit_logs WHERE sequence = 1;                     -- must raise
```

### Every CHECK constraint exists

```sql
-- 38 expected.
SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND conname LIKE 'ck\_%\_%';
```

`src/shared/status-constraints.test.ts` asserts the checked-in SQL matches the
registry byte for byte — and parses `0001`/`0002` to prove every guarded
table/column actually exists in the applied DDL — so `0002` cannot drift. It can
only prove files are correct, though, not that PostgreSQL accepted them; the
behavioural half is `npm run db:verify`'s job.