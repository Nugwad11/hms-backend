# Meridian HMS — Backend build status

Appended after every task, per guide §0.3. **Read §0.2 first — status strings are
wire format, clinical history is never mutated, money is never a float.**

Gate for a task to count as ✅: `npm run verify` (lint + `tsc --noEmit` + vitest) is green.

## Legend

| Symbol | Meaning |
|---|---|
| ✅ | Done, gate green |
| 🔄 | In progress |
| ⬜ | Not started |
| ⚠️ | Blocked — reason in Notes |

Nothing is under version control: this workspace is not a git repository, so the
**Commit** column stays `—`. The gate is the record instead.

## Task status

| Task | Title | Status | Commit | Notes |
|------|-------|--------|--------|-------|
| 1.1 | Scaffold project | ✅ done | — | `package.json` is ESM per §3.1. **Version deviations from §3.8 recorded below** — several guide pins do not exist on npm. |
| 1.2 | Config + env validation | ✅ done | — | `.env` + `.env.example` (§5.2, all 249 keys). `src/config/env.ts` Zod schema, dotenv precedence (§5.4), production `superRefine` guards, `redactedConfig()`. Real `JWT_SECRET`, `FIELD_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY`, `PII_HASH_SALT` generated; Neon URLs live in `.env` (direct endpoint on `DIRECT_DATABASE_URL`, not the pooler); `TEST_DATABASE_URL` stays a placeholder until a scratch Neon branch exists (§12.2 Q7); seed + backup passwords still `CHANGE_ME`. |
| 1.3 | Toolchain config | ✅ done | — | `tsconfig.json` (strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` + NodeNext + `verbatimModuleSyntax`), `tsconfig.build.json`, `vitest.config.ts`, `eslint.config.js` (incl. §4.3 `no-restricted-imports` public-interface rule), `.prettierrc.json`, `.gitignore`. |
| 1.4 | Config drift tests | ✅ done | — | `src/config/env.test.ts`, 73 tests. `.env`↔`.env.example` key parity, UTF-8/BOM integrity, Neon endpoint shape, secret entropy and distinctness, redaction leak-proof, and every `superRefine` guard broken one at a time from an otherwise-valid input. |
| 2.1 | Prisma schema | ✅ done | — | `prisma/schema.prisma` — **69 models, 2384 lines**, `prisma validate` green, `prisma format` applied, client generated. **Invented columns removed — see "Schema corrections" below.** |
| 2.2 | Prisma client + tenant context | ✅ done | — | `src/platform/db/prisma.ts` — singleton client, `$on` handlers on the base instance (the extended client's type omits `$on`), tenant-scoping extension over a **55-model** `TENANT_SCOPED` set, `translatePrismaError`. `request-context.ts` ALS for tenant + actor. Prefers `DIRECT_DATABASE_URL` — see "Neon" below. |
| 2.3 | Transaction boundary | ✅ done | — | `transaction.ts` — `SET LOCAL ROLE hms_app` **and** `SET LOCAL app.current_facility` per transaction (ADR-002 layers 2+), retry on 40001/40P01, `nextBusinessId` atomic `INSERT … ON CONFLICT … RETURNING`, `periodKeyFor`. Nested tx re-entry via ALS. |
| 2.4 | Outbox | ✅ done | — | `outbox.ts` — publish + claim with `FOR UPDATE SKIP LOCKED`, `EVENT_TYPES` vocabulary. |
| 2.5 | Error envelope | ✅ done | — | `src/platform/errors/index.ts` — `AppError` hierarchy (Validation/BadRequest/Unauthorized/Forbidden/NotFound/Conflict/Unprocessable/PayloadTooLarge/RateLimit/Internal/Database/TenantContextMissing), `zodIssues`, `parseOrThrow`, `toAppError`. |
| 2.6 | Shared primitives | ✅ done | — | `shared/datetime.ts`, `money.ts` (minor-unit `bigint`, half-up, never float), `ids.ts` (UUIDv7 + business-ID formatting + `formatBedLabel`), `pagination.ts` (opaque base64url cursors, keyset only — no offset pagination). |
| 2.7 | Status registry | ✅ done | — | `shared/status-registry.ts` — **the ★ source of truth.** Every vocabulary transcribed from `lib/types.ts` + `badge.tsx` with page citations; `TRANSITIONS` per workflow; `checkConstraintSql()` generator. Preserves `"Open Request"` (lab) vs `"Open request"` (imaging). |
| 3.1 | Crypto | ✅ done | — | `platform/auth/crypto.ts` — Argon2id, `fakeVerify` timing equalisation, password policy, PII HMAC digests, AES-256-GCM field encryption with pinned IV/tag lengths and version prefix. |
| 3.2 | Tokens | ✅ done | — | `platform/auth/tokens.ts` — jose, alg pinned, `permissionFingerprint` so a permission change invalidates live sessions. |
| 3.3 | RBAC | ✅ done | — | `platform/auth/rbac.ts` + `rbac-errors.ts` — 7 `SYSTEM_ROLES`, `satisfies()` with `module:*` wildcards, `assertPermission`. Roles are data (ADR-005), so custom roles are grantable. |
| 4.1 | Audit hasher | ✅ done | — | `platform/audit/hasher.ts` — `computeAuditHash`, `canonicalise`, `verifyChain` detecting `hash_mismatch` / `broken_link` / `sequence_gap`. |
| 4.2 | Audit diff | ✅ done | — | `platform/audit/diff.ts` — field-level diff, `sanitiseForAudit`. |
| 4.3 | Audit writer | ✅ done | — | `platform/audit/writer.ts` — writes the audit row **inside the caller's transaction**, ~90-value `AuditAction` union, hash-chained per facility. |
| 5.1 | EWS port (ADR-013) | ✅ done | — | `modules/nursing/domain/ews.ts` + `ews.test.ts`, 29 tests. Ported verbatim from `hms-frontend/lib/ews.ts`; the fixture table is **generated by running the reference** (see below), not hand-computed. |
| 5.2 | SQL migrations | ✅ done | — | `0001_init` (generated, 74 tables, 175 indexes, `citext` + `pg_trgm`), `0002_status_checks` (generated, 36 vocabularies / 37 columns), `0003_tenancy_and_guards` (hand-written, RLS/triggers/exclusion), `0004_app_role` (hand-written — `hms_app`, NOBYPASSRLS). **All applied to Neon and verified.** See *The 0004 role* below — the RLS enforcement story this turn found. |
| 5.3 | Status CHECK constraints | ✅ done | — | `shared/status-constraints.ts` — domain → (table, column) map + DDL generator; `UNCONSTRAINED_DOMAINS` forces an explicit reason for every exempt vocabulary. `status-constraints.test.ts`, 42 tests: column existence, wire-format fidelity, and a byte-for-byte drift check against `0002_status_checks/migration.sql`. |
| 5.4 | Offline migration generator | ✅ done | — | `scripts/generate-migrations.ts` + `npm run db:generate`. Emits SQL from a schema diff **without a database**, because Neon forbids `CREATE DATABASE` and therefore `prisma migrate dev`'s shadow database. Replaces `db:generate`→`db:deploy`. |
| 6.1 | Request pipeline | ✅ done | — | `app.ts` assembly order is the design; `security.ts`, `request-context`, `request-logger`, `instrumentation`, `globalRateLimit`. |
| 6.2 | Auth + tenant | ✅ done | — | `authenticate` (JWT + session + permission fingerprint), `tenant`, `require-permission`. **401 precedes 404** — see below. |
| 6.3 | Responses + errors | ✅ done | — | `response.ts` (`{data,meta?}`, RFC 9457 `problem+json`, `Cache-Control: no-store`); `error-handler.ts`; `translatePrismaError` incl. RLS `42501` → 403. |
| 6.4 | Validation | ✅ done | — | `validate.ts` — query stripped, body/params strict, fixed issue order. Fixed Express 5's setter-less `req.query` getter. |
| 6.5 | 404 / 405 | ✅ done | — | `not-found.ts` — `recordRoutes` fed by `router.ts`, sorted `Allow`, `requireJsonBody`. Wildcard matching verified against Express 5, not assumed. |
| 6.6 | Rate limiting | ✅ done | — | `rate-limit.ts` — four tiers, actor/IP keyed, draft-7 headers, `problem+json` 429. **Three real defects found by its tests** — see below. |
| 6.7 | Operational routes | ✅ done | — | `/healthz`, `/readyz` (§5.8), `/metrics` on its own `PORT_METRICS` app, `/meta/today`. |
| 6.8 | HTTP test suites | ✅ done | — | 12 files, 389 tests, ~6s. `src/test-support/http.ts` gives every suite typed response bodies. |
| 9.1 | Auth service (identity) | ✅ done | — | `src/modules/auth` — login / refresh / logout / me / sessions / switch-facility / change-password. Wire contract **inferred** (§9.1 is the section the truncated guide lacks), reconciled with the frontend + `authenticate`. 56 auth tests; gate green at 14 files / 445 tests at the time. Locked login answers **429**, refresh waives the JSON-body rule, MFA + `LOGIN_WINDOW_MINUTES` recorded as gaps — see "The auth module" below. |
| 7.1 | Patients (core record) | ✅ done | — | `src/modules/patients` — `GET /api/v1/patients` (keyset-paginated, newest-registered first) + `GET /api/v1/patients/*emrId` (four-segment EMR ids). Express 5 delivers the multi-segment wildcard to `req.params` as an **array**; `patientParamsSchema` rejoins it. ADR-014 current-allergen filter, money as display numbers, nullable `phone`/`email` on the wire. 16 tests; gate green at 16 files / 461 tests — see "The patients module" below. |
| 7.2 | Appointments (scheduling) | ✅ done | — | `src/modules/appointments` — `GET /api/v1/appointments` (keyset-paginated, chronological) + `GET /api/v1/appointments/loss-follow-ups`. Wire `id` is the `APT/…` business id; `patientName`/`patientEmrId`/clinic/clinician/room/referralCompany resolved through **five relations in one `include`**; `?patient=` accepts an EMR id or a patient UUID (ADR-004); cancelled bookings (`cancelledAt`) never surface. 15 tests; gate green at 18 files / 476 tests — see "The appointments module" below. |
| 7.3 | Reference lists (directory) | ✅ done | — | `src/modules/directory` — the six §1.2 gap paths in one read-only module: `/clinics`, `/resources`, `/medical-history`, `/referral-companies`, `/drugs/batches`, `/beds/occupancy`. Each mounts at its fixed prefix under its own read permission and returns a plain `{ data }` list (not `Paginated`) — the mock exports are bare arrays. 30 tests; gate green at 20 files / 506 tests — see "The directory module" below. |
| 7.4 | Encounters (Medical Encounter) | ✅ done | — | `src/modules/encounters` — `GET /api/v1/encounters`, optional `?patient=` (EMR id or UUID, ADR-004), plain `{ data }` list, open-first ordering mirroring the report page's sort. 15 tests (10 service + 5 HTTP); gate green at 22 files / 521 tests — see "The encounters module" below. |
| 7.5 | Inpatient (bed board) | ✅ done | — | `src/modules/inpatient` — `GET /api/v1/wards`, `GET /api/v1/beds` (co-mounted with directory's `/beds/occupancy`), `GET /api/v1/admissions` with `?patient=` (EMR id or UUID) and `?inbound=`. Occupancy comes from **open bedded admissions**, not the `beds.status` cache; `admitted` / `inbound` are derived with the exact `idx_admissions_inbound` predicate. Read-only — admit/discharge writes recorded as gaps. 32 tests (21 service + 11 HTTP); gate green at 24 files / 553 tests — see "The inpatient module" below. |
| 7.6 | Nursing (read surface) | ✅ done | — | `src/modules/nursing` — five read-only routes on their fixed prefixes: `/vital-readings`, `/clinical-tasks`, `/mar`, `/fluid-balance`, `/special-events`, all behind `nursing:read`, plain `{ data }` lists, `?patient=` (EMR id or UUID, ADR-004). EWS derived on read per ADR-013 (the deferral recorded under 7.5 is closed); voided readings never surface; the task board's Overdue → Due → Completed rank is the clinical-tasks page's own, applied as a stable sort. Read-only — `nursing:write` / `nursing:administer` guard nothing yet. 53 tests (27 service + 26 HTTP); gate green at 26 files / 606 tests — see "The nursing module" below. |
| 7.7 | Laboratory (read surface) | ✅ done | — | `src/modules/laboratory` — `GET /api/v1/lab-requests` behind `lab:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). Wire `id` is the `LAB/YY/MM/NNNN` business id; the `specimen` bundle appears only when a collection was recorded **and** attributed (taker resolved through one batched `users` read, raw-id fallback when dangling); `result[]` excludes voided rows, renders `valueText ?? String(valueNumeric)` with `""` defaults and omits an unset flag. State passes through verbatim — `"Open Request"` keeps its capital R. Read-only — `lab:write` / `lab:approve` guard nothing yet; result entry / approval / rejection recorded as gaps. 20 tests (14 service + 6 HTTP); gate green at 30 files / 642 tests — see "The laboratory module" below. |
| 7.8 | Imaging (read surface) | ✅ done | — | `src/modules/imaging` — `GET /api/v1/imaging-requests` behind `imaging:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). Wire `id` is the `SCYY/MM/DD/NNNN` business id; the implicit m2m `attachments` map to `fileName[]` in upload order (soft-deleted excluded) and omit when empty. State passes through verbatim — `"Open request"` keeps its lowercase r, never the lab's capital R. Read-only — `imaging:write` / `imaging:approve` guard nothing yet; capture / report sign-off / approval recorded as gaps. 16 tests (10 service + 6 HTTP); gate green at 30 files / 642 tests — see "The imaging module" below. |
| 7.9 | Pharmacy (read surface) | ✅ done | — | `src/modules/pharmacy` — `GET /api/v1/prescriptions` (behind `pharmacy:read`, plain `{ data }` list, `?patient=` EMR id or UUID, ADR-004) **plus the rest of `/drugs/*`: `GET /api/v1/drugs`**, the active catalogue, co-mounted with directory's `/drugs/batches`. Wire `id` is the `RX/YY/MM/NNNN` business id; a line's `id` is the row UUID (`prescription_lines` has no business id). `substitution` is all-or-nothing (all four columns set); `cost`/`outstandingBill` are `Decimal` → display numbers; optional contract fields omit, never null. Read-only — `pharmacy:write` and the dispense/stock verbs guard nothing yet; filling a prescription and the stock ledger recorded as gaps. 26 tests (16 service + 10 HTTP); gate green at 32 files / 668 tests — see "The pharmacy module" below. |
| 7.10 | Procedures (read surface) | ✅ done | — | `src/modules/procedures` — `GET /api/v1/procedures` behind `procedures:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). Wire `id` is the `RQYY/MM/NNNN` business id; six relations in one `include` (patient, resources, consumables, medications, notes, live attachments). `medicationsUsed` composes `drug` / `dose` / `route`; `equipment` has **no schema home** and is omitted (recorded); a note's `id` is the row UUID. Started → Open → closed ordering mirrors the page's stable rank sort. Read-only — `procedures:write`, the pre-op checklist and the bill line guard nothing yet. 18 tests (12 service + 6 HTTP); gate green at 36 files / 701 tests — see "The procedures module" below. |
| 7.11 | Consumable requests (read surface) | ✅ done | — | `src/modules/consumables` — `GET /api/v1/consumable-requests` behind `consumables:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). Wire `id` is the `NDC/YY/MM/NNNN` business id; `state` passes through verbatim; `quantity` / `batch` / `cancelReason` omit when null. No page order exists (the mock array is unordered), so `requestedAt DESC, id DESC` is used and the divergence recorded. Read-only — `consumables:write`, filling and the stock move guard nothing yet. 15 tests (9 service + 6 HTTP); gate green at 36 files / 701 tests — see "The consumables module" below. |
| 7.12 | Billing (read surface) | ✅ done | — | `src/modules/billing` — read lists at `/billing`, `/invoices`, `/claims`; task 10.12 write paths add charge creation, invoice generation, claims Draft→Open→Paid, and approved write-offs. Receipts at `/payments` support multi-invoice allocations and Paystack/Moniepoint webhooks. Schema change is migration `0007_payment_allocations`. |
| 7.13 | Physiotherapy (read surface) | ✅ done | — | `src/modules/physiotherapy` — `GET /api/v1/physiotherapy` behind `physiotherapy:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). Wire `id` is the `PT/YY/MM/NNNN` business id; `notes` omits when null. Ordering `physiotherapyId ASC, id ASC` (registration order — the page partitions upcoming/past itself, so no `?state=`). Read-only — `physiotherapy:write` guards nothing yet; session recording, package decrement and discharge recorded as gaps. 12 tests (6 service + 6 HTTP); gate green at 40 files / 750 tests — see "The physiotherapy, antenatal, medical-reports and referrals modules" below. |
| 7.14 | Antenatal (read surface) | ✅ done | — | `src/modules/antenatal` — `GET /api/v1/antenatal` behind `antenatal:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). The contract carries **no `id`** — the row UUID never crosses the wire. `lmp` / `edd` are `@db.Date` and serialise `YYYY-MM-DD`; `obstetrician` is the denormalised `obstetricianName`; optional fields omit, never null. Ordering `bookedAt DESC, id DESC`. Read-only — `antenatal:write` guards nothing yet; booking, visits and outcome recorded as gaps. 13 tests (7 service + 6 HTTP); gate green at 42 files / 763 tests — see below. |
| 7.15 | Medical reports (read surface) | ✅ done | — | `src/modules/medical-reports` — `GET /api/v1/medical-reports` behind `medical_reports:read`, plain `{ data }` list, `?patient=` (EMR id or UUID, ADR-004). Wire `id` is the `MR/YY/MM/NNNN` business id; `referralCompany` is the resolved relation's `name` (distinct from the free-text `referredBy`); the nested `notes[]` carry row-UUID ids and `at` ascending, omitted when empty. Ordering `requestedAt DESC, id DESC` (the mock array is unordered — divergence recorded). Read-only — no `medical_reports:write` permission exists yet; approve / note / release recorded as gaps. 14 tests (8 service + 6 HTTP); gate green at 44 files / 777 tests — see below. |
| 7.16 | Referrals (read surface) | ✅ done | — | `src/modules/referrals` — `GET /api/v1/referrals` behind `referrals:read`, plain `{ data }` list. Wire `id` is the **row UUID** (no business-id column, §1.6 registers no referral series — the mock's `RF-01` was a placeholder); `companyId` / `companyName` come from the required `company` relation. Ordering `createdAt DESC, id DESC`. No `?patient=` (the contract exposes no patient identity). Read-only — `referrals:write` and the import job guard nothing yet. 8 tests (3 service + 5 HTTP); gate green at 46 files / 785 tests — see below. |
| 7.17 | Patient search (ranked combobox) | ✅ done | — | `GET /api/v1/patients/search?q=` behind `patients:read`. The §7.4 ladder (EMR exact 100 → EMR ends 80 → phone tail 70 → name starts 60 → name contains 50 → token starts 40) reproduces the shell combobox's ranking server-side; candidate read is the substring family, ranked in the service, capped at 8. **Route order matters:** the literal `/search` is registered before the `*emrId` wildcard or it would be swallowed and 422 (pinned by an HTTP test). Two fake-db operators (`contains` + the `mode: "insensitive"` modifier) added because the candidate query is the first real user of them. Divergences: pg_trgm similarity (`full_name % q`) not expressible in Prisma (candidate set is strict substring), and `age` uses the server clock pending `/meta/today`. Also fixed pre-existing typecheck drift: `createFakeDb` never initialised the 7 later-added state fields, and `metadata` was `unknown \| null` (redundant). 12 tests (7 service + 5 HTTP); gate green at 48 files / 828 tests — see "The patients module" below. |
| 7.x | Domain modules | ✅ read surface complete | — | scheduling ✅ (7.2) + reference lists ✅ (7.3) + encounters ✅ (7.4) + inpatient ✅ (7.5) + nursing ✅ (7.6) + laboratory ✅ (7.7) + imaging ✅ (7.8) + pharmacy ✅ (7.9) + procedures ✅ (7.10) + consumables ✅ (7.11) + billing ✅ (7.12) + physiotherapy ✅ (7.13) + antenatal ✅ (7.14) + medical-reports ✅ (7.15) + referrals ✅ (7.16) + **patient search ✅ (7.17)**. Every §1.2 read list is live; the write flows remain. |
| 8.x | Dashboard + meta | ✅ done | — | `src/modules/dashboard` — `GET /api/v1/dashboard/summary` (23 KPIs, not the guide's 22), `GET /api/v1/dashboard/nav-counts` (8 route depths) and `GET /api/v1/alerts` (4-branch feed), all behind `dashboard:read`, plain `{ data }` objects/arrays. `/meta/today` was already served by `metaRouter` (task 6.x). 28 tests (15 service + 13 HTTP); gate green at 48 files / 813 tests — see "The dashboard module" below. |
| 9.x | Health, metrics, deploy | ✅ verification complete | — | `ecosystem.config.cjs` ✅ + `scripts/backup-db.ps1` ✅ (this turn). Routes already shipped under 6.7: `/healthz`, `/readyz` (§5.8), `/metrics` (own port), `/meta/config`, `/meta/today`. What was left — applying the 4 migrations, the live-DB `/readyz` probe, RLS checks — is now **done**. `npm run db:deploy` and `npm run db:verify` both green; every behavioural RLS probe runs as `hms_app` and passes (see *The 0004 role*). Still blocked on user-supplied seed passwords (9.3) and `PGPASSWORD` for backups (9.7). |

## Verification

| Command | Result |
|---|---|
| `npm run lint` | 0 errors, 0 warnings (`--max-warnings 0`) |
| `npm run typecheck` | clean (`tsc --noEmit`) |
| `npm run test` | **828 / 828 passing** across 48 files (~41s) |
| `npm run db:generate` | 4 migrations emitted, drift check green |
| `npm run db:deploy` | **green** — 0001–0004 applied to Neon, "No pending migrations to apply" |
| `npm run db:verify` | **17 / 17 checks PASS** — including both behavioural RLS probes (resolver raise + cross-tenant isolation, both as `hms_app`), exclusion constraint, append-only audit, and the 0004 role catalog |

## Deviations from the guide

### Dependency versions (§3.8)

The guide pins versions that **do not exist on npm**. Verified with `npm view`; each
substitution is the closest published version, not a guess.

| Package | Guide | Used | Why |
|---|---|---|---|
| `graphile-worker` | `^0.28.0` | `^0.18.0` | `npm error notarget No matching version found for graphile-worker@^0.28.0`. Latest published is 0.18.0. |
| `prisma`, `@prisma/client` | `^6.1.0` | `^6.19.3` | npm's `latest` is 8.0.0-rc; 6.19.3 is the newest **stable** 6.x, which is what the guide targets. |
| `@scalar/express-api-reference` | `^1.25.0` | *dropped* | Latest is 0.10.27. API reference deferred; not needed to compile or run. |
| `@opentelemetry/api`, `-sdk-node`, `-auto-instrumentations-node`, `-exporter-trace-otlp-http`, `-exporter-metrics-otlp-http` | listed | `^1.9.0` / `^0.56.0` / `^0.54.0` / `^0.56.0` / `^0.56.0` | Installed during the HTTP layer, not dropped: `instrumentation.ts` is built on them, and §5.8 wants traces plus OTLP metrics. |
| `@opentelemetry/exporter-metrics-prometheus` | listed | **withdrawn from npm** | The package 404s on `npm view`, so §5.8's Prometheus exposition is served by `prom-client` `^15.1.3` instead — same `/metrics` contract, one fewer SDK in the path. |
| `@sentry/node` | listed | *dropped* | Adds nothing the guide's DoD requires; `error-handler.ts` already logs a structured `err` + `requestId` payload, which is the part Sentry would have been used for. |
| `tsup` | listed | *dropped* | Build is plain `tsc -p tsconfig.build.json`. One bundler is enough. |
| `pm2` | listed | *not installed locally* | §3.1 deploys on PM2 under native Windows. `ecosystem.config.cjs` is delivered (task 9.x) but PM2 itself stays uninstalled on this dev box — it is a target-host dependency. |
| `@vitest/coverage-v8` | listed | *dropped* | `vitest run` covers behaviour; a coverage number over HTTP middleware would mostly measure Express. |
| `supertest`, `@types/supertest` | not listed | `^7.3.1` (dev) | **Added by the HTTP layer.** The suites drive real sockets rather than calling handlers, because `express.json()`, the router, the error path and header casing all behave differently off-socket — and those differences are exactly what broke. |
| `@types/cookie-parser`, `@types/cors`, `@types/pg` | not listed | dev | None of the three ships its own types. |

`zod ^4.6.5`, `jose ^6.2.12`, `argon2 ^0.45.1`, `express ^5.2.1`, `dotenv ^18.0.5`,
`express-rate-limit ^8.7.0`, `pino ^10.4.0`, `pino-http ^11.0.0`, `uuid ^14.0.2` all
resolved to latest at install time.

### Environment

- Node is **v24.21.0**; the guide targets 22. `engines` widened to `>=22.0.0`.
- `npm` must be invoked as `npm.cmd` — PowerShell's execution policy blocks `npm.ps1`.
- npm 11.19 blocks install scripts by default. `prisma`, `@prisma/client`,
  `@prisma/engines`, `esbuild` and `argon2` were approved via `npm install-scripts approve`.

### Neon instead of a local PostgreSQL 16 (user decision)

The guide assumes a locally-installed PostgreSQL 16. **NeonDB was chosen instead**,
which changes four things. None of them are optional preferences.

| Concern | Local PostgreSQL 16 | Neon, as implemented | Why it is not a preference |
|---|---|---|---|
| Pooled vs direct URL | One URL. | Two endpoints per branch. The Prisma client uses **`DIRECT_DATABASE_URL`**; `DATABASE_URL` (the `-pooler.` host) is used only for the app-level pool. | Every tenant transaction issues `SET LOCAL ROLE hms_app` + `SET LOCAL app.current_facility` (ADR-002 layers 2+), which is **session state**. A multiplexed pooler is free to hand the next borrower a different session, so a pooled connection would silently lose the tenant and every query would return another facility's rows, or none. `prisma.ts` prefers the direct URL for this reason. |
| `prisma migrate dev` | Usable (creates a shadow database). | **Unusable.** Neon forbids `CREATE DATABASE`, and `migrate dev` requires a shadow DB. | Migrations are now authored by `npm run db:generate` (`scripts/generate-migrations.ts`, offline schema diff) and applied by `npm run db:deploy` (`migrate deploy`). `SHADOW_DATABASE_URL` is kept because §5.2 specifies the key, and `.env` documents that it is unused. |
| Branch isolation | A second database. | A second **branch**, hence the separate `TEST_DATABASE_URL` endpoint. A branch is identified by its endpoint id — `ep-xxx-pooler` and `ep-xxx` are the same branch through two routes. | Pointing tests at the development branch would `migrate reset` it. No scratch branch exists yet, so `TEST_DATABASE_URL` stays a **placeholder** (fail-safe: nothing can connect) and `env.test.ts` enforces "not the dev branch" — guide §12.2 Q7. |
| Backups | `pg_dump` to local disk. | `pg_dump` over `sslmode=require` to `BACKUP_DIR`, then retention by `BACKUP_RETENTION_DAYS`. | `scripts/backup-db.ps1` (task 9.x) must use the direct endpoint and `sslmode=require`. Neon also offers branch-in-time; `pg_dump` was kept because it needs no provider CLI. |

Two further consequences worth stating explicitly:

- `DATABASE_SSL=true` is mandatory, not a default. `.env` sets it, and the production
  `superRefine` refuses to boot without it.
- Neon closes idle connections aggressively. `DATABASE_REUSE_INTERVAL_MS=1800` recycles
  connections well below PgBouncer's server-side lifetime.

### RLS enforcement — the `0004` role (a live defect found by verification)

The most important outcome of 9.4 was not "the checklist passes" — it was what
made it pass. Every policy in `0003` was **inert**, and every static check
agreed: `pg_policies` listed 61 policies, all tables were `FORCE`d, and nothing
enforced anything.

**Root cause.** PostgreSQL ignores row security for a role with `BYPASSRLS`,
which outranks `FORCE ROW LEVEL SECURITY` — `FORCE` only pulls the *table owner*
back under its own policies:

> Superusers and roles with the BYPASSRLS attribute always bypass the row
> security system when accessing a table. — PostgreSQL §5.9

The connection authenticates as `neondb_owner`, and Neon grants `BYPASSRLS` to
roles created through its own API/CLI/Console (neondatabase/neon#12926). Probes
confirmed it: `neondb_owner` had `rolbypassrls=true`, while a role made by SQL
`CREATE ROLE` gets `rolbypassrls=false` and can `SET ROLE`. This is the silent
failure `db:verify` exists to catch, and it caught it — every static check
passed while the two behavioural RLS checks failed.

**Fix.** `prisma/migrations/0004_app_role/migration.sql` creates `hms_app`
(NOLOGIN, NOBYPASSRLS — with a RAISE guard in the migration if that ever
changes), grants the connecting role membership in it, and provisions
least-privilege DML + default privileges so future migrations keep it working.
`withTenantTransaction` begins every transaction with `SET LOCAL ROLE hms_app`
followed by `SET LOCAL app.current_facility`. Both are transaction-scoped and
pool-safe. Migrations, seed and backups stay on the connecting role by design.

**Proof.** `npm run db:verify` (17/17) runs its behavioural probes *as
`hms_app`*: the resolver must RAISE with the GUC genuinely unset — never
`set_config('app.current_facility', '', true)`, which leaves it set to an empty
string and dodges the resolver's NULL check — isolation is proven in both
directions, and every DML probe doubles as proof of 0004's grants. The old
checks that passed on a green empty table (a bare `SELECT count(*)` never
invokes a per-row policy) were replaced with ones that plant a row first.

Corollary for the operator: `SET LOCAL ROLE` needs the connecting role to be a
member of `hms_app`. If a future deployment connects as a different role,
re-check `pg_has_role(current_user, 'hms_app', 'MEMBER')` (the catalog check in
`db:verify` fails if it is not).

## Schema decisions taken

Every one of these was a **defect in the first draft**, found by `prisma validate`
(83 errors → 0) rather than by inspection.

| Decision | Reason |
|---|---|
| `Facility` carries back-relations for all 44 tenant children | Prisma requires both sides of a relation. It also means deleting a facility (offboarding, GDPR erasure) cascades in one statement. |
| `Bed.admissionId` **removed**; FK moved to `Admission.bedId`, `Bed.admissions` is one-to-many | The draft declared *two* FKs between `Bed` and `Admission`, forcing a bogus one-to-one. Worse, an occupant pointer on the bed is erased when the bed is reused — the link to a past admission would vanish. `Bed.status` stays as a denormalised cache written in the same transaction. |
| `Appointment.encounterId` **removed**; `Encounter.appointmentId` is the single FK, `@unique` | Same double-FK problem, and this one genuinely *is* one-to-one (a booked slot yields at most one consult). |
| `Invoice.claim` → `claims Claim[]` | An invoice can carry several claims (resubmission, or split by item set). The singular version made Prisma demand a `@unique` on `Claim.invoiceId`. |
| `billLineId` is `@unique` on the five order models | An order bills at most once. `BillLine` navigates back through `sourceType`/`sourceId`, so adding a new order type needs no schema change. |
| `LabResult.testDefinition` is the relation; `test` stays free text | The draft had a scalar `test String` **and** a relation named `test` on the same model. The wire format requires `test: string`. |
| `ResourceBooking` is the only booking authority | A clinic-room slot (`Appointment`) and a theatre slot (`ProcedureRequest`) both become a `ResourceBooking` row, so the exclusion constraint that prevents double-booking covers both. |

## Schema corrections — invented columns removed

The first draft of `schema.prisma` carried **seven columns with no source anywhere in
the frontend contract**. They were plausible-sounding guesses (`kind`, `category`,
`severity`, `state`) written to fill a perceived gap. Per the user decision, they were
**removed rather than kept**, because an invented enum is a wire-format contract the
frontend never agreed to, and it silently narrows what the UI can render. Each is now
an inline comment on the model explaining how the frontend derives the field instead.

| Removed | Model | How the frontend actually gets it |
|---|---|---|
| `clinics.kind` | `Clinic` | Gone. `resource_kind` maps to `resources.kind` only, and its values are `Location` / `Device` — **not** a `"Clinic"` default. |
| `wards.category` | `Ward` | Free text on the client; no enumeration to mirror. |
| `admissions.state` | `Admission` | **Derived**: admitted ⇔ `admittedAt IS NOT NULL`; inbound ⇔ `admittedAt IS NULL AND bedId IS NULL`. Partial index `idx_admissions_inbound` added in `0003`. |
| `special_events.category` | `SpecialEvent` | `SpecialEvent.type` already carries the classification. |
| `special_events.severity` | `SpecialEvent` | Free text; the badge tone is keyed on `type`, not severity. |
| `imaging_requests.priority` | `ImagingRequest` | `lab_priority` maps to `lab_requests.priority` **only**. Imaging urgency is on the request itself. |
| `invoices.state` | `Invoice` | `Invoice.status` already exists; a second column would need a sync trigger and would drift. |

Three columns were **relaxed to nullable with no fabricated default** rather than
removed, because the frontend contract does use the field but does not fix its initial
value: `notifications.severity`, `external_referral_imports.status`,
`referral_import_batches.status`.

Kept as **free text**, because the contract types them `string`: `patients.blood_group`,
`attachments.category`, `procedure_requests.category`, `procedure_types.category`,
`lab_tests.method`, `drug_stock_moves.reason`, `write_offs.reason`, `payments.method`.

> **Two false positives caught during this pass.** `facilities.state` and `patients.state`
> are **geographic address fields** — they sit between `city` and `country`. A
> name-based sweep for "status-looking columns called `state`" swept them into the
> constraint map, which would have made every Nigerian state name illegal in an address.
> They must never be CHECK-constrained. `status-constraints.test.ts` now pins both.

This is why three separate probe scripts exist rather than one:
`probe-status-constraints.ts` (vocabulary → column), `probe-guarded-columns.ts`
(anything suspicious left unguarded), `probe-tenant-tables.ts` (which tables are
tenant-scoped). A single name-based heuristic misled the sweep twice.

## Unguarded columns, and why

55 columns across 37 models still look like status fields and carry **no** CHECK
constraint. This is deliberate; the probe output is the checklist that keeps it
deliberate rather than accidental.

| Group | Columns | Why unconstrained |
|---|---|---|
| **Free text by contract** | `attachments.category`, `procedure_requests.category`, `procedure_types.category`, `bill_lines.category`, `payments.method`, `lab_tests.method`, `write_offs.reason`, `drug_stock_moves.reason`, `prescriptions.written_via`, `procedure_notes.note_type`, `antenatal_enrollments.lmp_source`, `physiotherapy_sessions.outcome`, `antenatal_enrollments.outcome`, `referrals.reason` | `lib/types.ts` declares these `string`. Narrowing them to an enum the client does not use would reject data the UI can display. |
| **Nullable, no source value** | `notifications.severity`, `external_referral_imports.status`, `referral_import_batches.status` | Relaxed rather than given a fabricated default. A CHECK is still possible once the client states the vocabulary. |
| **Snapshot, not an input** | `invoices.billing_profile`, `patients.billing_profile` | The invoice copy is a frozen snapshot of what the patient was billed under. Guarded by the same vocabulary as the source column so the snapshot cannot disagree with it. |
| **Not status at all** | `facilities.state`, `patients.state` | Geographic address. See the false-positive note above. |

## Notable corrections

- **EWS fixture table was wrong on four rows.** The hand-computed expectations
  disagreed with `hms-frontend/lib/ews.ts` (`tachycardic` 3→4, `hypothermic` 3→1,
  `bradycardic` 3→1, `clinical emergency` 18→17, and `hypoxic and tachycardic` 12→11).
  The port itself was correct. `scripts/derive-ews-fixtures.ts` now regenerates the
  table by executing the reference, so it cannot drift again.
- **`transaction.ts` held the active transaction in a module-level variable.** Two
  concurrent admissions would have run part of their work on each other's
  transaction — cross-tenant data corruption rather than an error. Now an
  `AsyncLocalStorage`.
- **`hasher.ts` embedded a literal NUL byte** in `.join("\0")`, which made the file
  read as binary. Rewritten as an escape.
- **`prisma.ts` created two `PrismaClient` instances**, doubling the pool. Now one
  base instance, extended; `rawPrisma` is an alias for it.
- **`crypto.ts` did not assert the GCM tag length** on decrypt, so a truncated
  payload could reach `setAuthTag`.
- **`.env` carried both a UTF-8 BOM and double-encoded mojibake.** The BOM made
  dotenv read `"\uFEFFNODE_ENV"`, which matches no enum member and fails with a
  message pointing at the wrong key. Repaired via a byte-level rewrite; a
  repo-wide scan confirms every other file is clean.
- **`app.current_facility()` returned NULL when the GUC was unset.** That turns a
  missing tenant transaction into an empty result set — indistinguishable from
  "this facility has no rows". It now `RAISES`, which is a loud error.
- **RLS was declared with `FORCE ROW LEVEL SECURITY` but no application role.** Two
  independent gaps, both found by `db:verify` rather than by inspection: without
  `FORCE` the table owner bypasses policies by default (`0003` sets it on every
  tenant table); and `FORCE` is itself not enough on Neon — the connecting role
  carries `BYPASSRLS`, which outranks it, so all 61 policies were inert until
  `0004` created `hms_app`. See *The 0004 role* below.

## The HTTP layer: what the tests changed

The middleware was written before it was tested, and the tests found nine defects in
it. None were hypothetical; each one is a behaviour the file's own documentation
promised. They are listed because a suite that only confirms intent is worth much less
than one that contradicts it.

### Defects the tests found

| # | Defect | Consequence had it shipped |
|---|---|---|
| 1 | `validate.ts` assigned `req.query = parsed`. Express 5 installs `query` on `Request.prototype` via `defineGetter` — a getter with **no setter** | `TypeError` on every query-validated route: the whole module 500s under ESM. Fixed with `Object.defineProperty`, which shadows the inherited accessor with an own data property. Do not "simplify" this back to an assignment. |
| 2 | `createRateLimit` spread the caller's options **alone**, ignoring the shared `baseOptions` | Every limiter built through it — including all four production tiers — carried the library's defaults: a `text/html` 429 body, `X-RateLimit-*` instead of draft-7 headers, IP keying for every tier, and no refund for failed requests. `baseOptions` is now `guarantees()`, spread *under* the caller's options by `createRateLimit` itself, so the export cannot drift from the tiers. |
| 3 | `skipFailedRequests: true` with the library's default `requestWasSuccessful` (`statusCode < 400`) | Every 4xx was refunded, so a client looping against a validation error was never throttled — exactly the case a budget exists for. Replaced with `chargeable`: 5xx and 429 refunded, 4xx charged. |
| 4 | The limiter's `handler` set `RateLimit-Limit` / `RateLimit-Remaining` by hand | Draft-7 is a *single* structured `RateLimit` field list plus `RateLimit-Policy`; those two names are draft-6. The response carried a hybrid no client library parses consistently. |
| 5 | `not-found.ts` compared `method !== "HEAD"` before upper-casing | `"head"` was recorded as a method, so a HEAD route appeared in `Allow` and 405 answers could list a verb the route does not serve. |
| 6 | `matches()` could not compare multi-segment wildcards | Every patient-resource 405 degraded to a 404. `:name` matches exactly one segment; `EMR/16/05/0001` is four. Rewritten against verified Express semantics. |
| 7 | `instrumentation.ts` built the route label by plain concatenation | A mount at `"/"` produced `/api/v1//today`, so every such route was its own metrics series. Added `joinSegments`. |
| 8 | `requireAnyPermissions` / `requireAllPermissions` took `...required: string[]` | A zero-argument call typechecked and returned a middleware that never called `next()`, hanging the request until the client gave up. Now `...required: [string, ...string[]]`, so the mistake is a compile error. |
| 9 | `app.use(attachOutcome)` passed the **factory**, not the handler | The suite hung for 95s until this was found; it is the same zero-arg-factory trap as #8, which is why the rule is now written at the top of `security.ts`. |

### Decisions worth stating

- **401 before 404 under `API_BASE_PATH`.** The authenticated group is mounted at the
  API root, so `authenticate` runs for *every* path under the prefix. An unmatched
  path therefore answers 401 for an anonymous caller and 404 for an authenticated one,
  rather than telling an unauthenticated prober which routes exist. Rationale and the
  alternative are recorded in `router.ts`.
- **`Route.methods` is a `{ get: true }` map, not an array.** Verified by reading the
  layer object at runtime (`scripts/probe-route-layer.ts`); the TypeScript types make
  both shapes look plausible.
- **Express 5 rejects `:id?`.** path-to-regexp v8 removed optional parameters, so
  "with an id" and "without" are two explicit paths. **A bare `*` is also rejected at
  registration**; wildcards must be named (`*splat`). Ground truth for both is
  `scripts/probe-wildcard-routes.ts`, which is referenced from the code that depends
  on it rather than left as a one-off.
- **`instrumentation()` is mounted before `requestLogger()`.** Node runs `finish`
  listeners in registration order, so the reverse order logs requests that arrive
  before their own request-id exists.
- **`/metrics` is served by a second app** on `PORT_METRICS`, so scraping cannot
  spend the API's rate-limit budget or land in the audit log.
- **`readinessRouter(checks, timeoutMs = 5_000)`** takes the deadline as a parameter
  so the timeout path is testable without a five-second test.

### Verified against the library, not assumed

Three behaviours were checked by reading the installed package rather than trusting
documentation or intuition, and each is now pinned by a test:

- Draft-7 rate-limit headers are `RateLimit: limit=N, remaining=M, reset=S` and
  `RateLimit-Policy: N;w=SS`, not the draft-6 triplet.
- `express-rate-limit` v8 does **not** augment Express's `Request` with its per-request
  info, and `RateLimitRequestHandler.getKey` is the only way to read a counter.
- `skipFailedRequests` is implemented *after* the response finishes, so a test that
  sends the next request immediately races the decrement. `settled()` in
  `rate-limit.test.ts` yields one macrotask; without it the suite fails intermittently
  rather than always.

### Testing conventions

- `supertest` types `response.body` as `any`, and `no-unsafe-member-access` refuses
  an assertion against it. `src/test-support/http.ts` holds the single cast
  (`body<T>`, `problem`, `data<T>`); every suite names the shape it expects, so a
  response that stops matching is a type error at the call site.
- `vi.mock` of `platform/db/prisma.js` must spread `importOriginal`. The error handler
  calls `translatePrismaError` on every failure, and a mock that omitted it turned
  every 4xx into an `undefined is not a function` 500 that looked like a routing bug.
- Fake timers do not work with supertest — the socket needs a real event loop. Deadlines
  are injected instead (see `readinessRouter` and `RateLimitError`).
- `express-rate-limit` keeps a per-call memory store, so each test that builds its own
  limiter gets a fresh counter and assertions against `env.RATE_LIMIT_*` are absolute,
  not deltas.

## The auth module

Built entirely from the frontend contract and the `authenticate` middleware, because
§9.1 (identity/RBAC) is the section the truncated guide is missing. Endpoints, all
under `API_BASE_PATH`: `POST /auth/login`, `POST /auth/refresh`, `GET /auth/me`,
`POST /auth/logout`, `GET /auth/sessions` + `DELETE /auth/sessions/:id`,
`POST /auth/switch-facility`, `POST /auth/change-password`.

### Wire-contract decisions made

| Decision | Detail |
|---|---|
| Locked account answers **429 `rate_limited`** | The service throws `RateLimitError` for lockout. An earlier plan said "423 via an error-handler override"; no such override was ever implemented, and 429 keeps lockout uniform with `express-rate-limit`. Errors carrier: `{ reason: "account_locked", retryAfterSeconds }`. A 429 reply does **not** spend the shared login budget (`chargeable` excludes it). |
| Refresh waives the JSON-body rule | Its body is empty by contract (the token is in the cookie), so `requireJsonBody` rejected every well-formed request — the four refresh contract tests all failed 400 until this surfaced. `refreshSchema` is the same empty strict schema, now `.optional()`, and the route skips `requireJsonBody`. CSRF for refresh rests on `SameSite=Lax` + CORS preflight; the other routes keep the full JSON-body rule. |
| Deleted vs inactive refresh reasons | A deleted account (row absent **or** `deletedAt` set) answers `account_deleted`; a present-but-inactive account answers `account_inactive`, so the SPA can branch its recovery copy. |
| Sessions list body is the raw `Paginated` envelope | `{ data, meta }`, exactly what `sendPaginated` writes. `data<T>` unwraps `.data` and is therefore the wrong helper for a list whose body *is* `{ data, meta }`. |
| Refresh/switch-facility re-set cookies with `remember: true` semantics | A session whose user asked for persistence stays persistent across rotation and facility change. |
| Refresh-cookie `maxAge` = remaining ms to `absoluteExpiresAt`, only when `remember` | A persisted cookie must not outlive the token it carries. No `maxAge` otherwise → browser-session cookie. |
| `absoluteExpiresAt` inherited on rotation | Computed once as `min(SESSION_ABSOLUTE_TTL_HOURS, REFRESH_TOKEN_ABSOLUTE_TTL_DAYS)`, carried forward on rotation, so refreshing cannot extend a session past its hard ceiling. `REFRESH_TOKEN_TTL_DAYS` is deliberately unused (single-use tokens). |
| `me()` reads roles **live** | Roles and permissions come from `user.roleBindings` at request time, not from the JWT; the permission list is the sorted union, so a role change applies to live sessions immediately. |
| `switchFacility` drops the old-facility actor | The tenant transaction carries the ambient actor only when `actor.facilityId` matches the new facility, so audit rows carry an explicit `actorId`/`actorEmail`. |
| Replay kills the whole chain | Refresh replay walks `rotatedFromId` and revokes every descendant of a spent token. |

### Gaps recorded (blocked on credentials, or absent from the truncated guide)

- **MFA fails closed.** `login` answers `422 mfa_required` for an MFA-enabled user
  because no completion flow exists. The fix (`Session.mfaSecretEnc` +
  `mfaVerifiedAt`) needs a migration — see Open question 4.
- **`LOGIN_WINDOW_MINUTES` is not implemented.** The schema has no
  `user.lastFailedLoginAt`, so "failures within N minutes" cannot be expressed.
  Lockout is `failedLoginCount >= threshold && lockedUntil > now`.
- **Failed logins are not audited.** `auth.login_failed` has no facility to write
  under, and an attempt has none. Recorded as a gap rather than invented.
- **`CSRF_HEADER_NAME` / `CSRF_ENABLED` are advertised but not enforced.** SameSite
  + the JSON-body rule are the real CSRF boundary; see `auth.router.ts`.
- **A NAT egress can share one public IP.** The login tier is IP-keyed, so a hospital
  behind a single egress IP shares the 10/15min budget. It is operator-tunable via
  `RATE_LIMIT_AUTH_MAX`; the right sharing threshold is an open question.

### Test infrastructure

The fake DB outgrew the auth module once patients needed the same `where`
matcher and interactive `$transaction`; it now lives **shared** at
`src/test-support/fake-db.ts`. It is a module-singleton stand-in for the Prisma
client (`user`/`session`/`userFacility`/`auditLog`/`patient`/`allergen`/
`clinic`/`resource`/`referralCompany`/`appointment` + interactive
`$transaction`) over plain arrays, with a Prisma-flavoured `where`
matcher (`gt/gte/lt/lte/not/in`, `AND`/`OR` — the `OR` because keyset cursors
build real chains), the `user` augmentation `authenticate` selects, and
string-aware `compareOrdered` ordering so UUID keyset tiebreakers sort
correctly. The `include.allergens` sub-query is wired through the same shape a
real Prisma `include` takes. Appointments taught it two more tricks: `where`
values that are **not operator objects recurse as relation filters**
(`{ patient: { emrId, deletedAt: null } }` matches the attached relation), and
the appointment delegate attaches its five relations **before** filtering —
like a query planner, only in reverse order. The directory module added six
lean `findMany` delegates (`clinic`, `resource`, `referralCompany`,
`medicalHistoryEntry`, `drugBatch`, `bed`); the batch and medical-history ones
attach their relation (`drug`, `patient`) before matching, so relation filters
run the same way they do in SQL. Two vitest lessons:

- A `vi.mock` factory must not reference a top-level import at all — `createApp`
  pulls the mocked module graph in first, while the binding is still in its TDZ
  (`Cannot access '__vi_import_5__' before initialization`). The factory resolves
  the singleton with `await import(...)` inside itself.
- Client delegates are plain functions returning `Promise.resolve(...)`, not `async`
  — the repo's `@typescript-eslint/require-await` rejects the synchronous ones, and
  `app.test.ts` established the pattern.

**Up next:** the §1.2 read surface is **complete**. The domain modules run
physiotherapy → antenatal → medical-reports → referrals, and the dashboard module
(`/dashboard/summary`, `/dashboard/nav-counts`, `/alerts`) closed the last read
task (8.x). The six reference lists that used to be §1.2 gaps — `/clinics`,
`/resources`, `/medical-history`, `/referral-companies`, `/drugs/batches` and
`/beds/occupancy` — are live, served by the `directory` module (see below); the
domain modules that own their paths have since absorbed `/beds` (inpatient) and
`/drugs` (pharmacy). What remains is the write surface (admit/discharge, order and
result entry, dispensing, payments, session recording, …) and the 9.x
health/metrics endpoints (`/readyz` waits on real Neon credentials). Deploy
artifacts are done: `ecosystem.config.cjs` + `scripts/backup-db.ps1` (see "The
deployment artifacts" below).

## The patients module

§1.2's `patients` / `getPatient()` land as `GET /api/v1/patients` and
`GET /api/v1/patients/:emrId` (task 7.1). Both sit in the authenticated group
under `requirePermission("patients:read")`.

### Wire decisions made

| Decision | Detail |
|---|---|
| EMR ids are `EMR/YY/MM/NNNN` | Four path segments, so the profile route is `GET /*emrId`, not `:emrId`. Express 5 / path-to-regexp v8 hands a multi-segment wildcard to `req.params` as an **array** (`["EMR","16","05","0001"]`); `patientParamsSchema` preprocesses the array back to a joined string before the `^EMR/\d{2}/\d{2}/\d{4}$` pattern. Behaviour pinned in `scripts/probe-wildcard-routes.ts`. |
| Sort `registeredAt DESC, id ASC` | Newest registration first; keyset cursor carries `[registeredAt, id]`. The two-branch disjunction (`registeredAt` compare, or equal + `id` tiebreaker) is what pushed `compareOrdered` to order strings correctly in the fake. |
| ADR-014 current allergens only | An `include` sub-query filters `effectiveFrom <= now AND (effectiveTo IS NULL OR > now) AND retiredAt IS NULL`; the wire field `recordedAt` is the column `enteredAt`. |
| Money is a display value | `outstandingBalance` / `creditLimit` are `Decimal(18,2)` columns, exposed as JS numbers (`toNumber()` at the boundary) — never arithmetised as numbers, per `shared/money.ts`. |
| Nullable contact fields stay null | `phone` / `email` / `bloodGroup` / `reaction` are `string \| null` on the wire — a recorded divergence, because the frontend `Patient` type types them non-null while its mock data always captured them. |
| Optional fields are omitted, not null | `insurer` (= `insurerName`), `policyNumber`, `lastVisit` (= `lastVisitAt`) appear only when present, matching the contract's optional `?:` members. |
| Same EMR id at another facility is a 404 | `Patient` is in `UNIQUE_WITHIN_TENANT`, so reads use `findFirst` with `{ facilityId, emrId, deletedAt: null }` — never `findUnique` — and the other facility's record is deliberately unknowable (tested). |
| Deleted patients never surface | `deletedAt: null` is part of the base `where` on both read paths. |
| Profile route rejects `/id/` (trailing slash) | The slash adds an empty fifth segment to the wildcard array, which the rejoin then fails against 422 — good: the URL shape alone would otherwise swallow it. |

### Patient search (7.17) — `GET /api/v1/patients/search?q=`

§7.4's ranked combobox now queries the API instead of filtering a client array
(guide C.2). The endpoint reproduces the frontend's ladder exactly, server-side:

| Tier | Condition | Score |
|---|---|---|
| 1 | `emrId` equals `q` (case-insensitive) | 100 |
| 2 | `emrId` ends with `q` | 80 |
| 3 | whitespace-normalised `phone` ends with the normalised query (≥ 4 digits) | 70 |
| 4 | `name` starts with `q` | 60 |
| 5 | `name` contains `q` | 50 |
| 6 | any name token starts with `q` | 40 |

The response is **not** `PatientWire` — it is the combobox's `PatientRef`
(`{ emrId, name, sex, age, phone, billingProfile, outstandingBalance }`), capped
at 8 hits, sorted score → name → EMR id. Hits never carry the allergens include.

| Decision | Detail |
|---|---|
| Literal `/search` precedes the `*emrId` wildcard | The wildcard matches `/search` as one segment ("search" fails the EMR pattern → 422). Registered first + pinned by an HTTP test so a later reorder cannot silently 422 every search. |
| Candidate set is the substring family only | The guide's `full_name % q` (pg_trgm similarity) would admit near-miss typos, but Prisma cannot express it. Recorded divergence: the ladder is unchanged, only the candidate predicate is narrower. |
| Phone matching is whitespace-stripped, not digit-stripped | Both stored forms (+234… and 0…) share a tail, so "2287" / "441 2287" both hit. The raw-substring candidate gate matches the guide's own `p.phone LIKE '%'||$q`; full national-form queries (`08034412287`) are a recorded miss, same as the guide's SQL. A 4-digit floor keeps 1–3 digit queries from scoring as phone matches. |
| `age` uses the server clock | Whole completed years from `dateOfBirth`, clamped at 0; `/meta/today` is not wired into this read yet (Appendix C step 4). |
| Search hits are `phone: string \| null` | Same recorded divergence as `PatientWire` — the column is nullable. |
| `contains` / `mode: "insensitive"` joined the fake-db | The candidate query is the first real use of Prisma's string operators, so the fake's `where` vocabulary grew `contains` and the sibling `mode` modifier — `mode` is peeled off before the keyset `OR`/operator test so `{ contains: q, mode: "insensitive" }` still lands in the operator branch. |

**Typecheck drift fixed in passing:** `createFakeDb` had never initialised the
seven state fields added after it (`departments`, `userCategories`, `roles`,
`permissions`, `rolePermissions`, `userRoles`, `verificationTokens`), and
`FakeVerificationTokenRow.metadata` was `unknown \| null` (a redundant union).
Both surfaced in the first `npm run verify` of this slice and were corrected —
the earlier "gate green" runs at 816 tests had exercised `npm run test` exactly.

**Facility-scoping note for later modules:** the fake does **not** apply the
Prisma tenant extension (`facilityId` auto-injection), so the patients service
states `facilityId` explicitly in every `where`. When a module adds a write
path, `withTenantWrite` + the real extension must be level with this —
the tests' explicit where-clauses should stay in lockstep with the repository.

## The appointments module

§1.2's `appointments` / `appointmentsFor()` / `lossFollowUps` land as
`GET /api/v1/appointments` (keyed on `?patient=`) and
`GET /api/v1/appointments/loss-follow-ups`. Both sit in the authenticated group
under `requirePermission("scheduling:read")`, inside a read transaction so the
tenant GUC is set for RLS. This also cleared a wart in `router.ts`: the mount
table had carried the `/appointments` line as **two** duplicated comments; the
live mount replaces both.

### Wire decisions made

The wire `Appointment` type is the frontend contract
(`hms-frontend/lib/types.ts`), not the table — the table's rows are UUIDs, the
wire's `id` is the `APT/YY/MM/NNNN` business id.

| Decision | Detail |
|---|---|
| Wire `id` is the `APT/…` **business id** | `AppointmentRow.appointmentId`, not the row's UUID. `?patient=` takes an **EMR id or a patient UUID** (ADR-004 "accept either on input"); the EMR branch demands a live patient (`deletedAt: null`), so a deleted patient's record stays undiscoverable. |
| Five relations in one `include` | `patient` (→ `emrId`, `firstName`, `lastName` for `patientEmrId`/`patientName`, per §1.2's "embed `patientName` on every clinical list"), `clinic`, `clinician` (a `User`; the display string is `[title, firstName, lastName]` joined — the mock's "Dr. A. Okonkwo" is itself a composed name), `room` (a `Resource`) and `referralCompany`. No N+1. |
| `clinic` / `department` / `clinician` are `string \| null` on the wire | Their columns are nullable (`clinicId`, `department`, `clinicianId`) — a booking may predate assignments. A recorded divergence from the contract's non-null types, like patients' `phone`/`email`. |
| `room` / `referredBy` / `referralCompany` omitted when absent | Matching the contract's optional `?:` writers — never `null`. |
| Sort `startsAt ASC, id ASC` | A booking grid reads chronologically, which is how the contract's primary `appointments` export is ordered. The contract's `appointmentsFor()` sorts **its own copy** descending for the patient view, so a per-patient query keeps the same ordering rather than branching the API on an audience. |
| Cancelled bookings never surface | `cancelledAt: null` is in the base `where` for both endpoints. The row is kept for audit (reason, encounter link) — it just stops being a schedulable slot. |
| `loss-follow-ups` is the same shape, filtered to `state: "Missed"` | The mock derives `lossFollowUps` by filtering `appointments` by state, so the endpoint is the appointments list with one more predicate — same pagination, same envelope. |

**Bugs this module's tests caught (and one from its own scaffolding):** the
three service-test failures were not module bugs — the test's `T("hh:mm")`
helper glued the fixed `:00:00Z` suffix onto an `HH:MM` prefix, rendering
`2016-05-04T08:00:00:00Z`, which V8 refuses. The probe that isolated it also
proved the fake's relation-attach-before-match ordering, the keyset cursor and
`toEnvelope` were all behaving; a literal advantage of writing the probe.

## The directory module

§1.2 leaves six reference-list paths unmapped to a module: `/clinics`,
`/resources`, `/medical-history`, `/referral-companies`, `/drugs/batches` and
`/beds/occupancy`. They land together in `src/modules/directory` (task 7.3) —
one read-only module whose router file exports a **per-path router factory**, so
`router.ts` mounts each at its fixed prefix without nesting a second router.
Each path insists on its **own** read permission; they are not all
`scheduling:read`. Each returns a plain `{ data }` envelope, not the `Paginated`
one: the frontend mock exports are bare arrays and none of these lists pages.

| Path | Permission | Wire |
|---|---|---|
| `/clinics` | `scheduling:read` | `{ name, departments }[]` |
| `/resources` | `scheduling:read` | `{ id, name, kind, bookedToday }[]` |
| `/medical-history` | `patients:read` | `{ id, patientEmrId, condition, since, status, notes?, recordedAt }[]` |
| `/referral-companies` | `referrals:read` | `{ id, name, contactPerson, phone, email, address? }[]` |
| `/drugs/batches` | `pharmacy:read` | `{ id, brand, batchNo, expiry, stock, unit, forceAvailable }[]` |
| `/beds/occupancy` | `inpatient:read` | `{ total, occupied, available, cleaning, reserved, percentOccupied }` |

`/drugs/batches` and `/beds/occupancy` mount at `/drugs` and `/beds` and register
their literal subpaths — the layout inpatient and pharmacy have since shared
(7.5, 7.9): each owns a sibling route on the same prefix, so no path a client
already knows moves. Absorbing `/drugs/batches` into pharmacy and
`/beds/occupancy` into inpatient are recorded follow-ups. All six sit inside a read transaction
(`withReadTransaction`) so the tenant GUC is set for RLS; every query carries
`facilityId` explicitly (the fake does not apply the tenant extension).

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **Wire `id` is the row's UUID** for Resource, ReferralCompany, DrugBatch and MedicalHistoryEntry | The mock seeds `RES-01` / `RC-01` / `B-1001` / `MH-01` literals, but none of the four tables has a business-id column (`medical_history_entries` is the model behind `MedicalHistoryEntry`). The UUID is the row's identity and is stable forever; a fabricated `RES-<n>` would renumber on reorder and read like a real identifier to a caller. A recorded divergence, in the same book-keeping as patients' nullable `phone`. |
| **`forceAvailable: false` on every batch** | The mock's `true` is a dispense-time UI override ("force availability behind the counter"), not a stock fact, and no schema column stores it — so nothing can be forced. Every row reports `false`; the client's checkbox is inert until a dispense path exists. |
| **`/clinics` has no `id`; `departments` are derived** | The contract type is `{ name, departments }` and it is honoured exactly. Departments are not a stored list — they are the distinct `department` values among the clinic's **live** bookings (`clinicId` + `department` + `cancelledAt: null`), the same data the mock hardcodes per clinic, sorted. |
| `bookedToday` = today's non-cancelled bookings | Per resource, the count whose `startsAt` falls inside the facility's calendar day — `startOfDayInZone(now, DEFAULT_TIMEZONE)`, the same "today" `/meta/today` defines, so a midnight report and a booking grid cannot disagree. Offline resources (`available: false`) do not list. |
| `/medical-history` is per-patient and non-paginated | `?patient=` is **required** and accepts an EMR id or a patient UUID (ADR-004). Base filter: `facilityId + patientId + retiredAt: null + effectiveTo: null` — the current bitemporal slice; the EMR branch also demands a live patient (`deletedAt: null`), so a deleted patient's conditions stay undiscoverable. Sorted `since ASC, id ASC` — onset first, matching the mock's export order. `since` / `status` are `String` columns and pass straight through (status values `Active` / `Chronic` / `Resolved`). |
| `/referral-companies` is the active list | `active: true`, sorted `name ASC, id ASC`. `address` is omitted when the column is null, matching the contract's optional `?:` — same rule as patients' `insurer`. |
| Drug batches are the "dispenseable" list | The mock's own rule, applied literally: `expiryDate >= start of today` **and** `stock > 0`, from an active formulary line (`drug: { active: true }`), sorted FEFO (`expiryDate ASC, batchNo ASC`). `brand` / `unit` come from the related `drug`; `expiry` is the `@db.Date` column rendered as `YYYY-MM-DD` (`toDateKey`), not a timestamp. |
| Bed occupancy counts **active** beds | `total` is active beds only. An unknown status counts as `reserved` rather than silently dropping the bed. `percentOccupied = round(occupied/total × 100)` and `0` when `total` is 0 — the mock's exact formula, including its division guard. |

## The encounters module

§1.2's `encounters` / `encountersFor()` land as `GET /api/v1/encounters` in
`src/modules/encounters` (task 7.4). It ships the **read** surface only — the
clinic queue the report renders; the Chart/SOAP sign/close verb
(`encounters:sign`) waits for the chart flow. One route, one optional
`?patient=` filter (EMR id or patient UUID, ADR-004), plain `{ data }` envelope:
the frontend filters `?state=` client-side against the full list, so the API
re-implements neither pagination nor the client's own filter pills.

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **Ordering mirrors the report page's sort** | "Anything still open sorts first, most recent first within each group" (`openRank`, then `scheduledAt DESC`). The repository fetches `scheduledAt DESC, id DESC`; `Array.prototype.sort` is stable, so sorting the mapped rows by open-rank alone keeps each rank group most-recent-first. Open = `Scheduled` / `Checked in` / `In progress`; closed = `Completed` / `Cancelled`. |
| **`currentStep` appears only while the chart is underway** | The column defaults to `1` on every row, but the contract's mock carries `currentStep` only on `Checked in` / `In progress` — a scheduled or signed-off chart has no "current" step. Sending the column verbatim would report step 1 for a chart nobody started, so the wire omits it outside those two states (same `?state=` pair the page treats as open). |
| `clinic` / `clinician` are `string | null` | The `clinicId` / `clinicianId` columns are nullable and a row can predate staff/clinic assignment — the same book-keeping as appointments' nullable `clinic` / `department` / `clinician`. `clinician` is composed from the `users` row (`title + firstName + lastName`, as appointments does). |
| Cancelled and completed encounters surface | The inverse of appointments' `cancelledAt: null`: the report renders all five states (its pills filter the full list client-side) and the mock's export includes a `Cancelled` row. No cancelled-filter is applied to this read. |
| Optional fields are omitted, never `null` | `startedAt` / `concludedAt` / `primaryDiagnosis` / `referredTo` / `referredSpecialisation` drop out when the column is null, matching the contract's `?:` fields — same rule as patients' `insurer` / `policyNumber`. |
| `?patient=` EMR branch requires a live patient | `{ patient: { emrId, deletedAt: null } }`; the UUID branch filters by `patientId` directly. A deleted patient's encounters stay undiscoverable through the EMR path the frontend always sends. |

## The inpatient module

§1.2's `wards` / `beds` / `admissions` land as three read-only routes in
`src/modules/inpatient` (task 7.5), one per fixed prefix, exported as
**per-path router factories** the same way directory does. All three sit in the
authenticated group under `requirePermission("inpatient:read")` and return a
plain `{ data }` list — a bed board and an admission queue are rendered whole,
so there is nothing to page. Each runs inside `withReadTransaction(fn, {
facilityId })` so the tenant GUC is set for RLS, and every query carries
`facilityId` explicitly.

| Path | Permission | Wire | Filter |
|---|---|---|---|
| `/wards` | `inpatient:read` | `{ name, beds: Bed[] }[]` | — |
| `/beds` | `inpatient:read` | `Bed[]` | `?patient=` (EMR id or UUID) |
| `/admissions` | `inpatient:read` | `Admission[]` | `?patient=`, `?inbound=` |

**`/beds` is a deliberate co-mount.** Directory's `bedsOccupancyRouter` owns the
`/beds/occupancy` gap endpoint on the same prefix; `router.ts` mounts both, and
`recordRoutes` merges the two registrations, so `Allow` on either path stays
correct. An HTTP test asserts both answer through one app. Handing
`/beds/occupancy` over to this module is recorded as a follow-up below — the
directory module was not touched.

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **`Ward` carries no id** | The contract type is exactly `{ name, beds }`, so the ward UUID and its `code` (`MW`) stay server-side. Honoured as written. |
| **`Bed.id` is the row's UUID, not the `MW-01` label** | `beds` has no business-id column (§1.6's "Bed label" row describes `label`, which the wire still carries unchanged). The mock used the label as `id` because a mock has nothing else; the UUID is stable forever, and `Admission.bedId` carries the **same UUID**, so both sides of that join agree. |
| **`Admission.id` is the `ADM/YY/MM/NNNN` business id** | The row's UUID has no wire home — same rule as appointments' `APT/…` and encounters' `ENC/…`. |
| **`Bed.ewsScore` is omitted** | The schema stores no EWS (§1.6 gap 5: *derive on read*), and the bed board derives the band client-side from the patient's latest vitals — nothing on the frontend renders the field. Server-side derivation landed with the vitals read surface (ADR-013, task 7.6 — `VitalReading.ews` on `/vital-readings`). |
| **The occupant is an open bedded admission, not `beds.status`** | `admittedAt` set + `bedId` set + `dischargedAt: null`. The migration calls `beds.status` a denormalised cache; the admission row is the one that knows *who* is in the bed and *when the charge started*. The wire still reports the stored `status` verbatim — reconciling a stale cache is a write-path concern and this surface does not write. A discharged row never holds a bed, even if `bedId` was never cleared. |
| **`Bed.admittedAt` = `bedChargeStartsAt ?? admittedAt`** | Inpatient Care p4: the daily bed charge begins at assignment. The charge-start column is the honest number; the admission time is its fallback for rows predating it. Absent entirely when nobody occupies the bed. |
| **`admitted` / `inbound` are derived, never stored** | `admitted = admittedAt !== null`; `inbound = admitted with bedId null` — byte-for-byte the predicate `idx_admissions_inbound` indexes, so the API and the index can never disagree. `?inbound=true` selects that set; `?inbound=false` is its **complement** (`admittedAt: null` OR bedded), not "all". |
| **`inbound` parses through an idempotent preprocess** | `?inbound` arrives as `"true"` / `"false"`, but `z.coerce.boolean()` is wrong (`Boolean("false")` is `true`) and a plain enum+transform is wrong too: `validate` **swaps its parsed output into `req.query`** before the handler re-parses (the documented `ValidatedRequest` pattern), so the second pass sees a boolean. The schema maps the two literals to booleans and passes booleans through — caught by the HTTP suite, which 422'd on `?inbound=true` after the middleware had accepted it. |
| **`consultant` comes from one batched `users` read** | `admissions.consultantId` has no Prisma relation (schema note: plain foreign key), so the display name is composed from `title + firstName + lastName` exactly as appointments and encounters compose theirs — one `id IN (…)` per request, never one per row. Omitted when the column is null **or** the id dangles. |
| Ordering: wards `sortOrder, name`; beds `sortOrder, label`; admissions `requestedAt DESC, id DESC` | The board draws wards and beds in their configured order (the mock's array order); the queue reads newest-first, with `id DESC` breaking ties so two requests logged in the same second are deterministic. No client-side re-sort — the inbound queue is served by `?inbound=true`, not by filtering a page. |
| Active filters: `wards.active` and `beds.active` | Both lists are live-only. **Recorded divergence:** directory's occupancy counts active beds regardless of their ward's `active` flag, so a bed in a closed ward can appear in `total` while `/beds` no longer lists it. Reconciling the two belongs with the `/beds/occupancy` handover. |
| `?patient=` accepts an EMR id or a patient UUID | ADR-004 as elsewhere: the EMR branch demands a live patient (`deletedAt: null`). On `/beds` the filter answers `bedFor(patient)` — beds are narrowed to the one **that patient** occupies, so another patient's bed can never be handed out. |

### Write-path gaps recorded

Read-only by design — no `POST` / `PUT` / `DELETE` exists on any of the three
prefixes, and `POST /beds` answers **405 + `Allow: GET`** (asserted).

- `inpatient:write`, `inpatient:admit` and `inpatient:discharge` exist in
  `constants.ts` but guard nothing yet. Admit/discharge lands with the
  Inpatient Care write flow: a state change touches `admissions.admittedAt`,
  `beds.status` and the bed-charge ledger **together**, and a half-wired verb
  is worse than an absent one.
- Nothing reconciles a stale `beds.status` (the cache) against its admissions;
  a bed can read `Occupied` with no occupant until the write path lands.
- `/beds/occupancy` still ships from `directory`; absorbing it here (and
  resolving the ward-active divergence above) is the recorded follow-up.

## The nursing module

§1.2's five nursing read surfaces land as five read-only routes in
`src/modules/nursing` (task 7.6), one per fixed prefix, exported as **per-path
router factories** the same way directory and inpatient do. All five sit in the
authenticated group under `requirePermission("nursing:read")` and return a plain
`{ data }` list: an observation chart, a task board, a MAR chart, a balance
chart and an event log are each rendered whole for one patient or one ward, so
paging them would be ceremony over a bounded shift's worth of rows. Each runs
inside `withReadTransaction(fn, { facilityId })` so the tenant GUC is set for
RLS, and every query carries `facilityId` explicitly.

| Path | Permission | Wire | Filter |
|---|---|---|---|
| `/vital-readings` | `nursing:read` | `VitalReading[]` | `?patient=` |
| `/clinical-tasks` | `nursing:read` | `ClinicalTask[]` | `?patient=` |
| `/mar` | `nursing:read` | `MarEntry[]` | `?patient=` |
| `/fluid-balance` | `nursing:read` | `FluidEntry[]` | `?patient=` |
| `/special-events` | `nursing:read` | `SpecialEvent[]` | `?patient=` |

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **`ews` rides on every vitals row (ADR-013)** | `vital_readings` stores no score — the schema comment says *derived on read*. `service.ts` scores each row through `domain/ews.ts` (the verbatim `lib/ews.ts` port) as it maps to the wire, so the client receives `ews: { score, level, label }` and there is exactly one implementation of the banding. `lib/types.ts` predates the decision and has no field for it — the same category of deliberate addition as `patientName` below. This closes the `Bed.ewsScore` deferral recorded under 7.5. |
| **`patientName` rides on every clinical list** | §1.2: "Embedded as `patientName` on every clinical list response". Four contract types carry `patientEmrId` without it and `FluidEntry` carries neither; the pair is required on vitals / tasks / MAR / fluids regardless, and on a special event only where a patient exists. |
| **A ward-level event drops both patient fields** | `special_events.patientId` is nullable (§1.5 gap 4). The relation resolves to null, and the wire omits `patientEmrId` / `patientName` **together** rather than sending nulls the contract types as `string`. A `?patient=` filter never returns a ward event — a ward event belongs to no patient, so it fails both branches of the scope. |
| **Voided readings never surface** | Every vitals read requires `voidedAt: null`. A voided row is the tombstone of a reading the ward has formally withdrawn ("corrected by amendment, never updated destructively"); surfacing it would show a value that no longer stands. Whether an *amendment's superseded* row gets voided is a write-path decision — the read side only honours the flag. |
| **EWS is derived, never persisted** | The same rule as `admitted`/`inbound` under 7.5: no column was invented for the score (§1.6 lists no EWS column), and the derivation happens once, on read. |
| **One `?patient=` schema serves all five** | `nursingListQuerySchema` — a union of patient EMR id and patient UUID (ADR-004), `.strip()` so an unknown query key is tolerated rather than a 422. One `patientScope()` helper builds the predicate for all five models: the EMR branch demands `deletedAt: null`, the UUID branch filters `patientId` directly. No `?status=`: the profile tabs and the clinical-tasks page filter client-side, so a server-side pill would be a second, divergent filter. |
| **`ClinicalTask.startTime` is the `startsAt` column** | The contract's name differs from the schema's; the mapping is literal. Ordering: repository `startsAt DESC, id DESC`, then a **stable** rank sort (Overdue 0 → Due 1 → 2) — the clinical-tasks page's own `rank` copied verbatim, with its secondary `startTime DESC` key already satisfied by the repository order. |
| **MAR's one `comment` field carries two columns** | The schema keeps `notAdministeredReason` (structured) apart from `comment` (free note), but the contract has one `comment` and the mock's "Not administered" row puts the reason there. The free note wins when both were recorded; otherwise the reason surfaces. A row with neither omits the field entirely. |
| **Optional contract fields are omitted, never `null`** | `lastReading` (tasks), `doseGiven` and `comment` (MAR), `patientEmrId`/`patientName` (events) drop out when absent — `?:` in `lib/types.ts` means absent, not null. |
| **Nullable columns stay nullable on the wire** | `recordedBy` on vitals and fluids (`recordedByName String?`) and `strength` on MAR (`String?`) are `string | null`: the mock's seeds always populated them, but a real row can predate the capture. Recorded divergence against contract types that say `string`. |
| Ordering: vitals `recordedAt DESC, id DESC`; tasks `startsAt DESC` + rank; MAR `dueAt ASC, id ASC`; fluids `recordedAt ASC, id ASC`; events `at DESC, id DESC` | Each list mirrors its consumer: `vitalsFor()` newest-first, the task board's rank, `marFor()` reading down the day, a balance chart accumulating chronologically, `specialEventsFor()` newest-first. `id` breaks every time tie so two rows recorded in the same instant stay deterministic. |
| **Wire `id` is the row's UUID** | None of the five models has a business-id column (§1.6's table lists no format for them), so the UUID is the `id` — same rule as `Bed.id`, and the opposite of `APT/…` / `ENC/…` / `ADM/…`. |
| Columns with no contract home are dropped | `admittedAt`/`administeredAt`/`administeredById` (MAR), `fluidType`/`notes` (fluids), `actionTaken`/`resolvedAt`/`wardId` (events) render nowhere in `lib/types.ts`. They stay server-side rather than growing the wire past the contract. |

### Write-path gaps recorded

Read-only by design — no `POST` / `PUT` / `DELETE` exists on any of the five
prefixes, and a `POST` answers **405 + `Allow: GET`** on all five (asserted as
one table).

- `nursing:write` and `nursing:administer` exist in `constants.ts` but guard
  nothing yet. Recording an observation, ticking a task or administering a dose
  means writing vitals, task counters, MAR status **and** stock movement
  together — the Inpatient Care write flow — and a half-wired verb is worse
  than an absent one.
- The amendment path is unproven: nothing yet writes a replacement
  `vital_readings` row or sets `voidedAt`, so whether a superseded reading is
  voided or merely outranked by `recordedAt DESC` is decided when that flow is
  built. The read side already honours the flag.
- MAR administration, task completion and fluid recording all mutate counters
  (`timesGiven`, `completedCount`, running balance totals) that no read here
  computes — the chart shows stored rows only until the write path lands.

## The laboratory module

§1.2's lab worklist lands as one read-only route in `src/modules/laboratory`
(task 7.7): `GET /api/v1/lab-requests`, exported as a **router factory** the
same way directory, inpatient and nursing are. It sits in the authenticated
group under `requirePermission("lab:read")` and returns a plain `{ data }`
list — a bench worklist is rendered whole for one patient or one bench, so
paging would be ceremony over a shift's worth of rows. It runs inside
`withReadTransaction(fn, { facilityId })` so the tenant GUC is set for RLS,
and every query carries `facilityId` explicitly.

| Path | Permission | Wire | Filter |
|---|---|---|---|
| `/lab-requests` | `lab:read` | `LabRequest[]` (§1.2 lab block, `lib/types.ts:197`) | `?patient=` |

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **Wire `id` is the `LAB/YY/MM/NNNN` business id** | `lab_requests.labRequestId` is a real column (§1.6 gives the format), so the rule is the one appointments' `APT/…`, encounters' `ENC/…` and admissions' `ADM/…` follow: the row UUID has no wire home. Nursing's UUID rule applies only where no business id exists. |
| **`specimen` is a two-column bundle gated on both** | The contract types it `{ takenAt, takenBy }` — both members required inside the optional object — so it surfaces iff `specimenTakenAt !== null && specimenTakenById !== null`. A timestamp with no taker id would force `takenBy` to be invented, and `takenAt` alone is a partial claim, so the whole bundle drops. |
| **The taker resolves through one batched read** | `specimenTakenById` is a bare `String?` with no Prisma relation, so the service collects every taker id on the page and resolves them in a single `user.findMany({ id: { in: ids } })`, composing `[title, firstName, lastName].filter(Boolean).join(" ")` — the way appointments and encounters compose theirs ("Lab. Tech. A. Ojo"). |
| **A dangling taker id keeps the bundle and reports the raw id** | Recorded divergence: the collection happened, and hiding its timestamp because the taker left the directory would misreport the workflow. The wire carries `"u-3"` where the contract intends a human name. The opposite failure — no taker id at all — drops the bundle, per the row above. |
| **`result[]` is a nested include, not a second round-trip** | `{ where: { voidedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }` — results in the order the lab entered them (the mock's `labResultsFor()` order), `id` breaking same-instant ties. A voided result never surfaces: it is the tombstone of a withdrawn result, the same rule as voided vitals under 7.6. |
| **`value` renders `valueText ?? String(valueNumeric)`** | The schema keeps textual and numeric forms in separate columns; the contract has one `string`. Textual wins, a numeric stringifies (`11.4` → `"11.4"`), and a row with neither reports `""` — `LabResult.value` is `string`, not `string \| null`. |
| **`unit` / `referenceRange` render `""` when absent** | Both are required `string`s on `LabResult`, so the nullable columns become `""`, never null. A recorded range passes through verbatim — the mock's en dash (`"3.9 – 5.5"`) included. |
| **`flag` is omitted when null** | `flag?:` in `lib/types.ts` means absent. Under `exactOptionalPropertyTypes` the mapper casts through `LabResultFlagWire` (the bare union): `LabResult["flag"]` also admits `undefined`, which would defeat the omission. |
| **`receivedAt` is the `specimenReceivedAt` column** | The contract's name differs from the schema's; the mapping is literal — the same rename class as `ClinicalTask.startTime` ← `startsAt` under 7.6. |
| **Optional contract fields omit, never null** | `panel`, `specimen`, `receivedAt`, `result`, `approvedAt` and `rejectedReason` drop out when their column is null — `?:` in `lib/types.ts` means absent, and `exactOptionalPropertyTypes` forbids writing `undefined` into them. |
| **One `?patient=` schema, no `?state=`** | `labRequestsQuerySchema` — a union of patient EMR id and patient UUID (ADR-004), `.strip()` so an unknown query key is tolerated rather than a 422. The EMR branch demands `deletedAt: null`, so a deleted patient's requests are not discoverable; the UUID branch filters `patientId`. No `?state=`: the lab page's pills filter client-side, and a server-side pill would be a second, divergent filter. |
| Ordering: `requestedAt DESC, id DESC` | Mirrors the mock's `labsFor()` — newest request first, the row UUID breaking same-instant ties so the order is total. |
| **`"Open Request"` keeps its capital R** | The union is transcribed verbatim from `LabState` (`lib/types.ts:187`) into `LabStateWire`. The imaging module's `"Open request"` (lowercase r) is a different value in a different vocabulary; `status-registry.ts` preserves both and neither mapper may unify them. |
| **`patientName` is `${firstName} ${lastName}`** | The codebase-wide convention — §1.2: "Embedded as `patientName` on every clinical list response". |
| Columns with no contract home are dropped | `clinicalNotes`, `resultFilledAt`/`resultFilledById`, `rejectedAt`, `cancelledAt`/`cancelReason`, `hasCriticalResult` and `billLineId` on the request; `refLow`/`refHigh`, `isCritical`/`criticalAcknowledged*`, `performedAt`/`performedById`, `notes` and `voidReason` on a result; and the catalogue/encounter/clinician id columns (`testId`, `panelId`, `clinicId`, `encounterId`, `orderedById`) — none renders in `LabRequest` / `LabResult`. They stay server-side rather than growing the wire past the contract. (`approvedAt` and `rejectedReason` **do** map; only `rejectedAt` has no home.) |

### Write-path gaps recorded

Read-only by design — no `POST` / `PUT` / `DELETE` exists on the prefix, and a
`POST` answers **405 + `Allow: GET`** (asserted).

- `lab:write` and `lab:approve` exist in `constants.ts` but guard nothing yet.
  Filling a result, approving or rejecting it writes `lab_results` rows, the
  request's state, the `resultFilled*` / `approved*` / `rejected*` stamps and
  the escalation flag **together** — the Laboratory write flow — and a
  half-wired verb is worse than an absent one.
- `approvedAt` / `rejectedReason` have columns and mappers but no writer: the
  read side surfaces them the moment the write flow stamps them.
- Nothing raises `hasCriticalResult` or acknowledges `isCritical`, so the
  escalation path stays dark even though the read side drops both columns.

## The imaging module

§1.2's imaging worklist lands as one read-only route in `src/modules/imaging`
(task 7.8): `GET /api/v1/imaging-requests`, exported as a **router factory**
the same way laboratory is. It sits in the authenticated group under
`requirePermission("imaging:read")` and returns a plain `{ data }` list for
the same reason the lab one does — the page renders its worklist whole and
filters its tabs client-side. It runs inside
`withReadTransaction(fn, { facilityId })` so the tenant GUC is set for RLS,
and every query carries `facilityId` explicitly.

| Path | Permission | Wire | Filter |
|---|---|---|---|
| `/imaging-requests` | `imaging:read` | `ImagingRequest[]` (§1.2 imaging block, `lib/types.ts:235`) | `?patient=` |

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **Wire `id` is the `SCYY/MM/DD/NNNN` business id** | `imaging_requests.imagingRequestId` — the date-embedded §1.6 pattern the schema comment calls out — so the same rule as labs' `LAB/…` and appointments' `APT/…`: the row UUID has no wire home. |
| **`attachments` are filenames, not storage rows** | §1.5 gap 16 turned the contract's `string[]` into real storage metadata; the wire keeps the contract's shape and ships each live attachment's `fileName` in upload order. |
| **The join is an implicit m2m** | `ImagingRequest.attachments Attachment[]` through `imaging_request_attachments`; the repository includes it with `{ where: { deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }` — upload order with `id` breaking ties, and a soft-deleted attachment never surfaces (the same tombstone rule as voided lab results). |
| **Arrays omit when empty, never `[]` or `null`** | `attachments?:` means absent — a request with no live files drops the key entirely, mirroring lab's `result`. The fake joins the two sides through a **test-only `attachmentIds` array** on the fake row (a fake-db affordance, never a column). |
| **Optional contract fields omit, never null** | `capturedAt`, `reportNotes`, `attachments`, `approvedAt` and `rejectedReason` drop out when their column is null. |
| **One `?patient=` schema, no `?state=`** | `imagingRequestsQuerySchema` — the same union of EMR id and patient UUID (ADR-004), the same `.strip()` and the same `deletedAt: null` EMR branch laboratory and nursing use. No `?state=`: the imaging page's pills filter client-side. |
| Ordering: `requestedAt DESC, id DESC` | Mirrors the mock's `imagingFor()` — newest first, `id` breaking same-instant ties. |
| **`"Open request"` keeps its lowercase r** | Transcribed verbatim from `ImagingState` (`lib/types.ts:228`). The lab module's `"Open Request"` (capital R) never crosses domains — `status-registry.ts` keeps the two vocabularies apart, and this mapper passes its own through as-is. |
| **`Cancelled` is in `TRANSITIONS` but not the wire union** | The registry allows `Open request → Cancelled` (`status-registry.ts:735`, the mock's cancel path), but `ImagingState` has no `Cancelled` member — unlike lab, where `"Cancelled"` **is** in `LAB_STATES`. The read side passes whatever the row carries through verbatim; the write flow that introduces a cancellation must decide whether the union grows or the transition dies. The read surface does not invent a state the contract cannot type. |
| **`patientName` is `${firstName} ${lastName}`** | The codebase-wide convention. |
| Columns with no contract home are dropped | `clinicalNotes`, `bookedResourceId`/`scheduledAt`, `reportedAt`/`reportedById`, `rejectedAt`, `cancelledAt`/`cancelReason`, `billLineId` and the relation-id columns (`clinicId`, `encounterId`, `investigationId`, `requestedById`) render nowhere in `ImagingRequest`. They stay server-side rather than growing the wire past the contract. (`approvedAt` and `rejectedReason` **do** map; only `rejectedAt` has no home.) |

### Write-path gaps recorded

Read-only by design — no `POST` / `PUT` / `DELETE` exists on the prefix, and a
`POST` answers **405 + `Allow: GET`** (asserted).

- `imaging:write` and `imaging:approve` exist in `constants.ts` but guard
  nothing yet. Capturing a study, attaching files, signing off a report and
  approving or rejecting it write `capturedAt`, the attachment join,
  `reportNotes`, the state and the approval stamps **together** — the Imaging
  write flow — and a half-wired verb is worse than an absent one.
- Nothing yet uploads storage objects, so the m2m rows only appear once a
  storage write path exists; the read side reads whatever the join holds.
- `reportedAt` / `reportedById` have no contract home and no writer — the
  report sign-off moment is observable only through the state change.

## The pharmacy module

The prescription and drug-catalogue read surfaces in `src/modules/pharmacy`
sit in the authenticated group under `requirePermission("pharmacy:read")`.
Stock management adds an all-batches view and an atomic batch receipt workflow,
guarded by `pharmacy:manage_stock`. Reads run inside
`withReadTransaction(fn, { facilityId })`; receipts run inside
`withTenantTransaction` so the batch change, stock ledger entry and audit row
commit together.

| Path | Permission | Wire | Filter |
|---|---|---|---|
| `/prescriptions` | `pharmacy:read` | `Prescription[]` (§1.2 pharmacy block, `lib/types.ts:252`) | `?patient=` |
| `/drugs` | `pharmacy:read` | `Drug[]` — the **active drug catalogue** (no frontend type) | — |
| `/drugs/batches/stock` | `pharmacy:read` | All batch rows with drug, expiry, on-hand, reserved, cost and supplier | — |
| `/drugs/batches/receipts` | `pharmacy:manage_stock` | `POST { rows: Receipt[] }`, 1–100 rows | — |

**`/drugs` is a deliberate co-mount, and a recorded addition.** §1.2 gives
`drugBatches` → `GET /drugs/batches` and nothing else under `/drugs`; directory
already owns that route. The task's scope asks the pharmacy module for "the rest
of `/drugs/*`", so `drugsRouter()` adds `GET /drugs` — the formulary a
prescription is written from — and `router.ts` mounts it beside
`drugBatchesRouter()` under the same prefix. `recordRoutes` merges the two
registrations, so `Allow` on either path stays correct; an HTTP test asserts
both answer through one app. Directory's batches route is **not** absorbed here
— that handover is recorded as the follow-up, exactly as inpatient left
`/beds/occupancy` with directory.

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **Wire `id` is the `RX/YY/MM/NNNN` business id** | `prescriptions.prescriptionId` is a real column (`ID_SERIES.PRESCRIPTION`, §1.6), so the rule is the one labs' `LAB/…`, appointments' `APT/…` and imaging's `SC…` follow: the row UUID has no wire home. |
| **A prescription line's `id` is the row UUID** | `prescription_lines` has no business-id column and §1.6 lists no format for one; the mock's `RX/16/05/0401-1` label has nothing to map from. The UUID is the line's stable identity — the same rule as `Bed.id` and the nursing rows, and the inverse of the parent. |
| **`substitution` is an all-or-nothing bundle** | The contract types all four members (`from` / `to` / `reason` / `at`) as required inside the optional object, so it surfaces iff `substitutionFrom`, `substitutionTo`, `substitutionReason` and `substitutedAt` are all set. A partial record would force one member to be invented, so the whole bundle drops — the same rule laboratory applies to its `specimen` bundle. |
| **`cost` / `outstandingBill` are `Decimal` → display numbers** | `prescriptions.cost` and `outstandingBill` are `Decimal(18,2)`; the wire serialises them with `.toNumber()`. The `MoneyValue` facade accepts the fake's plain number, so the mapper is the same in both worlds. Money is never a float *server-side*; the contract types these as display `number`, and the mapper converts at the boundary. |
| **Optional contract fields omit, never null** | `formulary`, line `dose` / `note`, `allergyAlert`, `substitution`, `dispensedAt`, `cost` and `outstandingBill` drop out when their column is null — `?:` in `lib/types.ts` means absent, and `exactOptionalPropertyTypes` forbids writing `undefined` into them. |
| **One `?patient=` schema, no `?state=`** | `prescriptionsQuerySchema` — a union of patient EMR id and patient UUID (ADR-004), `.strip()` so an unknown query key is tolerated. The EMR branch demands `deletedAt: null`, so a deleted patient's prescriptions are not discoverable; the UUID branch filters `patientId`. No `?state=`: the pharmacy page's pills filter client-side. |
| Ordering: `writtenAt DESC, id DESC`; lines `sortOrder ASC, id ASC` | Mirrors `prescriptionsFor()`, which sorts `writtenAt` descending; the row UUID breaks same-instant ties. Lines come back in their configured order with `id` breaking ties. |
| **`state` / `origin` / `writtenVia` pass through verbatim** | Transcribed from `lib/types.ts` into the wire unions (`"Open" \| "Filled" \| "Completed" \| "Substituted" \| "Cancelled"`, `"Internal" \| "External"`, and the three `writtenVia` values). The mapper casts, never re-maps; `status-registry.ts`'s `PRESCRIPTION_STATES` / `PRESCRIPTION_ORIGINS` / `PRESCRIPTION_WRITTEN_VIA` are the source of truth. |
| **`patientName` is `${firstName} ${lastName}`** | The codebase-wide convention. |
| **`GET /drugs` is grounded in the `Drug` model, not a frontend type** | No `Drug` type or consumer exists in `lib/types.ts` / `lib/mock-data.ts`, so the shape is the `Drug` columns and nothing else: `{ id (UUID), generic, brand, strength, form?, formulary?, unit, packSize, unitPrice, requiresColdChain, controlled }`. `active` is a filter, not a field — only `active: true` rows list. The divergence is recorded here rather than invented into the contract. |
| Active catalogue ordering: `generic ASC, brand ASC, strength ASC, id ASC` | The order a prescriber scans a formulary — alphabetical by generic, then brand and strength, `id` last so the order is total. `unitPrice` is a `Decimal(18,2)` serialised as a display number. |
| **Inactive drugs never surface** | `active: true` mirrors the rule the `/drugs/batches` list applies through its related drug, so a retired formulary line is neither prescribable nor dispensable. |

### Write-path gaps recorded

- Receipts create a batch or increment its existing stock, requiring the same
  expiry date for an existing drug/batch pair. Every receipt appends a
  `drug_stock_moves` row and an audit row in the same transaction. The frontend
  supports a single manual receipt or an atomic CSV upload with preview and
  validation.
- `pharmacy:write` exists in `constants.ts` but guards nothing yet. Filling a
  prescription writes `prescriptions.state`, the dispense / cost / bill stamps
  **and** a FEFO `drug_stock_moves` ledger entry **together** — the Pharmacy
  write flow — and a half-wired verb is worse than an absent one.
- Dispensing and stock adjustment are not implemented yet.
- `substitution*` / `dispensedAt` / `cost` / `outstandingBill` have columns and
  mappers but no writer: the read side surfaces them the moment the write flow
  stamps them.
- `/drugs/batches` still ships from `directory`; absorbing it here (and deciding
  whether the catalogue and the batch list share a repository) is the recorded
  follow-up.

## The procedures module

`src/modules/procedures` (task 7.10), exported as a **per-path router factory**
and mounted from `http/router.ts`:

| Path | Permission | Wire | Query |
|---|---|---|---|
| `/api/v1/procedures` | `procedures:read` | `ProcedureRequest[]` | `?patient=` |

The route sits under the group's `authenticate` + `requireTenant`, then demands
`procedures:read`. The service runs inside `withReadTransaction` with
`requireFacilityId()`, and the repository resolves six relations in one
`include`: `patient`, `resources`, `consumables`, `medications`, `notes` and the
live `attachments`. The page renders the worklist whole and filters its status
pills client-side, so there is no `?state=`.

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| Wire `id` is the `procedureId` business id | `RQYY/MM/NNNN` (no slash after the prefix, §1.6), never the row UUID — the same rule as `LAB/…`, `SC…` and `RX/…`. |
| A note's `id` is the row UUID | `procedure_notes` has no business id, so the row UUID ships; the mock's `PN-1` has no schema home (as `prescription_lines` does). |
| `ProcedureNote.type` comes from `noteType` | The column is `noteType`; the contract names the field `type`. The mapper casts, never re-maps. |
| `consumables[].name` comes from `item` | The inline contract line is `{ name, quantity }`; the column is `item`. |
| `medicationsUsed` is composed | `procedure_medications` keeps `drug` / `dose` / `route` apart; the mapper joins non-null parts with single spaces, reproducing the mock's `"Cefuroxime 1.5 g IV"`. |
| **`equipment` is omitted — no schema home** | The contract lists `equipment?: string[]`, but `ProcedureRequest` has no such column or relation. The read surface never invents one; recorded here rather than fabricated. |
| Optional contract fields omit, never null | `category`, `primaryDiagnosis`, `requestNote`, `referredBy` and every child list drop out when their column is null or the list is empty. |
| Ordering: `requestedAt DESC, id DESC`, then a stable status-rank sort | The repository's order is canonical; the service stable-sorts rank `Started=0`, `Open=1`, else `2`, mirroring the page's own sort so API order and page order cannot drift. Child order is `createdAt ASC, id ASC` (notes `at ASC, id ASC`); tables carry no `sortOrder`. |
| `?patient=` accepts an EMR id or a patient UUID | ADR-004; the EMR branch demands `patient.deletedAt: null`, the UUID branch filters `patientId`. `.strip()` tolerates unknown query keys. |
| `status` / `billing` / `orderedVia` pass through verbatim | Transcribed into wire unions; `status-registry.ts` is the source of truth. Attachments are filtered `deletedAt: null`. |

### Write-path gaps recorded

Read-only by design — a `POST` answers **405 + `Allow: GET`** (asserted).

- `procedures:write` exists in `constants.ts` but guards nothing yet. Starting,
  concluding and cancelling a procedure writes `status` + the stamp **and** the
  pre-op checklist verification and the bill line together; a half-wired verb is
  worse than an absent one.
- `ProcedureChecklistItem` and `equipment` are read by nothing — the checklist
  template and the theatre equipment list land with the Procedures write flow.
- `scheduledAt` / `startedById` / `concludedById` / `procedureTypeId` have
  columns and relations but no contract home, so they never ship.

## The consumables module

`src/modules/consumables` (task 7.11), likewise a **per-path router factory**:

| Path | Permission | Wire | Query |
|---|---|---|---|
| `/api/v1/consumable-requests` | `consumables:read` | `ConsumableRequest[]` | `?patient=` |

The route is group-authenticated, then `consumables:read`. The service runs
inside `withReadTransaction` with `requireFacilityId()`; the repository resolves
the `patient` embed. The page filters its tabs client-side, so no `?state=`.

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| Wire `id` is the `NDC/YY/MM/NNNN` business id | `consumableRequestId`, never the row UUID — the same rule as the other clinical lists. |
| `state` passes through verbatim | `"Open" \| "Filled" \| "Completed" \| "Cancelled"`, matching `CONSUMABLE_STATES`; the mapper casts. |
| Optional fields omit, never null | `quantity`, `batch`, `cancelReason` drop out when their column is null. |
| **Ordering: `requestedAt DESC, id DESC`** | The mock's `consumableRequests` array is unordered (`consumablesFor()` does not sort), so no page order exists to reproduce. Newest-first is the codebase-wide clinical-list convention; the divergence is recorded rather than invented. |
| `?patient=` accepts an EMR id or a patient UUID | ADR-004; the EMR branch demands `patient.deletedAt: null`. `.strip()` tolerates unknown query keys. |

### Write-path gaps recorded

Read-only by design — a `POST` answers **405 + `Allow: GET`** (asserted).

- `consumables:write` exists in `constants.ts` but guards nothing yet. Filling,
  completing and cancelling a request writes `state`, the quantity / batch stamps
  **and** the issuing stock move **together** — the Consumables write flow.
- `filledAt` / `completedAt` / `requestedById` / `clinicId` have columns and
  relations but no contract home, so they never ship.

## The billing module

`src/modules/billing` (task 7.12) exports **three per-path router factories**,
mounted from `http/router.ts`:

| Path | Permission | Wire | Query |
|---|---|---|---|
| `/api/v1/billing` | `billing:read` | `BillLine[]` (+ patient embed) | `?patient=`, `?tab=` |
| `/api/v1/invoices` | `billing:read` | `Invoice[]` (real Prisma row) | `?patient=`, `?billingProfile=` |
| `/api/v1/claims` | `billing:read` | `Claim[]` (exact contract) | `?patient=` |

Each route is group-authenticated, then demands `billing:read`. Every service runs
inside `withReadTransaction` with `requireFacilityId()`; the repository resolves the
`patient` embed. All three are thin read lists: the pages own their tabs and pills,
so no server-side `?state=` / `?billed=` exists.

### Wire decisions and recorded divergences

| Decision | Detail |
|---|---|
| **`/billing` serves the seven-category `BillLine` contract**, not the page-local `UnbilledLine` | `lib/types.ts` declares `BillLine` with all seven `BILLING_CATEGORIES`; the mock's `UnbilledLine` narrows `category` to `"Lab" \| "Procedure" \| "Radiology"`. The contract type is the real one; the client narrows if it wants the mock's three. |
| **`/billing` adds `patientEmrId` / `patientName`** | §1.2 embeds `patientName` on every clinical list response; the `UnbilledLine` the page renders needs both to link the patient, and `BillLine` carries neither. Additive, never replacing a contract field. |
| Wire `id` on a bill line is the row UUID | `bill_lines` has no business-id column and §1.6 lists no format for one — the same rule as `vital_readings` / `clinical_tasks`. |
| **The guide says `GET /billing/unbilled?tab=…`; the mount table says `GET /billing`** | The frontend's own router and `http/router.ts`'s mount comment fix `/billing`, so that is the path shipped; `?tab=` is kept, selecting one of the eight `BILLING_TABS`. A divergence recorded rather than reconciled, because the path is not negotiable here. |
| `?tab=` is filter-only, omitted from the wire | The tab is how the queue is filtered, not a property of the row, and the contract has no such field. `bill_lines.tab` is unconstrained — `billing_tab` is a declared `StatusDomain` absent from `STATUS_REGISTRY` — so `?tab=` is validated by zod against `BILLING_TABS` only. No default tab server-side; an absent `?tab=` returns every live line. |
| `voidedAt: null` is required on a bill line | A voided charge is not a charge; the predicate demands `voidedAt: null` rather than shipping a tombstone. |
| **`/invoices` has no frontend type — it serves the real Prisma `Invoice` row shape** | `lib/types.ts` declares no `Invoice` (nor any `Payment`), so there is no `?:` contract to honour: money columns are display numbers and nullable columns stay `null`. Wire `id` is the `invoiceNumber` business column; §1.6 registers no invoice series, so it is passed through whatever the write path assigned, never invented. `voidedAt` / `voidReason` are exposed, and voided invoices are **not** filtered, because the page needs to show a void. |
| `/claims` maps the exact `Claim` contract | `id` is the `claimId` (`CLM/YY/MM/NNNN`, §1.6), `insurer` is `insurerName`, `lines` is the denormalised `lineCount`. `paidAt` / `paCode` omit when null rather than shipping `null`. |
| `state` passes through verbatim | `CLAIM_STATES` is `"Draft" \| "Open" \| "Paid"`, but `schema.prisma` documents `"Rejected"` as an insurer-set state; the read surface passes whatever the column holds through rather than discarding a real claim. Recorded. |
| **Ordering: `orderedAt` / `issuedAt` / `raisedAt` `DESC, id DESC`** | No page order exists for any of the three (the mocks are unordered arrays), so newest-first with an `id DESC` tiebreak is the codebase-wide clinical-list convention; the divergence is recorded rather than invented. |
| `?patient=` accepts an EMR id or a patient UUID on all three | ADR-004; the EMR branch demands `patient.deletedAt: null`, the UUID branch filters `patientId`. `.strip()` tolerates unknown query keys. |
| `?billingProfile=` on `/invoices` only | The guarded `"Private" \| "Insurance"` vocabulary from `BILLING_PROFILES`. |

### Task 10.12 write paths

The billing write-path now has transactional handlers for `POST /billing/charge`,
`POST /invoices`, `POST /payments`, `POST /claims`, claim submit/payment, and
`POST /write-offs` with second-person approval/rejection above the configured
threshold. Charge amounts are recomputed from the active facility `FeeItem` price
in integer cents; duplicate source orders are rejected, and invoices/claims only
attach live unbilled/unclaimed lines. Receipt allocations are explicit rows in
`PaymentAllocation`, migrated from historical single-invoice payments and covered
by tenant RLS. Existing single-invoice payment requests remain compatible.

The public `/payments/gateway/webhook/:provider` is mounted outside bearer
authentication and matches raw-body HMAC signatures, transaction provider,
amount and currency before settlement. The facility's settings JSON stores the
active provider only; provider credentials remain deployment secrets.

`POST /billing/charge` takes a fee item and explicit source metadata; order-domain
services remain responsible for invoking it in their own atomic order workflows
as those write modules are implemented. Invoice business IDs remain opaque
`INV-<UUID>` values because §1.6 defines no invoice series.

### Task 10.10 unified inventory and fee catalogue

The facility-scoped `FeeItem` catalogue is exposed at `/fees` and supplies the
price/category used by `/billing/charge`; the dashboard presents its category
and clinic-group breakdown. The unified `/inventory` module exposes items,
stores, suppliers, on-hand levels and an append-only stock-move ledger, separate
from pharmacy's FEFO `DrugBatch` workflow. Migration `0006_fees_payments_inventory`
adds these models and their tenant policies; `0007_payment_allocations` adds
multi-invoice receipt allocations. Payment route and gateway adapter tests cover
manual allocation, provider initiation, signed webhook settlement, amount
conversion and signature rejection.

## The physiotherapy, antenatal, medical-reports and referrals modules

The four modules that close §1.2 (tasks 7.13–7.16) follow the same shape as the
billing/consumables reference lists: one per-path router factory each, a
`withReadTransaction` service, a repository that owns the query, plain `{ data }`
lists and no `?state=` pill (each page filters client-side). They are mounted
from `http/router.ts` and were touched in the same session.

| Path | Permission | `?patient=` | Wire `id` | Order |
|---|---|---|---|---|
| `/physiotherapy` | `physiotherapy:read` | EMR id or UUID | `PT/YY/MM/NNNN` | `physiotherapyId ASC, id ASC` |
| `/antenatal` | `antenatal:read` | EMR id or UUID | **none** (contract has no id) | `bookedAt DESC, id DESC` |
| `/medical-reports` | `medical_reports:read` | EMR id or UUID | `MR/YY/MM/NNNN` | `requestedAt DESC, id DESC` |
| `/referrals` | `referrals:read` | — (no patient in contract) | row UUID | `createdAt DESC, id DESC` |

### Wire decisions and recorded divergences

- **`?patient=` mounting vs the guide's sub-paths.** The guide §1.2 rows name
  `/physiotherapy/sessions`, `/antenatal/enrollments` and similar; the router's
  commented mounts and the frontend's `lib/api` calls name the bare prefixes
  above. The explicit mount table wins — recorded, not silently reconciled.
- **Physiotherapy `id` is the business id, not the row UUID.** `PT/YY/MM/NNNN`
  (§1.6) is the identity the page uses; same rule as `APT/…` and `LAB/…`.
  Ordering is registration order because the page partitions its own
  Upcoming/Past groups by `bookedAt`.
- **Antenatal has no `id` at all.** The contract carries no identity field; the
  EMR id keys the page. `lmp`/`edd` are `@db.Date` and serialise `YYYY-MM-DD`
  (a calendar date, not an instant) so a midnight timestamp cannot drift a day.
  `obstetrician` is the denormalised `obstetricianName` column, not a resolved
  `User`; `obstetricianId` is never selected.
- **Medical reports `referralCompany` is the related company's `name`**, a
  separate field from the free-text `referredBy`; a note's `id` is the row UUID
  (there is no note business-id series — the mock's `MRN-1` was a placeholder).
  Notes order `at ASC, id ASC` (chronological). The mock's `medicalReports`
  array is a flat literal with no order, so newest-first is a recorded
  divergence, `id DESC` making it total.
- **Referrals `id` is the row UUID.** There is no `RF/…` business-id column and
  §1.6 registers no referral series; the mock's `RF-01` was a placeholder.
  `companyId`/`companyName` come from the non-nullable `company` relation, so
  there is no "unknown company" fallback. `patient`, `reason`, the response
  window and notes have columns but no contract home and never ship.
- **Optional contract fields omit, never `null`** — the same rule as every other
  list: `notes` (physiotherapy), `complicationNote`/`lmp`/`fatherBloodGroup`/
  `gravida`/`para`/`miscarriages`/`packagePlan` (antenatal), `requestNote`/
  `referredBy`/`referralCompany`/`notes` (medical reports).
- **All four are facility-scoped** through `requireFacilityId()` and an explicit
  `facilityId` predicate; the three patient-keyed lists accept an EMR id or a
  patient UUID (ADR-004) and the EMR branch requires a live patient.

### Write-path gaps recorded

There is no write verb in any of the four. `physiotherapy:write`,
`antenatal:write` and `referrals:write` exist in `constants.ts` but guard
nothing; medical reports has **no** write permission in the vocabulary at all.
Recording a physiotherapy session and decrementing the package, booking an
enrollment and its visits, approving/annotating/releasing a report, and
recording a referral each write a row **and** a child/JSONB collection **and** a
stamp together, so a half-wired verb is worse than an absent one. Those flows
are the remaining work behind these reads.

## The dashboard module

`src/modules/dashboard` serves the three reads task 8.x owns, all behind
`dashboard:read` and all returning a plain `{ data }` envelope (objects and a
bare array, never `Paginated`):

- `GET /api/v1/dashboard/summary` — the 23-key KPI object.
- `GET /api/v1/dashboard/nav-counts` — the 8 sidebar route depths.
- `GET /api/v1/alerts` — the topbar feed, four branches in `lib/alerts.ts`'s order.

`/meta/today` was already mounted by `metaRouter` (task 6.x) and is deliberately
untouched; this task adds only the three paths above.

### The 22-vs-23 KPI discrepancy

`guide.md` §1.2 calls the summary "22 KPIs"; the frontend's `dashboardCounts()`
returns **23 keys**. The shipped code is the contract, so 23 is served. `beds` is
not a count — it is the `bedOccupancy()` **object**, which is almost certainly why
the guide is off by one. The HTTP test pins the exact 23-key set so neither the
count nor the extra key can drift silently.

### Wire decisions and recorded divergences

- **One summary, two projections.** `nav-counts` calls the same `computeSummary`
  as the summary and maps eight route keys off it, so a sidebar badge and the
  dashboard tile for a queue can never disagree. `imagingOpen` (imaging requests
  in `"Open request"`) exists only to feed `nav-counts` and is **stripped from the
  summary wire** before it leaves.
- **`beds` reads the `beds.status` cache** (active beds; an unknown status counts
  as `reserved`; an empty facility reads `0`), mirroring directory's
  `/beds/occupancy`. Note the deliberate divergence from the **inpatient** module,
  whose `/beds` occupancy is derived from open bedded admissions instead.
- **State filters are exact strings, capitalisation included.** Lab uses
  `"Open Request"` / `"Awaiting approval"` / `"Rejected"`; imaging uses
  `"Open request"` / `"Awaiting"` (lowercase `r`); prescription is `"Open"` /
  `"Filled"` plus `allergyAlert != null`; procedure is `"Started"`; claim is
  `"Open"` / `"Draft"` and outstanding is `state != "Paid"`; task is `"Due"` /
  `"Overdue"`. Encounter `awaitingCharting` is `state === "Checked in" && !signedOff`.
- **Inbound predicate** is `admittedAt != null && bedId == null` — the exact
  `idx_admissions_inbound` shape.
- **"Today"** is `startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE)` through
  `addDays(…, 1)`, the same boundary `/meta/today` and the appointments list use.
- **Money is summed in minor units.** `unbilledTotal` / `claimsOutstanding` are
  accumulated as `bigint` minor units (`shared/money.ts`) and converted to a JS
  display number once, at the edge; no float error can accumulate.
- **Scalars are `count`, not `findMany().length`.** Every pure KPI (lab, imaging,
  prescriptions, procedures, claims, tasks, inbound) is a `prisma.count`; rows are
  fetched only for the two money sums and the three alert feeds, which need a value
  or a patient name.
- **Alert id divergences.** A rejected-lab alert's `id` is the `labRequestId`
  business id; an overdue-task alert's `id` is the **row UUID** (clinical tasks
  have no business-id column). Titles/details are reproduced verbatim from
  `lib/alerts.ts`.
- **EWS alerts are sorted by EMR id.** The mock relied on a JS object's insertion
  order; the service sorts explicitly so the feed is deterministic, and picks the
  latest non-voided reading per patient via `patientId ASC, recordedAt DESC,
  id DESC` (the first row of each patient wins).
- **`/alerts` uses `dashboard:read`.** There is no `alerts:read` permission in
  `constants.ts`; inventing one would guard nothing, so the feed reuses the read
  permission its own UI already requires.

### Gaps recorded

- **EWS "latest per patient" does not scale.** `findLatestVitals` loads every
  non-voided reading for the facility and picks the first per patient in JS. The
  bounded query is a `DISTINCT ON (patient_id)` / `groupBy` aggregate (a raw query
  or a Prisma-side equivalent); the current shape is correct but O(readings).
- **No `alerts:read` permission exists.** `requirePermission` therefore guards
  `/alerts` with `dashboard:read`. Adding a dedicated permission is a
  vocabulary + seed change, recorded rather than invented here.
- **Dashboard writes are not in scope.** These are aggregated reads; there is no
  write verb in the module.

### Test infrastructure change

Seven `count({ where })` methods were added (additively) to the fake DB's
`admission`, `labRequest`, `imagingRequest`, `prescription`, `procedureRequest`,
`claim` and `clinicalTask` delegates. They reuse the existing `matchesWhere`
matcher, so a `count` and a filtered `findMany` agree — the fake now covers the
query shapes this module actually issues.

## The deployment artifacts

Two 9.x pieces are delivered and need no database to exist.

`ecosystem.config.cjs` (repo root) is the PM2 process definition — ADR-015's
"no containers" release path: `npm run db:deploy` → `npm run build` → `pm2
reload`. `wait_ready: true` pairs with the `process.send?.("ready")` in
`server.ts` so PM2 won't mark the app up before the listener is bound.
`exec_mode: "fork"`, one instance, deliberately: the HTTP rate limiter keeps
its (shared-IP) budget in a per-process memory store, and `pm2 reload` already
gives graceful drain for releases. Secrets are injected through the OS/PM2
environment (dotenv precedence §5.4 — the app's `override: false` means a real
environment variable always wins over `.env`), so no credentials live in the
file. Lint note: make sure Node globals stay wired in `eslint.config.js` for
`**/*.cjs` — the JS block supplies `globals.node`, and a `.cjs`-only block
forces `sourceType: "commonjs"` (flat config otherwise assumes `module`).

`scripts/backup-db.ps1` is the Windows Task Scheduler backup (native
`pg_dump`, ADR-015). It reads `DIRECT_DATABASE_URL`, `DATABASE_SSL`, `PSQL_BIN`,
`BACKUP_DIR` and `BACKUP_RETENTION_DAYS` from `hms-backend/.env` (parameters
override), locates `pg_dump.exe` beside `PSQL_BIN` (else PATH), and dumps a
custom-format (`-Fc -Z6`) file with `--no-owner` against the direct endpoint so
Neon's pooler never terminates the dump's long-lived session. The password is
handed over via `PGPASSWORD`, never argv. `sslmode=require` follows
`DATABASE_SSL=true`. Retention prunes `*.dump` older than
`BACKUP_RETENTION_DAYS`. PowerShell 5.1-compatible (ASCII-only, UTF-8 BOM) so a
stock `powershell.exe` Task Scheduler action runs it; `-DryRun` prints the
plan without touching `pg_dump`.

## Open questions


### Resolved

1. ~~PostgreSQL 16 is not installed.~~ **Resolved by decision:** NeonDB. See
   "Neon instead of a local PostgreSQL 16" above for what changed and why.
2. ~~Migrations need a live database.~~ **Resolved:** `prisma migrate dev` is
   unusable on Neon, but migrations can be *authored* offline via
   `npm run db:generate`, then applied with `npm run db:deploy`. Done: 0001–0004
   applied to Neon, `db:verify` green.
3. ~~`guide.md` is truncated at §5.9.~~ **Resolved.** The guide is complete
   (§1–Appendix A, 2,699 lines) and mirrored byte-for-byte in both repos.
4. ~~No Neon credentials.~~ **Resolved.** `DATABASE_URL` (pooled), `DIRECT_DATABASE_URL`
   (direct) and `SHADOW_DATABASE_URL` (direct) are live in `.env`;
   `TEST_DATABASE_URL` is deliberately a **placeholder** until a scratch branch
   exists (guide §12.2 Q7). `db:deploy` and `db:verify` both green.

### Unresolved — needs a decision or credentials

5. **Audit-log retention has no purge path.** `audit_logs` is append-only, enforced
   by a trigger that rejects `UPDATE` and `DELETE`. That is correct for
   tamper-evidence, but §5.2 exposes no retention window and `JOBS_*` has no
   audit-purge schedule, so the table grows without bound. A purge job needs to
   either rewrite the chain (breaking `verifyChain`'s `previous_hash` links from the
   cut point forward) or be explicitly deferred. **Awaiting a guide decision** (Q1).
6. **Seed passwords still `CHANGE_ME`.** `SEED_ADMIN_PASSWORD` and
   `SEED_DEMO_PASSWORD` block task 9.3 (seed + the dashboard's `dashboardCounts()`
   reproduction); `PGPASSWORD` blocks 9.7's real backup run. Everything else about
   9.x is done. **Waiting on user-supplied values.**
7. **Test-branch placeholder.** `TEST_DATABASE_URL` cannot be a real endpoint until
   someone creates a Neon scratch branch from the console — impossible from inside
   the database. Guide §12.2 Q7; `env.test.ts` stays green-with-guard: it fails if
   the dev URL is ever pasted in by mistake.
