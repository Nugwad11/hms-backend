# Meridian HMS — Backend Build Guide

**Project:** Hospital Management System backend for the *Meridian* dashboard
**Stack:** Node.js 22 · Express 5 · PostgreSQL 16 · Prisma 6 · TypeScript
**Constraints:** No Docker. No containers of any kind. Native Windows + PM2 deployment.
**Audience:** AI coding agents, working task-by-task from §10.

---

## Table of contents

| § | Section |
|---|---|
| 0 | [How to use this guide](#0-how-to-use-this-guide) |
| 1 | [What we studied — the frontend contract](#1-what-we-studied--the-frontend-contract) |
| 2 | [Architecture decisions (ADRs)](#2-architecture-decisions-adrs) |
| 3 | [Technology stack](#3-technology-stack) |
| 4 | [Repository layout](#4-repository-layout) |
| 5 | [Environment configuration — `.env`](#5-environment-configuration--env) |
| 6 | [Database design](#6-database-design) |
| 7 | [Domain logic](#7-domain-logic) |
| 8 | [API contract](#8-api-contract) |
| 9 | [Cross-cutting concerns](#9-cross-cutting-concerns) |
| 10 | [Task breakdown](#10-task-breakdown) |
| 11 | [Definition of Done](#11-definition-of-done) |
| 12 | [Risks & open questions](#12-risks--open-questions) |
| A | [Appendix A — Status vocabulary](#appendix-a--status-vocabulary-reference) |
| B | [Appendix B — Seed data plan](#appendix-b--seed-data-plan) |
| C | [Appendix C — Frontend migration](#appendix-c--frontend-migration-plan) |

---

## 0. How to use this guide

### 0.1 Read this first

This document is the **single source of truth** for the backend. Before writing any code,
an agent must read:

1. This guide end to end (it is long; skim §2, §6, §8 first if time is short).
2. The frontend domain model: `hms-frontend/lib/types.ts`
3. The frontend query contract: `hms-frontend/lib/mock-data.ts`
4. The status vocabulary: `hms-frontend/components/ui/badge.tsx`
5. The EWS implementation to port: `hms-frontend/lib/ews.ts`
6. The source module manuals: `hms-frontend/docs/*.pdf` (17 PDFs — the authoritative
   business specification. `lib/types.ts` is derived from them and cites page numbers.)

### 0.2 Rules of engagement

- **Do not invent business vocabulary.** If a field is not in the manuals, not in
  `lib/types.ts`, and not in this guide, flag it as an open question (§12) and pick a
  neutral name. Never invent new status values.
- **Status strings are wire-format.** They are displayed verbatim by the frontend.
  `"Open Request"` and `"Open request"` are **different values**. Preserve exact casing.
- **Never mutate clinical history.** Clinical records are corrected by amendment or
  voiding, never by destructive update or delete.
- **Money is `Decimal`, never float.** Timezone-aware `timestamptz`, always UTC on the wire.
- **No Docker.** Everything runs natively: local Postgres service, `npm` scripts, PM2.
- **One module at a time.** Each task in §10 is scoped to produce a compiling, tested,
  reviewable increment. Do not start Task 5.4 before 5.3 passes.

### 0.3 Task status tracking

Agents must append to `hms-backend/BUILD_STATUS.md` after completing each task:

```md
| Task | Title                        | Status      | Commit    | Notes                    |
|------|------------------------------|-------------|-----------|--------------------------|
| 1.1  | Scaffold project             | ✅ done     | a1b2c3d   |                          |
| 1.2  | Config + env validation      | ✅ done     | e4f5g6h   |                          |
| 2.1  | Prisma client + tenant ctx   | 🔄 in prog | —         | tenant RLS migration open|
| 2.2  | Error envelope               | ⬜ blocked  | —         | waiting on 2.1           |
```

### 0.4 Where the files go

```
...\HOSPITAL MGT SYSTEM\
├── hms-frontend\      ← existing dashboard (this guide's sibling; unchanged)
├── hms-backend\       ← NEW service created by Task 1.1
└── guide.md           ← this file
```

> **Why the backend is a sibling folder and not a subfolder of `hms-frontend`:**
> `hms-frontend/tsconfig.json` has `"include": ["**/*.ts", ...]`. Dropping a Node
> project inside would make `next build` typecheck the server sources against
> Next's DOM lib and break the frontend build. Keep them separate.

---

## 1. What we studied — the frontend contract

### 1.1 Critical finding

**The frontend has no network layer at all.** No `fetch`, no `route.ts`, no Server
Actions, no API client, no ORM, no auth middleware. All 2,293 lines of
`lib/mock-data.ts` are hardcoded arrays. `/dashboard/*` is fully public.

This means: **the backend is built from scratch, and `lib/mock-data.ts` is the
de-facto API specification.** Its module header says so explicitly:

> *"Swap this module for API calls — nothing in the UI imports these arrays directly,
> only the named exports below."*

### 1.2 The contract surface

The 58 named exports of `lib/mock-data.ts` map to API endpoints as follows:

| Frontend export | Backend endpoint |
|---|---|
| `patients`, `getPatient()` | `GET /api/v1/patients`, `GET /api/v1/patients/:emrId` |
| `patientName()` | Embedded as `patientName` on every clinical list response |
| `clinics` | `GET /api/v1/clinics` |
| `appointments`, `appointmentsFor()` | `GET /api/v1/appointments`, `?patient=` filter |
| `lossFollowUps` | `GET /api/v1/appointments/loss-follow-ups` |
| `resources` | `GET /api/v1/resources` |
| `encounters`, `encountersFor()` | `GET /api/v1/encounters`, `?patient=` |
| `wards`, `allBeds()`, `bedOccupancy()` | `GET /api/v1/wards`, `GET /api/v1/beds`, `GET /api/v1/beds/occupancy` |
| `admissions`, `inboundPatients`, `admissionsFor()` | `GET /api/v1/admissions?inbound=true` |
| `labRequests`, `labsFor()` | `GET /api/v1/lab-requests`, `?patient=` |
| `imagingRequests`, `imagingFor()` | `GET /api/v1/imaging-requests`, `?patient=` |
| `prescriptions`, `prescriptionsFor()` | `GET /api/v1/prescriptions`, `?patient=` |
| `drugBatches` | `GET /api/v1/drugs/batches` |
| `procedures`, `proceduresFor()` | `GET /api/v1/procedures`, `?patient=` |
| `claims`, `claimsFor()` | `GET /api/v1/claims`, `?patient=` |
| `unbilledLines`, `unbilledFor()` | `GET /api/v1/billing/unbilled?tab=…` |
| `vitalReadings`, `vitalsFor()` | `GET /api/v1/vital-readings?patient=` |
| `clinicalTasks`, `tasksFor()` | `GET /api/v1/clinical-tasks`, `?patient=` |
| `marEntries`, `marFor()` | `GET /api/v1/mar?patient=` |
| `fluidEntries`, `fluidsFor()` | `GET /api/v1/fluid-balance?patient=` |
| `medicalHistory`, `historyFor()` | `GET /api/v1/medical-history?patient=` |
| `patientDocuments`, `documentsFor()` | `GET /api/v1/patients/:emrId/documents` |
| `specialEvents`, `specialEventsFor()` | `GET /api/v1/special-events?patient=` |
| `physiotherapySessions`, `physioFor()` | `GET /api/v1/physiotherapy/sessions` |
| `antenatalEnrollments`, `antenatalFor()` | `GET /api/v1/antenatal/enrollments?patient=` |
| `medicalReports` | `GET /api/v1/medical-reports` |
| `consumableRequests`, `consumablesFor()` | `GET /api/v1/consumable-requests` |
| `referralCompanies`, `referrals` | `GET /api/v1/referral-companies`, `GET /api/v1/referrals` |
| **`dashboardCounts()`** | **`GET /api/v1/dashboard/summary`** (single round-trip, 22 KPIs) |
| **`getNavCounts()`** (`lib/counts.ts`) | **`GET /api/v1/dashboard/nav-counts`** |
| **`getAlerts()`** (`lib/alerts.ts`) | **`GET /api/v1/alerts`** |
| `TODAY`, `NOW` | `GET /api/v1/meta/today` → `{ today, now }` (kills 6 hardcoded `"2016-05-04"` literals) |

### 1.3 The 15 modules

Sidebar groups from `lib/nav.ts`, mirroring the 17 PDF manuals 1:1:

| Group | Module | Manual |
|---|---|---|
| Overview | Dashboard | — (aggregation) |
| Patients | Find & Create | FInd And Create Module.pdf |
| Patients | Appointments | Appointment Scheduling.pdf |
| Patients | Encounters | Medical Encounter.pdf |
| Inpatient | Inpatient Care | Inpatient Care.pdf |
| Inpatient | Clinical Tasks | Nursing Services And Clinical Task.pdf |
| Inpatient | Antenatal | Antenatal Module.pdf |
| Inpatient | Physiotherapy | Physiotherapy.pdf |
| Diagnostics | Laboratory | Lab Module.pdf, Lab tests.pdf |
| Diagnostics | Imaging | Imaging.pdf |
| Therapy & Orders | Pharmacy | Pharmacy Module.pdf |
| Therapy & Orders | Procedures | Procedure.pdf |
| Therapy & Orders | Non-Drug Consumables | Non Drug Consumable Module.pdf |
| Records | Medical Reports | Medical Report Module.pdf |
| Records | Referrals | Referral Module.pdf |
| Financial | Billing | Patients' Billing(1).pdf |
| — | *(platform)* | Updating Patient's Medical Reocrds.pdf |

Plus **Chart/SOAP** (the 11-step clerking process) which is an Encounter sub-flow, and
**Administration** (auth, staff, RBAC) which has no frontend screen yet.

### 1.4 The 14 patient-profile tabs

`app/(app)/dashboard/patients/[emrId]/profile.tsx` dispatches on `?tab=`:

`overview` (default) · `encounters` · `vitals` · `clinical-tasks` · `mar` · `lab` ·
`imaging` · `regimen` · `billing` · `history` · `allergens` · `antenatal` ·
`physiotherapy` · `documents`

**Recommendation:** one `GET /api/v1/patients/:emrId/summary` endpoint returning a
composed payload keyed by these tab names, plus per-tab endpoints for large collections.
The frontend layout already loads data server-side, so a composed summary is one round-trip.

### 1.5 Known gaps the backend must close

These are unfinished in the frontend. Treat each as an explicit backend deliverable.

| # | Gap | Required backend work |
|---|---|---|
| 1 | `BillLine` defined but unused; seed uses narrower `UnbilledLine` with only 3 of 7 categories | Full 7-category line model: `Lab, Procedure, Radiology, Drug, Consumable, Nursing, Misc` |
| 2 | `ChecklistItem` defined but unused (Procedure p8 pre-op checklist) | `ProcedureChecklistItem` + `PUT /procedures/:id/checklist` |
| 3 | `FluidEntry` / `fluidsFor()` exist, no UI surface | `FluidEntry` model + `/fluid-balance` endpoints (built, UI comes later) |
| 4 | `SpecialEvent` / `specialEventsFor()` same | `SpecialEvent` model + `/special-events` endpoints |
| 5 | `Bed.ewsScore` is both stored *and* recomputed in `bed-board.tsx` — two sources of truth | **Derive on read.** Do not persist EWS. See §7.2 |
| 6 | Lab uses `"Open Request"`, imaging uses `"Open request"` | Preserve both exactly. Documented in Appendix A |
| 7 | EWS computed in `lib/ews.ts` only | Server-side EWS is authoritative; client caches response |
| 8 | `Encounter.currentStep` is a 1-indexed int into `CLERKING_STEPS`, but **no per-step data is stored anywhere** | Build the Chart/SOAP persistence model — `EncounterStep` with JSONB content. Largest single piece of missing domain |
| 9 | No auth, no session, no RBAC, no route protection | Full identity + RBAC (§9.1) |
| 10 | **Zero writes exist.** Every `actionLabel` button is inert `type="button"` | Full CRUD + state transitions for all 70 entities |
| 11 | `prescriptions.origin: "External"` implies inbound external records; no ingestion path | `ExternalReferralImport` job + `POST /referrals/import` |
| 12 | `zod` present in `node_modules` but not in `package.json` | Add explicitly to backend `package.json` |
| 13 | `next.config.ts` empty — no API base URL | Add `NEXT_PUBLIC_API_URL` (frontend task, Appendix C) |
| 14 | LOS / bed-charge rules are display strings only | Real daily bed-charge accrual (§7.6) |
| 15 | No pagination/filter protocol anywhere | Cursor pagination + filter contract (§8.2) |
| 16 | Attachments are `string[]` filenames only | Real storage + `Attachment` model (§9.6) |

### 1.6 Identifier formats to reproduce

These appear in the seed data and are cited from the manuals. The backend must generate
them exactly.

| Entity | Format | Example |
|---|---|---|
| Patient (EMR) | `EMR/YY/MM/NNNN` | `EMR/16/05/0001` |
| Appointment | `APT/YY/MM/NNNN` | `APT/16/05/0101` |
| Encounter | `ENC/YY/MM/NNNN` | `ENC/16/05/0041` |
| Admission | `ADM/YY/MM/NNNN` | `ADM/16/05/0201` |
| Lab request | `LAB/YY/MM/NNNN` | `LAB/16/05/0301` |
| Imaging request | `SCYY/MM/DD/NNNN` | `SC16/05/04/0003` |
| Prescription | `RX/YY/MM/NNNN` | `RX/16/05/0401` |
| Procedure | `RQYY/MM/NNNN` *(no slash after RQ)* | `RQ16/05/0112` |
| Claim | `CLM/YY/MM/NNNN` | `CLM/16/05/0501` |
| Physiotherapy | `PT/YY/MM/NNNN` | `PT/16/05/0001` |
| Medical report | `MR/YY/MM/NNNN` | `MR/16/05/0601` |
| Consumable | `NDC/YY/MM/NNNN` | `NDC/16/05/0701` |
| Pre-authorisation | `PA/<insurerCode>/NNNNNN` | `PA/ZH/884102` |
| Bed label | ward prefix + 2 digits | `MW-01`, `SW-01`, `MWT-01`, `HDU-01` |

> ⚠️ Imaging and Procedure both embed **day** or drop the leading slash. The series
> registry (§7.1) stores a `pattern` per series so these all work through one mechanism.

---

## 2. Architecture decisions (ADRs)

### ADR-001 — Modular monolith, not microservices ✅ Accepted

**Context.** 15 clinical modules with hard transactional coupling. Ordering a lab test
from a SOAP chart step must, in one logical operation, write an encounter step, create a
lab request, raise a bill line, and reserve stock. Insurance billing must see committed
but unbilled charges across six modules.

**Decision.** One deployable Node service, internally partitioned into vertical domain
modules. Single Postgres database. Module-to-module communication via in-process service
interfaces, **never** by reaching into another module's repository.

**Consequences.**
- ✅ ACID across clinical + financial transactions. This is non-negotiable in a hospital.
- ✅ One migration, one transaction boundary, one place to enforce referential integrity.
- ✅ Deploys as a single PM2 process cluster. No distributed tracing between services.
- ✅ Team of any size can work in parallel — modules are code boundaries, not deploy boundaries.
- ✅ Horizontal scale via PM2 cluster mode + Postgres read replicas, not service splitting.
- ⚠️ Shared database means a badly-written module can affect others → mitigated by the
  repository rule (§4.4) and Postgres row-level security (§6.2).
- **Documented extraction seams** (do not extract yet, just keep these interfaces clean):
  `Billing`, `Pharmacy/Inventory`, `Laboratory`, `Imaging`, `Notifications`, `Reporting`.

**Rejected:** microservices (transactional integrity risk), and serverless functions
(long-running transactions, cold starts on clinical latency paths, awkward local Postgres).

---

### ADR-002 — Multi-tenancy by shared schema + row-level security ✅ Accepted

**Context.** The signup form has a `facility` field and the topbar has a "Switch facility"
menu item. This is a multi-tenant SaaS from day one. A data leak between hospitals is the
worst possible failure in this product.

**Decision.** Single database, single schema. Every tenant-scoped table carries
`facilityId UUID NOT NULL`. Three layers of enforcement:

1. **Application layer** — Prisma Client Extension injects `facilityId` into every query
   from an `AsyncLocalStorage` request context. Impossible to forget.
2. **Validation + role layer** — repository helpers refuse queries without an active
   tenant context, and every tenant transaction additionally runs
   `SET LOCAL ROLE hms_app` (`0004`), so the policy layer evaluates as a role that
   actually obeys it.
3. **Database layer** — Postgres RLS policies as a hard backstop, so even a raw
   `psql` session cannot read another facility's data.

**Consequences.**
- ✅ Zero cross-tenant leakage risk from a forgotten `where`.
- ✅ Cheap to add tenants; no per-tenant database to provision.
- ⚠️ Connection pooling must use `SET LOCAL app.current_facility` per transaction.
  Task 2.3 handles this — do not skip it.
- ⚠️ Every table needs `facilityId` in its indexes, leading. Not optional — it is the
  index prefix for every query.
- ⚠️ `FORCE ROW LEVEL SECURITY` is necessary but **not sufficient** on Neon: the
  connecting role carries `BYPASSRLS`, which outranks `FORCE`, so policies exist and
  protect nothing. `0004_app_role` creates `hms_app` (NOBYPASSRLS) and the transaction
  drops to it. See the §6.2 appendix — this was found by verification as a live defect.

---

### ADR-003 — `String` + CHECK constraint for domain statuses, not Prisma enums ✅ Accepted

**Context.** Prisma enum *values* must match `[A-Za-z][A-Za-z0-9_]*` — **no spaces**.
The frontend contract requires exact multi-word values: `"Open Request"`, `"In progress"`,
`"Awaiting approval"`, `"Abnormal High"`, `"Not administered"`, `"Bill Later"`.

**Decision.** Domain status columns are `varchar` with **PostgreSQL CHECK constraints**.
Prisma `enum` is permitted only for value sets that are single identifier tokens
(`Sex`, `UserStatus`, `Priority`, …).

A single **status registry** in TypeScript is the source of truth; a build script
generates the CHECK-constraint migration, the Zod validators, and the OpenAPI enums from it.
Validation, database, and documentation can therefore never drift.

**Consequences.**
- ✅ Wire values identical to the frontend, byte for byte.
- ✅ Changing a status is a data migration, visible in review, not a schema-generation accident.
- ⚠️ Slightly more code than Prisma enums — paid for by zero drift.

---

### ADR-004 — UUIDv7 internal keys + separate human-readable business IDs ✅ Accepted

**Context.** EMR IDs look like `EMR/16/05/0001` and contain slashes, so they cannot be
URL-safe path segments without `encodeURIComponent` (which the frontend already does).
They also leak volume information. Separately, Postgres has no native UUIDv7 until PG 18.

**Decision.**
- Primary keys are **UUIDv7**, generated in the application (`uuid` package `v7()`).
  Time-ordered → B-tree insert locality, no index bloat. Generated app-side so they are
  available before the insert and in log lines.
- Business-facing identifiers are a **separate column**, human-readable, uniquely
  constrained *per facility*, allocated by an atomic counter (§7.1).

**Consequences.**
- ✅ Stable URLs, safe slugs, no enumeration of other tenants' volumes.
- ✅ IDs sortable by creation time.
- ⚠️ Two identifiers per entity. Rules: use UUIDv7 internally, business ID in all
  API responses as `emrId` / `appointmentId` / etc., accept either on input.

---

### ADR-005 — App-layer authorization (RBAC) + Postgres RLS for tenancy ✅ Accepted

**Decision.** Two distinct layers, not conflated:

| Layer | Question | Mechanism |
|---|---|---|
| **RBAC** | *May this user perform this action?* | Permission strings checked by Express middleware + service-layer guards |
| **RLS** | *Whose data is this?* | Postgres policies keyed on `app.current_facility` |

Permission format: `<module>:<action>`, e.g. `lab:approve`, `billing:write_off`,
`patients:read_phi`, `admin:manage_users`. Roles are named bundles. Role definitions are
data, not code, so a hospital can be granted custom roles.

**Escalation rule:** break-glass access (`emergency_override`) requires a reason, is
recorded in the audit log, and pages the compliance officer.

---

### ADR-006 — Cursor pagination everywhere ✅ Accepted

**Decision.** Opaque cursor pagination on all list endpoints. No offset pagination
anywhere — offset breaks under concurrent writes and cannot deep-page.

```
GET /api/v1/lab-requests?limit=50&cursor=eyJpZCI6Ii4uLiJ9
→ { "data": [...], "meta": { "nextCursor": "...", "hasMore": true, "total": 3812 } }
```

`total` is optional per-endpoint (a second count query is expensive on large tables);
when omitted the UI uses infinite scroll instead of numbered pages.

---

### ADR-007 — Append-only audit log with hash chain ✅ Accepted

**Decision.** Every state-changing request writes an `AuditLog` row inside the same
transaction as the change. Rows contain `before`, `after`, a computed `diff`, actor,
request ID, IP, user agent, and a SHA-256 `hash` chained to the previous row's hash
(`prevHash`) per facility. Updates and deletes on the table are denied by a Postgres
trigger.

**Consequences.** Tamper-evident. Replay possible. Chain verification job runs nightly
and alerts on break. This is what makes the product defensible in a regulator audit.

---

### ADR-008 — Graphile Worker for background jobs, not BullMQ ✅ Accepted

**Context.** BullMQ requires Redis. The constraint is *no Docker*, which means no Redis
container, and adding a native Redis install just for job queues is unjustified here.

**Decision.** **graphile-worker** — Postgres-native job queue. Uses `LISTEN/NOTIFY` plus
a fallback polling loop. No extra infrastructure, transactional enqueue via `job_insert`
inside the same transaction as the business write, exactly-once semantics via job keys.

**Consequences.**
- ✅ `await db.jobInsert(...)` commits atomically with the business change. No lost jobs.
- ✅ Native retries, priority queues, cron schedules, serial queues per patient.
- ✅ No new infrastructure to operate. Fits the no-Docker constraint perfectly.
- ⚠️ High-frequency jobs would eventually favour Redis. Not our profile: our volume is
  low (notifications, nightlies, TAT sweeps).

---

### ADR-009 — Pluggable storage driver for files ✅ Accepted

**Context.** Attachments are currently `string[]` of filenames. Real deployments need
S3. But no Docker means no MinIO container for local development.

**Decision.** A `StorageDriver` interface with two implementations:
- `local` — filesystem under `LOCAL_STORAGE_PATH`. Default for development.
- `s3` — `@aws-sdk/client-s3`, works against AWS S3, Cloudflare R2, Backblaze B2, or a
  native Windows MinIO install.

Driver selected by `STORAGE_DRIVER`. `Attachment` rows are identical either way and store
`driver`, `bucket`, `key`, `checksum`, `sizeBytes`, `mimeType`.

---

### ADR-010 — Contract-first: OpenAPI generated from Zod ✅ Accepted

**Decision.** Every request body, query param, and response is defined once as a Zod
schema in `src/modules/<module>/schemas.ts`. A generator emits **OpenAPI 3.1** served at
`/api/docs`, plus a Scalar reference UI. TypeScript types are inferred from the Zod
schemas — there is no separate hand-written DTO layer to drift.

Validation is `ZodError → 422` with a field-keyed error map the frontend can bind
directly to form inputs.

---

### ADR-011 — Domain layer has zero framework dependencies ✅ Accepted

**Decision.** `src/modules/<module>/domain/` imports **nothing** from Express, Prisma, or
any npm package. Pure functions: state-transition tables, EWS scoring, price computation,
duplicate-detection scoring, LOS calculation.

These are the parts of a hospital system that are legally consequential and hardest to
test. They get 100% branch coverage with no mocks.

Express and Prisma appear only in `http/` and `infrastructure/`.

---

### ADR-012 — Outbox pattern for cross-module side effects ✅ Accepted

**Context.** Approving a lab result should notify the ordering clinician, and if a
critical value is flagged, page someone. Writing the notification inside the same
transaction couples modules; writing it outside risks losing it.

**Decision.** A transactional **outbox**. Module A writes an `OutboxEvent` row in its
transaction. A worker claims and processes events, invoking Module B's public interface.
Idempotent handlers keyed on `eventId`.

**Consequences.** No lost notifications, no distributed transaction, modules stay
decoupled, full audit trail of what was emitted.

---

### ADR-013 — Server owns EWS; client displays it ✅ Accepted

**Context.** `lib/ews.ts` computes the score in the browser from the latest vitals.
`Bed.ewsScore` is *also* hand-set in seed data while `bed-board.tsx` recomputes it —
two sources of truth that already disagree.

**Decision.** EWS is computed **server-side on read** from the latest vitals set. Never
persisted. The client receives `ews: { score, level, label }` and renders it. Port
`lib/ews.ts` verbatim into `src/modules/nursing/domain/ews.ts` with a test that
reproduces the TypeScript implementation's outputs for a fixture table of readings.

A materialised view or cached column can be added later if read volume justifies it —
but only derived from the vitals, never independently editable.

---

### ADR-014 — Effective-dated clinical records ✅ Accepted

**Context.** Allergies, diagnoses, medications, and insurance policies change. History
is clinically and legally meaningful.

**Decision.** Clinical reference data (allergy, medical history, MAR drug, insurance
policy) uses effective dating:
`effectiveFrom`, `effectiveTo` (nullable = current), `enteredAt`, `enteredBy`,
`retiredAt`, `retiredBy`, `retireReason`.

A "current" query is `effectiveFrom <= now AND (effectiveTo IS NULL OR effectiveTo > now)
AND retiredAt IS NULL`. History views walk the full timeline. Nothing is overwritten.

---

### ADR-015 — Deployment without containers ✅ Accepted

**Decision.** PM2 process cluster on the target host, or a Windows Service via
`node-windows`. Release = `prisma migrate deploy` + `prisma generate` + build + PM2
reload with graceful drain. Native `pg_dump` backups on a Windows Task Scheduler job.

No Dockerfile, no `docker-compose.yml`, no Kubernetes. `.dockerignore` deliberately absent.

---

## 3. Technology stack

### 3.1 Runtime & core

| Concern | Choice | Version | Why |
|---|---|---|---|
| Runtime | Node.js | 22 LTS (22.x) | Long-term support, native `fetch`, stable `node:test`/`--watch`, `structuredClone` |
| Language | TypeScript | 5.7+ | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` |
| Module system | ESM | — | `"type": "module"`. Modern, no `require` interop pain with graphile-worker & Sentry |
| HTTP framework | **Express 5** | 5.x | User-specified. v5: promise rejection auto-forwarding, `path-to-regexp` v6 (no `*` wildcards — must use `/*splat`), native async error handling |
| Database | **PostgreSQL** | 16 | User-specified. RLS, CHECK constraints, `jsonb`, `pg_trgm`, CTEs, partitioning, 5-year support window |
| ORM | **Prisma** | 6.x | User-specified. Type-safe client, migrations, great DX |
| Migrations | Prisma Migrate + raw SQL | — | CHECK constraints, RLS, triggers, extensions need hand-written SQL |

### 3.2 Express 5 migration notes ⚠️

Do not write Express 4 code. In Express 5:

```ts
// ✅ Async handlers auto-forward rejections — no asyncHandler wrapper needed
router.get("/lab-requests", requirePermission("lab:read"), async (req, res) => {
  const result = await service.list(req.query);
  res.json(result);
});

// ✅ Rejected promises reach the error middleware automatically

// ❌ Express 4 wildcard — BREAKS in v5
router.get("*", handler)          // throws: missing parameter name
router.get("/*", handler)         // throws
// ✅ v5 named wildcard
router.get("/*splat", handler)
```

Our app has exactly one wildcard need (`/api/docs/{*splat}`), so this is contained.

### 3.3 Validation & types

| Package | Version | Purpose |
|---|---|---|
| `zod` | ^4 | All validation. Single source of truth for request + response |
| `@asteasolutions/zod-to-openapi` | ^8 | Zod 4 → OpenAPI 3.1 generation |
| `@scalar/express-api-reference` | ^1 | Interactive API docs UI (no Swagger UI bloat) |

> `zod@4` is already in the frontend's `node_modules` transitively but is **not** in its
> `package.json`. The backend declares it explicitly.

### 3.4 Auth & security

| Package | Version | Purpose |
|---|---|---|
| `jose` | ^6 | JWT sign/verify (native WebCrypto, ESM-first, no `jsonwebtoken` CVEs) |
| `argon2` | ^0.41 | Argon2id password hashing. `argon2` package needs native build — see §5.9 |
| `otpauth` | ^9 | TOTP for MFA |
| `helmet` | ^8 | Security headers + CSP |
| `cors` | ^2.8 | Strict allowlist from `CORS_ORIGINS` |
| `express-rate-limit` | ^7 | Rate limiting, Postgres store |
| `cookie-parser` | ^1.4 | Refresh token cookie |
| `zod` `.refine` chains | — | Request-signature verification for webhooks (HMAC) |
| `pino` | ^9 | Structured JSON logging (5x faster than winston, native transports) |
| `pino-http` | ^10 | Request-scoped logging, request IDs |
| `pino-pretty` | ^13 | Dev-only pretty transport |

### 3.5 Data access & background work

| Package | Version | Purpose |
|---|---|---|
| `@prisma/client` + `prisma` | ^6 | ORM + CLI |
| `graphile-worker` | ^0.28 | Postgres-native job queue (ADR-008) |
| `pg` | ^8 | Used directly by graphile-worker and for reporting queries |
| `@aws-sdk/client-s3` | ^3.700 | S3 storage driver (optional, loaded conditionally) |
| `@aws-sdk/s3-request-presigner` | ^3.700 | Signed upload/download URLs |

### 3.6 Validation, observability & testing

| Package | Version | Purpose |
|---|---|---|
| `@opentelemetry/api` + `sdk-node` + `auto-instrumentations-node` | ^0.5x / ^0.5x | Distributed tracing |
| `prom-client` | ^15 | Prometheus metrics at `/metrics` |
| `@sentry/node` | ^8 | Error + tracing (optional, disabled without `SENTRY_DSN`) |
| `vitest` | ^2 | Test runner. Fast, native ESM/TS, first-class mocking |
| `supertest` | ^7 | HTTP integration tests |
| `@vitest/coverage-v8` | ^2 | Coverage via V8 (native, no Babel) |
| `eslint` + `typescript-eslint` | ^9 | Linting, flat config |
| `prettier` | ^3 | Formatting |
| `tsx` | ^4 | Dev runner with watch + hot reload, no build step |
| `tsup` | ^8 | Production bundling |
| `pm2` | ^6 | Process cluster manager (no Docker) |

### 3.7 Explicitly rejected

| Rejected | Why |
|---|---|
| Docker / docker-compose | Hard constraint |
| MongoDB | Relational data with heavy joins + ACID across modules; Postgres is correct |
| BullMQ | Requires Redis; ADR-008 |
| Redis (any use) | Not needed at this scale; add when session volume or sub-50ms cache needs demand it |
| `jsonwebtoken` | `jose` is maintained, ESM-native, WebCrypto-backed |
| NestJS | Decorator + DI overhead; user specified Express. Our modular layout achieves the same separation |
| Drizzle ORM | User specified Prisma |
| Passport.js | We need a small, auditable token flow, not a framework |
| GraphQL | REST matches the frontend's simple, filterable list pages. Add a read-only GraphQL gateway later if needed |
| Swagger UI | `@scalar/express-api-reference` is lighter and more modern |

### 3.8 npm dependencies (complete)

```jsonc
{
  "name": "meridian-hms-backend",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.0.0 <23" },

  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsc -p tsconfig.build.json && tsup",
    "start": "node dist/server.js",
    "prestart": "prisma generate",
    "prisma:generate": "prisma generate",
    "prisma:migrate": "prisma migrate dev",
    "prisma:deploy": "prisma migrate deploy",
    "prisma:seed": "tsx prisma/seed.ts",
    "db:setup": "prisma migrate deploy && npm run db:seed",
    "typecheck": "tsc --noEmit",
    "lint": "eslint . --max-warnings 0",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write \"src/**/*.ts\"",
    "format:check": "prettier --check \"src/**/*.ts\"",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "test:integration": "vitest run --config vitest.integration.config.ts",
    "verify": "npm run lint && npm run typecheck && npm run test && npm run build"
  },

  "dependencies": {
    "@aws-sdk/client-s3": "^3.700.0",
    "@aws-sdk/s3-request-presigner": "^3.700.0",
    "@opentelemetry/api": "^1.9.0",
    "@opentelemetry/auto-instrumentations-node": "^0.54.0",
    "@opentelemetry/exporter-metrics-prometheus": "^0.56.0",
    "@opentelemetry/exporter-trace-otlp-http": "^0.56.0",
    "@opentelemetry/sdk-metrics": "^1.28.0",
    "@opentelemetry/sdk-node": "^0.56.0",
    "@prisma/client": "^6.1.0",
    "@scalar/express-api-reference": "^1.25.0",
    "argon2": "^0.41.1",
    "cookie-parser": "^1.4.7",
    "cors": "^2.8.5",
    "dotenv": "^16.4.7",
    "express": "^5.0.1",
    "express-rate-limit": "^7.4.1",
    "graphile-worker": "^0.28.0",
    "helmet": "^8.0.0",
    "jose": "^6.0.0",
    "otpauth": "^9.3.6",
    "pg": "^8.13.1",
    "pino": "^9.5.0",
    "pino-http": "^10.3.0",
    "prom-client": "^15.1.3",
    "zod": "^4.0.0"
  },

  "devDependencies": {
    "@scalar/express-api-reference": "^1.25.0",
    "@types/cookie-parser": "^1.4.8",
    "@types/cors": "^2.8.17",
    "@types/express": "^5.0.0",
    "@types/node": "^22.10.0",
    "@types/pg": "^8.11.10",
    "@types/supertest": "^6.0.2",
    "@vitest/coverage-v8": "^2.1.8",
    "eslint": "^9.17.0",
    "pino-pretty": "^13.0.0",
    "prettier": "^3.4.2",
    "prisma": "^6.1.0",
    "supertest": "^7.0.0",
    "tsup": "^8.3.5",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2",
    "typescript-eslint": "^8.18.0",
    "vitest": "^2.1.8"
  }
}
```

---

## 4. Repository layout

### 4.1 Top level

```
hms-backend/
├── prisma/
│   ├── schema.prisma              # Prisma schema (generated models)
│   ├── migrations/
│   │   ├── 20260101000000_init/
│   │   ├── 20260101000100_extensions/
│   │   ├── 20260101000200_check_constraints/   # generated from status registry
│   │   ├── 20260101000300_row_level_security/
│   │   └── 20260101000400_indexes/
│   └── seed.ts                    # deterministic demo seed
├── src/
│   ├── server.ts                  # process entry: telemetry → app → listen → graceful
│   ├── app.ts                     # express app assembly (testable, no listen)
│   ├── config/
│   │   ├── env.ts                 # Zod-validated env. Imported FIRST, everywhere.
│   │   ├── env.test.ts            # 22 tests: required, formats, prod guards
│   │   ├── logger.ts
│   │   ├── openapi.ts             # OpenAPI document assembly
│   │   └── constants.ts           # pagination limits, billing categories
│   ├── http/
│   │   ├── middleware/
│   │   │   ├── request-context.ts # requestId, AsyncLocalStorage ALS-tenant store
│   │   │   ├── authenticate.ts    # verify JWT → attach actor
│   │   │   ├── require-permission.ts
│   │   │   ├── tenant.ts          # resolve facility, set ALS, assert membership
│   │   │   ├── validate.ts        # Zod body/query/params → typed req
│   │   │   ├── rate-limit.ts
│   │   │   ├── idempotency.ts
│   │   │   ├── error-handler.ts   # RFC 9457 problem+json
│   │   │   ├── not-found.ts
│   │   │   └── audit.ts           # audit context
│   │   ├── response.ts            # ok(), created(), paginated()
│   │   └── router.ts              # root router, mounts modules
│   ├── platform/
│   │   ├── db/
│   │   │   ├── prisma.ts          # singleton + tenant extension
│   │   │   ├── transaction.ts     # withTenantTransaction()
│   │   │   └── outbox.ts
│   │   ├── auth/                  # tokens, password, mfa, sessions, rbac
│   │   ├── audit/                 # hasher, writer, chain verifier
│   │   ├── storage/               # driver interface, local, s3
│   │   ├── jobs/                  # graphile-worker setup + job registry
│   │   ├── notifications/         # in-app, email
│   │   ├── observability/         # metrics registry, otel bootstrap
│   │   └── errors/                # AppError hierarchy
│   ├── modules/
│   │   ├── admin/                 # facilities, users, roles, permissions
│   │   ├── patients/
│   │   ├── scheduling/            # appointments, clinics, resources, bookings
│   │   ├── encounters/            # encounters + SOAP chart
│   │   ├── inpatient/             # wards, beds, admissions, discharge
│   │   ├── nursing/               # vitals, EWS, tasks, MAR, fluids, events
│   │   ├── laboratory/
│   │   ├── imaging/
│   │   ├── pharmacy/
│   │   ├── procedures/
│   │   ├── billing/
│   │   ├── consumables/
│   │   ├── physiotherapy/
│   │   ├── antenatal/
│   │   ├── medical-reports/
│   │   ├── referrals/
│   │   └── dashboard/             # aggregation read models
│   └── shared/                    # generated from status registry
│       ├── status-registry.ts     # ★ single source of truth
│       ├── ids.ts                 # UUIDv7 + business ID formats
│       ├── pagination.ts
│       ├── money.ts
│       └── datetime.ts
├── tests/
│   ├── setup.ts
│   ├── unit/                      # pure domain, no DB
│   ├── integration/               # real test DB, Supertest
│   └── contract/                  # OpenAPI conformance
├── scripts/
│   ├── generate-check-constraints.ts
│   ├── generate-openapi.ts
│   ├── verify-audit-chain.ts
│   └── backup-db.ps1
├── ecosystem.config.cjs           # PM2
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.js
├── .env                          # ← credentials (gitignored)
├── .env.example                  # ← committed template
└── BUILD_STATUS.md
```

### 4.2 Anatomy of a module

Every one of the 16 domain modules has this exact shape. Consistency here is what makes
the codebase navigable at 100k+ lines.

```
src/modules/laboratory/
├── laboratory.module.ts           # registers routes + jobs, exports public interface
├── domain/                        # ZERO imports from express/prisma (ADR-011)
│   ├── lab-state.machine.ts       # allowed transitions, guards
│   ├── lab-state.machine.test.ts
│   ├── result-flags.ts            # reference-range comparison → Abnormal High/Low/Normal
│   └── result-flags.test.ts
├── schemas.ts                     # Zod request/response + OpenAPI metadata
├── repository.ts                  # Prisma queries ONLY
├── service.ts                     # use-cases + transaction boundary
├── service.test.ts
├── http/
│   ├── lab-requests.router.ts
│   └── lab-catalog.router.ts
├── events.ts                      # domain events emitted (LabResultApproved…)
└── jobs/
    └── tat-breach.job.ts
```

### 4.3 The public interface rule

A module exposes **only** what `laboratory.module.ts` exports. Other modules import that
surface, never `laboratory/service.ts` internals or its repository.

```ts
// laboratory.module.ts — the only public surface
export { labRequestService as service } from "./service.js";
export type { LabRequestPublic } from "./schemas.js";
export { LAB_STATES } from "../../shared/status-registry.js";
```

Enforced by an ESLint `no-restricted-imports` rule (Task 1.5).

### 4.4 Naming conventions

| Thing | Convention | Example |
|---|---|---|
| Files | kebab-case | `lab-state.machine.ts` |
| Folders | kebab-case | `medical-reports/` |
| Types/classes | PascalCase | `LabRequestService`, `AppError` |
| Functions/vars | camelCase | `listLabRequests`, `computeEws` |
| DB tables | snake_case plural via `@@map` | `lab_requests` |
| API paths | kebab-case plural | `/lab-requests` |
| Permissions | `<module>:<action>` | `lab:approve` |
| Prisma models | PascalCase singular | `model LabRequest` |
| Enums (TS) | PascalCase | `LabPriority` |
| Job names | `<module>.<verb>` | `laboratory.tat-breach-sweep` |
| Test files | `*.test.ts` beside source | `ews.test.ts` |

---

## 5. Environment configuration — `.env`

### 5.1 Principles

- **`src/config/env.ts` is imported first everywhere** and validates with Zod. The process
  **refuses to boot** on invalid config. No `process.env` reads outside this file.
- `.env` is gitignored. `.env.example` is committed with the same keys and dummy values.
- **No secret is ever logged.** `env.ts` exports a `redactedConfig` object used for the
  startup banner and the `/api/v1/meta/config` endpoint (non-secret keys only).
- Secrets are at least 32 bytes of entropy. `env.ts` enforces minimum length for
  `JWT_SECRET`, `FIELD_ENCRYPTION_KEY`, `APP_ENCRYPTION_KEY`.

### 5.2 `.env.example` — the complete file

```dotenv
# ═══════════════════════════════════════════════════════════════════════════════
#  MERIDIAN HMS — BACKEND ENVIRONMENT
#  Copy to `.env` and replace every CHANGE_ME value. Never commit `.env`.
# ═══════════════════════════════════════════════════════════════════════════════

# ─── Runtime ────────────────────────────────────────────────────────────────────
NODE_ENV=development
APP_NAME=meridian-hms-backend
APP_VERSION=1.0.0
HOST=0.0.0.0
PORT=4000
PORT_METRICS=9100
API_BASE_PATH=/api/v1
APP_URL=http://localhost:4000
FRONTEND_URL=http://localhost:3000
SHUTDOWN_TIMEOUT_MS=15000
SHUTDOWN_DRAIN_MS=5000
TRUST_PROXY=1
BODY_LIMIT=2mb

# ─── PostgreSQL ────────────────────────────────────────────────────────────────
# Replace USER / PASSWORD / HOST / PORT / DB with your credentials.
DATABASE_URL=postgresql://CHANGE_ME_USER:CHANGE_ME_PASSWORD@localhost:5432/meridian_hms?schema=public&connection_limit=20&pool_timeout=10
# Direct (non-pooled) URL — used by migrations. Bypasses pgbouncer.
DIRECT_DATABASE_URL=postgresql://CHANGE_ME_USER:CHANGE_ME_PASSWORD@localhost:5432/meridian_hms?schema=public
# Separate database for the test suite. Destroyed and recreated on every run.
TEST_DATABASE_URL=postgresql://CHANGE_ME_USER:CHANGE_ME_PASSWORD@localhost:5433/meridian_hms_test?schema=public
# Optional: shadow database for detecting destructive migration drift.
SHADOW_DATABASE_URL=postgresql://CHANGE_ME_USER:CHANGE_ME_PASSWORD@localhost:5432/meridian_hms_shadow?schema=public

DATABASE_SSL=false
DATABASE_SSL_REJECT_UNAUTHORIZED=false
DATABASE_SSL_CA=
DATABASE_POOL_MAX=20
DATABASE_POOL_MIN=2
DATABASE_IDLE_TIMEOUT_MS=30000
DATABASE_CONNECT_TIMEOUT_MS=10000
DATABASE_STATEMENT_TIMEOUT_MS=15000
DATABASE_LOCK_TIMEOUT_MS=5000
DATABASE_LOG_QUERIES=false
DATABASE_LOG_QUERIES_SLOW_MS=500
# Recycle connections to survive PgBouncer/PgPool in front of the DB.
DATABASE_REUSE_INTERVAL_MS=1800

# ─── Authentication — JWT ──────────────────────────────────────────────────────
# Generate:  openssl rand -base64 64   (or use RSA/EdDSA pair below)
JWT_SECRET=CHANGE_ME_min_32_bytes_openssl_rand_base64_64
JWT_PRIVATE_KEY=
JWT_PUBLIC_KEY=
JWT_ALGORITHM=HS256
JWT_ISSUER=meridian-hms
JWT_AUDIENCE=meridian-hms-frontend
ACCESS_TOKEN_TTL=15m
ACCESS_TOKEN_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=30
REFRESH_TOKEN_ABSOLUTE_TTL_DAYS=90
SESSION_IDLE_TTL_HOURS=12
SESSION_ABSOLUTE_TTL_HOURS=168
PASSWORD_RESET_TTL_MINUTES=60
EMAIL_VERIFICATION_TTL_HOURS=24
INVITATION_TTL_DAYS=7

# ─── Authentication — Password policy ──────────────────────────────────────────
PASSWORD_MIN_LENGTH=12
PASSWORD_MAX_LENGTH=128
PASSWORD_REQUIRE_UPPERCASE=true
PASSWORD_REQUIRE_LOWERCASE=true
PASSWORD_REQUIRE_NUMBER=true
PASSWORD_REQUIRE_SYMBOL=true
ARGON2_MEMORY_COST=19456
ARGON2_TIME_COST=2
ARGON2_PARALLELISM=1
LOGIN_MAX_FAILED_ATTEMPTS=5
LOGIN_LOCKOUT_MINUTES=15
LOGIN_WINDOW_MINUTES=15
MFA_REQUIRED=false
MFA_ISSUER=Meridian HMS
MFA_ENCRYPTION_KEY=CHANGE_ME_32_byte_base64_openssl_rand_base64_32
# Forced rotation for privileged roles (admin, billing write-off).
PASSWORD_FORCE_ROTATION_DAYS=90
PASSWORD_REUSE_HISTORY=5

# ─── Security ──────────────────────────────────────────────────────────────────
CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
CORS_CREDENTIALS=true
COOKIE_DOMAIN=
COOKIE_PATH=/
COOKIE_SAMESITE=lax
COOKIE_SECURE=false
CSRF_ENABLED=true
CSRF_HEADER_NAME=x-csrf-token
CSP_ENABLED=true
HSTS_ENABLED=false
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX=300
RATE_LIMIT_AUTH_WINDOW_MS=900000
RATE_LIMIT_AUTH_MAX=10
RATE_LIMIT_WRITE_WINDOW_MS=60000
RATE_LIMIT_WRITE_MAX=60
RATE_LIMIT_SEARCH_WINDOW_MS=60000
RATE_LIMIT_SEARCH_MAX=30
# Salt for hashing values that must be searchable but not reversible (phone, email).
PII_HASH_SALT=CHANGE_ME_openssl_rand_base64_32
# Master key for field-level encryption of highly sensitive values.
FIELD_ENCRYPTION_KEY=CHANGE_ME_openssl_rand_base64_32
ENCRYPTION_KEY_VERSION=1

# ─── File storage ──────────────────────────────────────────────────────────────
# local | s3
STORAGE_DRIVER=local
LOCAL_STORAGE_PATH=./storage
LOCAL_STORAGE_URL_PREFIX=/api/v1/files
S3_REGION=af-south-1
S3_BUCKET=CHANGE_ME_meridian-hms-uploads
S3_ENDPOINT=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_FORCE_PATH_STYLE=false
S3_SERVER_SIDE_ENCRYPTION=AES256
S3_KMS_KEY_ID=
UPLOAD_MAX_BYTES=26214400
UPLOAD_ALLOWED_MIME_TYPES=image/jpeg,image/png,image/webp,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,video/mp4
SIGNED_URL_TTL_SECONDS=900
VIRUS_SCAN_ENABLED=false
VIRUS_SCAN_COMMAND=clamscan --no-summary
IMAGE_MAX_WIDTH=2000
IMAGE_MAX_HEIGHT=2000

# ─── Email / notifications ──────────────────────────────────────────────────────
# console | smtp | ses
MAIL_DRIVER=console
MAIL_FROM_NAME=Meridian HMS
MAIL_FROM_ADDRESS=no-reply@CHANGE_ME_yourdomain.com
MAIL_REPLY_TO=support@CHANGE_ME_yourdomain.com
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASSWORD=
SMTP_POOL=true
SMTP_MAX_CONNECTIONS=5
SES_REGION=af-south-1
SES_ACCESS_KEY_ID=
SES_SECRET_ACCESS_KEY=
NOTIFICATIONS_ENABLED=true
NOTIFICATIONS_CHANNELS=inapp,email
NOTIFICATIONS_DIGEST=instant
ALERT_EMERGENCY_EMAILS=

# ─── Background jobs (graphile-worker — Postgres-backed, no Redis) ──────────────
JOBS_ENABLED=true
JOBS_CONCURRENCY=4
JOBS_MAX_ATTEMPTS=5
JOBS_BACKOFF_BASE_MS=2000
JOBS_STALE_MS=300000
JOBS_MAX_STALE_SECONDS=3600
JOBS_SKIP_JOB_LOCK_SECONDS=60
JOBS_CLEANUP_INTERVAL_MINUTES=1440
JOBS_KEEP_FAILED_DAYS=30
JOBS_NOTIFICATION_RETRIES=5
JOBS_AUDIT_CHAIN_CRON=0 2 * * *
JOBS_TAT_SWEEP_CRON=*/15 * * * *
JOBS_NIGHTLY_REPORT_CRON=0 1 * * *
JOBS_EXPIRED_BATCH_ALERT_CRON=0 6 * * *
JOBS_OVERDUE_TASK_CRON=* * * * *
JOBS_BED_CHARGE_CRON=5 0 * * *
JOBS_SEQUENCE_INTEGRITY_CRON=30 3 * * 0

# ─── Observability ─────────────────────────────────────────────────────────────
LOG_LEVEL=info
LOG_PRETTY=false
LOG_REDACT_PATHS=req.headers.authorization,req.headers.cookie,password,passwordHash,currentPassword,newPassword,token,refreshToken,mfaSecret,policyNumber,phone,email
OTEL_ENABLED=false
OTEL_SERVICE_NAME=meridian-hms-backend
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_EXPORTER_OTLP_HEADERS=
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
OTEL_TRACES_EXPORTER=none
OTEL_METRICS_EXPORTER=none
METRICS_ENABLED=true
METRICS_PREFIX=meridian_
METRICS_PATH=/metrics
SENTRY_ENABLED=false
SENTRY_DSN=
SENTRY_TRACES_SAMPLE_RATE=0.1
SENTRY_PROFILES_SAMPLE_RATE=0.1
SENTRY_ENVIRONMENT=development
SENTRY_RELEASE=
HEALTHCHECK_PATH=/healthz
READINESS_PATH=/readyz
LIVENESS_PATH=/healthz

# ─── API behaviour ─────────────────────────────────────────────────────────────
API_DEFAULT_PAGE_SIZE=50
API_MAX_PAGE_SIZE=200
API_MAX_FILTER_VALUES=50
RATE_LIMIT_WINDOW_MS_OVERRIDE=
ENABLE_QUERY_LOG=false
ENABLE_EXPERIMENTAL=false
ENABLE_SWAGGER_UI=true
OPENAPI_TITLE=Meridian HMS API
OPENAPI_VERSION=1.0.0
OPENAPI_DESCRIPTION=Hospital management system API. Multi-tenant by facility. All timestamps are ISO-8601 UTC. All money values are decimal NGN strings.
OPENAPI_CONTACT_NAME=Meridian Platform Team
OPENAPI_CONTACT_EMAIL=platform@CHANGE_ME_yourdomain.com

# ─── Domain / business defaults ────────────────────────────────────────────────
DEFAULT_TIMEZONE=Africa/Lagos
DEFAULT_CURRENCY=NGN
DEFAULT_COUNTRY=NG
DEFAULT_LANGUAGE=en
DEFAULT_COUNTRY_DIAL_CODE=+234
FACILITY_NAME=Meridian General Hospital
FACILITY_ADDRESS=Lagos, Nigeria
# Business-day hours, used for booking validation and SLA maths (0=Sun … 6=Sat)
BUSINESS_HOUR_START=08
BUSINESS_HOUR_END=17
BUSINESS_DAYS=1,2,3,4,5
PUBLIC_HOLIDAYS=

# EWS (RCP National Early Warning Score) — matches frontend lib/ews.ts
EWS_ENABLED=true
EWS_ALERT_WARN_THRESHOLD=5
EWS_ALERT_DANGER_THRESHOLD=7
EWS_ESCALATION_TIMEOUT_MINUTES=15
EWS_VITALS_STALE_MINUTES=240
EWS_NEWS2_COMPARISON=false

# Clinical tasks
TASK_OVERDUE_GRACE_MINUTES=0
TASK_AUTO_OVERDUE_SWEEP=true
TASK_DEFAULT_INTERVAL_MINUTES=60

# Laboratory turnaround targets (minutes) by priority
LAB_TAT_ROUTINE_MINUTES=1440
LAB_TAT_URGENT_MINUTES=120
LAB_TAT_STAT_MINUTES=60
CRITICAL_VALUE_ESCALATION_MINUTES=30

# Inpatient / bed charging
BED_CHARGE_ENABLED=true
BED_CHARGE_CRON_HOUR=0
BED_CHARGE_GRACE_HOURS=0
BED_CHARGE_PARTIAL_DAY_POLICY=full_day
DISCHARGE_FORM_COMPLETION_MINUTES=30
DEFAULT_LENGTH_OF_STAY_DAYS=3

# Billing
BILLING_AUTO_UNBILLED_SWEEP=true
BILLING_UNBILLED_AGE_DAYS=7
BILLING_ROUNDING_SCALE=2
BILLING_ALLOW_NEGATIVE_STOCK=true
BILLING_CLAIM_SUBMISSION_ENABLED=false
BILLING_CLAIM_ENDPOINT=
BILLING_PA_CODE_LENGTH=6
BILLING_REQUIRE_PA_CODE_FOR_INSURANCE=true
WRITE_OFF_MAX_WITHOUT_APPROVAL=0
WRITE_OFF_REQUIRES_APPROVAL_ABOVE=10000
WRITE_OFF_REASON_REQUIRED=true

# Pharmacy / inventory
INVENTORY_LOW_STOCK_THRESHOLD=20
INVENTORY_EXPIRY_ALERT_DAYS=90
INVENTORY_NEAR_EXPIRY_DAYS=30
INVENTORY_FEFO_ENABLED=true
INVENTORY_ALLOW_NEGATIVE_STOCK=false
SUBSTITUTION_REASON_REQUIRED=true

# Patients / registration
PATIENT_DUPLICATE_SIMILARITY_THRESHOLD=0.82
PATIENT_DUPLICATE_STRICT_THRESHOLD=0.94
PATIENT_DUPLICATE_WINDOW_DAYS=365
PATIENT_ID_LOOKUP_BLOCK_AFTER_ATTEMPTS=5
PATIENT_ID_LOOKUP_LOCKOUT_MINUTES=30

# Referrals
REFERRAL_IMPORT_ENABLED=true
REFERRAL_IMPORT_MAX_BATCH=500
REFERRAL_DEFAULT_RESPONSE_MINUTES=2880

# ─── Seeding ───────────────────────────────────────────────────────────────────
SEED_DEMO_DATA=true
SEED_DEMO_FACILITY_NAME=Meridian General Hospital
SEED_ADMIN_EMAIL=admin@meridian.health
SEED_ADMIN_PASSWORD=CHANGE_ME_Strong!Passw0rd_2026
SEED_DEMO_PASSWORD=CHANGE_ME_Demo!Passw0rd
SEED_DOCTOR_EMAIL=a.okonkwo@meridian.health
SEED_NURSE_EMAIL=n.udu@meridian.health
SEED_LAB_EMAIL=lab@meridian.health
SEED_BILLING_EMAIL=billing@meridian.health
SEED_PHARMACIST_EMAIL=pharmacy@meridian.health
SEED_DATA_VOLUME=small
SEED_ID_DATE=2016-05-04

# ─── Third-party credentials (leave blank to disable the integration) ───────────
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
MICROSOFT_CLIENT_ID=
MICROSOFT_CLIENT_SECRET=
MICROSOFT_TENANT_ID=
# Webhook HMAC secret for inbound referral feeds.
REFERRAL_WEBHOOK_SECRET=

# ─── Windows / local dev conveniences ──────────────────────────────────────────
# Absolute path to psql.exe, used by scripts/backup-db.ps1
PSQL_BIN=C:\Program Files\PostgreSQL\16\bin\psql.exe
PGPASSWORD=CHANGE_ME
PGHOST=localhost
PGPORT=5432
BACKUP_DIR=..\backups
BACKUP_RETENTION_DAYS=30
```

### 5.3 The `.env` you will fill in

Create `hms-backend/.env` from the template. The **only** values you must supply are:

| Variable | What to put |
|---|---|
| `DATABASE_URL` | `postgresql://USER:PASSWORD@HOST:5432/meridian_hms?schema=public&connection_limit=20&pool_timeout=10` |
| `DIRECT_DATABASE_URL` | Same, without `connection_limit` (Prisma Migrate needs a direct connection) |
| `TEST_DATABASE_URL` | Same, database name `meridian_hms_test` |
| `JWT_SECRET` | `openssl rand -base64 64` |
| `FIELD_ENCRYPTION_KEY` | `openssl rand -base64 32` (32 bytes) |
| `MFA_ENCRYPTION_KEY` | `openssl rand -base64 32` (32 bytes) |
| `PII_HASH_SALT` | `openssl rand -base64 32` |
| `MAIL_FROM_ADDRESS` / `MAIL_REPLY_TO` / `OPENAPI_CONTACT_EMAIL` | Your real domain |
| `SENTRY_DSN` | Only if you wire up Sentry |
| `S3_*` | Only if you use S3 rather than local disk |
| `SEED_ADMIN_PASSWORD` | A strong password you will use once |
| `SEED_DEMO_PASSWORD` | A strong shared demo password |
| `PGPASSWORD` | Your Postgres password (Windows backup script) |

**On Windows without `openssl`**, generate secrets with PowerShell:

```powershell
function New-Secret([int]$bytes = 32) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($b)
  [Convert]::ToBase64String($b)
}
New-Secret 64   # JWT_SECRET
New-Secret 32   # FIELD_ENCRYPTION_KEY, MFA_ENCRYPTION_KEY, PII_HASH_SALT
```

### 5.4 Environment variable precedence

```
real OS environment  >  .env.<NODE_ENV>.local  >  .env.<NODE_ENV>  >  .env  >  defaults
```

Loaded by `dotenv` in that order with `override: false`, so a real OS variable always wins.
This is how PM2 injects production secrets without a file on disk.

### 5.5 `env.ts` contract

```ts
// src/config/env.ts  — shape only; full validation in Task 1.2
import { z } from "zod";

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : ["true", "1", "yes", "on"].includes(v.toLowerCase())));

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "staging", "production"]),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.string().url().startsWith("postgresql://"),
    JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
    FIELD_ENCRYPTION_KEY: z.string().min(32),
    CORS_ORIGINS: z.string().min(1).transform(splitCsv),
    // … ~180 more keys, all with defaults and formats
  })
  .superRefine((val, ctx) => {
    if (val.NODE_ENV === "production") {
      if (!val.COOKIE_SECURE)        ctx.addIssue({ code: "custom", path: ["COOKIE_SECURE"], message: "must be true in production" });
      if (!val.DATABASE_SSL)        ctx.addIssue({ code: "custom", path: ["DATABASE_SSL"], message: "must be true in production" });
      if (!val.HSTS_ENABLED)        ctx.addIssue({ code: "custom", path: ["HSTS_ENABLED"], message: "must be true in production" });
      if (val.JWT_ALGORITHM === "HS256" && val.JWT_SECRET.includes("CHANGE_ME"))
        ctx.addIssue({ code: "custom", path: ["JWT_SECRET"], message: "placeholder secret in production" });
    }
  });

export type Env = z.infer<typeof envSchema>;
export const env: Env = envSchema.parse(process.env); // throws → process exits 1
```

### 5.6 Production overrides

```dotenv
# .env.production  (gitignored)
NODE_ENV=production
COOKIE_SECURE=true
COOKIE_SAMESITE=strict
DATABASE_SSL=true
HSTS_ENABLED=true
CSP_ENABLED=true
CORS_ORIGINS=https://app.meridian.health
MAIL_DRIVER=smtp
SMTP_HOST=smtp.yourdomain.com
STORAGE_DRIVER=s3
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector.internal:4318
LOG_PRETTY=false
LOG_LEVEL=info
SEED_DEMO_DATA=false
```

For Gmail, use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, and
`SMTP_SECURE=false` with a Google App Password (not the account password).
Invitation delivery logs include the request ID, masked recipient, SMTP host/port,
outcome, duration, and safe SMTP error codes; they never include credentials,
message contents, or invitation links. The console driver also omits message
bodies and links. SMTP connection, greeting, and socket
timeouts are capped at 15, 10, and 30 seconds. An “accepted” result means the SMTP
server accepted the message, not that it reached the recipient's inbox. Failed
invitations can be resent from the pending staff row.

### 5.7 Startup banner

`env.ts` exposes `redactedConfig()` — every non-secret key, with secrets replaced by
`***`. Printed once at boot by `server.ts`. This is how you confirm which config a
deployed instance actually loaded, without ever exposing a secret.

### 5.8 Health & readiness

| Endpoint | Checks | Used by |
|---|---|---|
| `GET /healthz` | Process alive. Returns 200 always | Load balancer liveness |
| `GET /readyz` | DB reachable, migrations applied, job queue reachable, storage writable | Load balancer readiness, PM2 |
| `GET /metrics` | Prometheus exposition | Scraping |

`/readyz` returns `503` with a per-check breakdown when degraded:

```json
{
  "status": "degraded",
  "checks": {
    "database":    { "status": "ok",    "latencyMs": 2 },
    "migrations":  { "status": "ok",    "applied": 24 },
    "storage":     { "status": "warn",  "detail": "local driver, not writable" },
    "jobQueue":    { "status": "ok",    "pending": 3 }
  }
}
```

### 5.9 Native dependency note ⚠️

`argon2` and `@prisma/client` compile or download native binaries. On Windows you need
the MSVC build tools and the Visual C++ Redistributable:

- **Build tools:** Visual Studio Build Tools 2022 → "Desktop development with C++"
- **Runtime:** [vc_redist.x64.exe](https://aka.ms/vs/17/release/vc_redist.x64.exe)

If native builds fail, `npm install` will report `node-gyp` errors. Fix the toolchain
rather than falling back to a weaker hash — there is no acceptable fallback for
passwords in a medical system.

---

---

## 6. Database design

> **Status:** `prisma/schema.prisma` is written and validated — **71 models, 2,451 lines**.
> Three migrations exist (see §6.9). This section is the design rationale an agent needs
> before touching the schema, and the reference for what already exists.

### 6.1 Principles

| # | Principle | Why |
|---|---|---|
| 1 | `facilityId` is the **leading column of every index** on every tenant table | Every query is tenant-scoped. Index prefix must match query prefix (ADR-002) |
| 2 | Primary keys are **UUIDv7**, app-generated | Time-ordered, no PK collisions across processes, safe in logs (ADR-004) |
| 3 | Business IDs are a **separate column**, unique per facility | `EMR/16/05/0001` is a human artifact, not a key |
| 4 | Domain statuses are **`varchar` + CHECK** | Prisma enums cannot contain spaces (ADR-003) |
| 5 | **All timestamps are `timestamptz(6)`** | Never a bare `timestamp`. UTC on the wire |
| 6 | Money is **`Decimal(18,2)`**, never `float` | Currency. `real`/`double` lose kobo |
| 7 | `onDelete` is **explicit on every FK** | No implicit defaults. Clinical rows `Restrict` — you cannot delete a patient with lab results |
| 8 | **Soft delete** (`deletedAt`) on mutable master data; **void** (`voidedAt` + reason) on clinical/financial rows | Clinical history is never destroyed |
| 9 | `version Int @default(1)` on mutable aggregates | Optimistic concurrency |
| 10 | `@@map` on every model → snake_case tables | DBA-legible schema; matches the 74 raw tables in `0001_init` |

### 6.2 Three-layer tenancy (ADR-002) — how it is actually implemented

**Layer 1 — Prisma extension.** `src/platform/db/prisma.ts` extends the client with a
tenant-scoping interceptor over a **55-model** `TENANT_SCOPED` set. Any `findMany` /
`findFirst` / `findUnique` / `count` / `aggregate` / `update` / `delete` against a listed
model gets `where.facilityId = <als>` merged in. Reading without a tenant context throws
`TenantContextMissing` — an *error*, never an empty result set.

**Layer 2 — `SET LOCAL` pair in one transaction.** `platform/db/transaction.ts` opens
**every** transaction with two `SET LOCAL` statements inside the same `BEGIN`,
transaction-scoped so neither can leak across pooled connections:

```ts
SET LOCAL ROLE hms_app;                              // drop from the BYPASSRLS owner
SET LOCAL app.current_facility = '<uuid>';           // the tenant resolver's GUC
```

The role switch is what makes Layer 3 bite (see the appendix below). `SET LOCAL ROLE`
is issued via `$executeRawUnsafe` — `SET` takes no bind parameters — and the role is
`0004`'s NOLOGIN `hms_app`, never a login role.

```sql
-- The tenant resolver. Note the RAISE: a missing tenant must never read as empty data.
CREATE OR REPLACE FUNCTION app.current_facility() RETURNS uuid AS $$
DECLARE v uuid;
BEGIN
  BEGIN
    v := current_setting('app.current_facility', true);
  EXCEPTION WHEN others THEN v := NULL;
  END;
  IF v IS NULL THEN
    RAISE EXCEPTION 'tenant context missing: no transaction is setting app.current_facility'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN v::uuid;
END; $$ LANGUAGE plpgsql STABLE;
```

**Layer 3 — Row-level security.** `prisma/migrations/0003_tenancy_and_guards/migration.sql`
turns on RLS with **`FORCE ROW LEVEL SECURITY`** a defensible requirement, though
not sufficient on its own:

```sql
ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients FORCE ROW LEVEL SECURITY;
CREATE POLICY patients_tenant ON public.patients
  USING ("facilityId" = app.current_facility())
  WITH CHECK ("facilityId" = app.current_facility());
```

`FORCE` only pulls the table *owner* back under its own policies. A role with the
**`BYPASSRLS`** attribute outranks it — PostgreSQL ignores policies for such a
role, with no error. That is exactly what happened on Neon: the connecting role
(`neondb_owner`) carries `BYPASSRLS` because Neon grants it to roles created
through its own console, so every policy in `0003` was inert — it was caught the
way §6.10 promises, by the two behavioural RLS checks failing while all static
ones passed.

**61 policies** across the 63 tables that carry `"facilityId"`. **4 tables are
exempt** — `user_facilities`, `sessions`, `roles`, `outbox_events` — because they
must be reachable during bootstrap and login, *before* a facility is selected.
Every exemption is listed in `prisma/migrations/README.md` with its reason.

**Enforcement is `0004_app_role`.** It creates `hms_app`, a NOLOGIN role with no
`BYPASSRLS`, and grants the connecting role membership in it. Every tenant
transaction runs `SET LOCAL ROLE hms_app` next to the facility GUC
(`withTenantTransaction`, layer 2), so a policy always evaluates as a role it
actually applies to — and the downgrade is transaction-scoped, so it can never
leak across a pooled connection. Migrations, seeding, backups and operator
scripts stay on the owner.

Both `0003` and `0004` are **applied and verified**: `npm run db:verify` exits 0
with 17 checks, including resolver refusal and cross-tenant isolation.

### 6.3 The 71 models, grouped

| Domain | Models |
|---|---|
| **Identity & tenancy** (14) | `Facility`, `User`, `UserFacility`, `Role`, `Permission`, `RolePermission`, `UserRole`, `Session`, `VerificationToken`, `IdCounter`, `PatientConsent`, `Notification`, `IdempotencyKey`, `Attachment` |
| **Audit & integration** (4) | `AuditLog`, `OutboxEvent`, `ExternalReferralImport`, `ReferralImportBatch` |
| **Patients** (4) | `Patient`, `Allergen`, `MedicalHistoryEntry`, `InsurancePolicy` |
| **Scheduling** (4) | `Clinic`, `Resource`, `Appointment`, `ResourceBooking` |
| **Encounters** (3) | `Encounter`, `EncounterStep`, `Diagnosis` |
| **Inpatient** (4) | `Ward`, `Bed`, `Admission`, `DailyBedCharge` |
| **Nursing** (5) | `VitalReading`, `ClinicalTask`, `MarEntry`, `FluidEntry`, `SpecialEvent` |
| **Laboratory** (5) | `LabTest`, `LabPanel`, `LabPanelRequest`, `LabRequest`, `LabResult` |
| **Imaging** (2) | `ImagingInvestigation`, `ImagingRequest` |
| **Pharmacy** (5) | `Drug`, `DrugBatch`, `DrugStockMove`, `Prescription`, `PrescriptionLine` |
| **Procedures** (7) | `ProcedureType`, `ProcedureRequest`, `ProcedureResource`, `ProcedureConsumable`, `ProcedureMedication`, `ProcedureNote`, `ProcedureChecklistItem` |
| **Consumables** (1) | `ConsumableRequest` |
| **Billing** (6) | `BillLine`, `Invoice`, `Payment`, `Claim`, `WriteOff`, *(+ `DailyBedCharge` above)* |
| **Physiotherapy** (1) | `PhysiotherapySession` |
| **Antenatal** (3) | `AntenatalEnrollment`, `FetalMonitoringRecord`, `FetalMonitoringDeceleration` |
| **Medical reports** (2) | `MedicalReport`, `MedicalReportNote` |
| **Referrals** (3) | `ReferralCompany`, `Referral`, *(+ import pair above)* |

Only **3 Prisma `enum`s** exist — `UserStatus`, `TokenPurpose`, `JobName` — because every
value in them is a single identifier token. All 36 domain vocabularies are `String` + CHECK.

### 6.4 Spot-designs worth knowing before you edit

**`EncounterStep` — the Chart/SOAP store (§1.5 gap #8).**
The frontend tracks `currentStep: 1..11` but stores no content. This is where the missing
11-step chart body lives.

```prisma
model EncounterStep {
  stepNumber Int    @unique-per-encounter  // 1..11, matches CLERKING_STEPS
  stepKey    String  // denormalised name — no join, no registry load on history reads
  content    Json    @default("{}")        // shape depends on stepKey
  completed  Boolean @default(false)
  completedAt DateTime? 
  completedById String?
}
```
`content` is free text for narrative steps and structured arrays for Examination and
Allergy check. `@@unique([encounterId, stepNumber])`.

**`BillLine` — all 7 categories plus a queue tab (§1.5 gap #1).**
```prisma
category   String   // Lab | Procedure | Radiology | Drug | Consumable | Nursing | Misc
tab        String   @default("Unbilled")  // one of BILLING_TABS
billed     Boolean  @default(false)
sourceType String?  // originating order — deep-link back to the lab/imaging/pharmacy row
sourceId   String?
voidedAt   DateTime?  voidReason String?
```
`sourceType`/`sourceId` polymorphism means adding a new order type needs **no schema
change** — the unbilled tab deep-links through them. `amount` is denormalised
`quantity × unitPrice − discount`, recomputed on every write.

**`IdCounter` — business-ID allocation (§7.1).**
```prisma
@@unique([facilityId, series, period, periodKey])
// series = "patient" | "appointment" | …    period = "year"|"month"|"day"|"none"
// periodKey = "2016-05" for monthly, "2016-05-04" for daily
current Int @default(0)
```

**`Session` — refresh-token rotation with theft detection.**
`refreshTokenHash @unique` (the token itself is never stored), `rotatedFromId` chains each
row to the one it replaced so a replay of an old token is detectable, `lastUsedAt` drives
idle timeout and `absoluteExpiresAt` is a hard ceiling independent of activity.

**`AuditLog` — append-only, hash-chained.**
`sequence BigInt` is monotonic *per facility* (stable replay order), `prevHash` chains to
the previous row, and a trigger rejects `UPDATE`/`DELETE`. `requestId` is shared with the
response's `x-request-id` header so a support ticket can be tied to exact rows.

**`Patient` — PII handled at rest.**
`phoneHash` / `emailHash` are salted digests so exact-match lookup works **without keeping
plaintext indexed**. `totalCharged` / `totalPaid` are stored aggregates maintained by
billing, not computed on every read. `identityVerified` gates display of printed identity.

### 6.5 Integrity constraints beyond FKs

| Constraint | Where | Enforces |
|---|---|---|
| **Exclusion (btree_gist)** | `resource_bookings` | **No double-booking.** Overlapping `[starts_at, ends_at)` on the same `resource_id` raises `ex_resource_bookings_no_overlap`. Back-to-back bookings sharing an instant are legal |
| **Partial index** | `idx_admissions_inbound` | `admittedAt IS NOT NULL AND bedId IS NULL` — the exact "inbound" predicate from Inpatient Care p4 |
| **Append-only trigger** | `audit_logs` | Rejects `UPDATE` and `DELETE` |
| **`ON DELETE RESTRICT`** | clinical → patient | A patient with lab results cannot be deleted |
| **Business-ID uniqueness** | per facility | `@@unique([facilityId, emrId])` etc. |
| **CHECK constraints** | 37 columns | All 36 domain vocabularies (§6.7) |

### 6.6 Indexing rules

1. **Tenant column first, always.** `@@index([facilityId, status, orderedAt])`.
2. **Match the query's sort order.** Keyset pagination means the index must cover
   `(facilityId, <filter…>, sortKey, id)` or the cursor scan degrades to a sort.
3. **Partial indexes for queue predicates.** Unbilled lines, inbound admissions and
   overdue tasks are small subsets of large tables — index only the live rows.
4. **`pg_trgm` + `unaccent` GIN** on `patients(first_name, last_name)` and `emr_id`
   for fuzzy search (§7.4).
5. **No index without a query.** Every new index must be justified by a §8 endpoint's
   filter/sort combination.

### 6.7 Status CHECK constraints — generated, not hand-written

`src/shared/status-registry.ts` is the **★ single source of truth**. It holds every
vocabulary transcribed from `lib/types.ts` and `badge.tsx`, each with a page citation, plus
a `TRANSITIONS` table of allowed state changes per workflow.

```
status-registry.ts
   ├──▶ scripts/generate-migrations.ts ──▶ 0002_status_checks/migration.sql
   ├──▶ shared/status-constraints.ts    ──▶ runtime Zod enums + OpenAPI enums
   └──▶ status-constraints.test.ts      ──▶ byte-for-byte drift check
```

Three vocabularies exist that would break the system if the casing were "tidied up":

```ts
LAB_STATES     = [..., "Open Request",  ...]   // capital R
IMAGING_STATES = ["Open request", ...]          // lowercase r
// and
CLINICAL_TASK_STATUSES = ["Due", "Overdue", "Completed"]
MAR_STATUSES           = ["Due", "Administered", "Not administered"]
```

**Two false positives to never repeat:** `facilities.state` and `patients.state` are
**geographic address fields** sitting between `city` and `country`. A name-based sweep for
"status columns called `state`" swept them in, which would have made every Nigerian state
name illegal in an address. `status-constraints.test.ts` pins both as unconstrained.

**55 columns across 37 models are deliberately unconstrained** and every one carries a
recorded reason: free text by contract, nullable with no source value, snapshot-not-input,
or not a status at all. See `BUILD_STATUS.md` → *Unguarded columns, and why*.

### 6.8 Migrations

| Migration | Origin | Covers |
|---|---|---|
| `0001_init` | **generated** from `schema.prisma` | 74 tables (71 models + 3 implicit junctions), 175 indexes, FKs, `citext` + `pg_trgm` |
| `0002_status_checks` | **generated** from `status-registry.ts` | 37 CHECK constraints over 36 vocabularies |
| `0003_tenancy_and_guards` | **hand-written** | RLS (61 policies over 63 tenant tables), append-only audit trigger, booking exclusion constraint, partial indexes |
| `0004_app_role` | **hand-written** | the `hms_app` role — NOBYPASSRLS — plus its grants: what makes 0003 enforce |

```bash
npm run db:generate   # offline schema diff → regenerates 0001 + 0002, never 0003/0004
npm run db:deploy     # prisma migrate deploy (apply)
npm run db:status     # prisma migrate status
npm run db:reset      # DROP + replay (destructive)
```

> **Why not `prisma migrate dev`:** it needs a *shadow database*, which requires
> `CREATE DATABASE`. **Neon forbids it.** `migrate deploy` applies checked-in SQL and needs
> no shadow. This is why `scripts/generate-migrations.ts` exists — it diffs the schema
> offline. It deliberately **never** touches `0003`: a schema diff cannot express RLS,
> triggers or exclusion constraints, so generating it would silently delete them.

### 6.9 The two connection strings (Neon)

```dotenv
DATABASE_URL=postgresql://…@ep-xxx-pooler.aws.neon.tech/…   # POOLED — HTTP process pool
DIRECT_DATABASE_URL=postgresql://…@ep-xxx.aws.neon.tech/…    # DIRECT — migrations + Prisma client
```

**`prisma.ts` points the Prisma client at `DIRECT_DATABASE_URL`.** This is not a
preference: the pooler multiplexes many clients over one server session, so a
`SET LOCAL app.current_facility` issued in one transaction can be handed to a *different*
borrower. Tenancy would silently break under load — every query would return another
facility's rows, or none. Leave `directUrl` set.

Neon also closes idle connections aggressively, hence `DATABASE_REUSE_INTERVAL_MS=1800`
recycling well below the server-side lifetime, and `DATABASE_SSL=true` is **mandatory** —
the production `superRefine` refuses to boot without it.

### 6.10 Migration verification checklist

Run after `npm run db:deploy`. Full version in `prisma/migrations/README.md`.

```sql
-- 61 policies expected
SELECT count(*) FROM pg_policies WHERE schemaname = 'public';
-- every policy-enabled table must be FORCEd → 0 rows (the BYPASSRLS story below
-- is why FORCE alone is not enough)
SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relrowsecurity AND NOT c.relforcerowsecurity AND n.nspname='public';
-- the 4 bootstrap tables must NOT be policy-enabled → 0 rows
SELECT relname FROM pg_class WHERE relrowsecurity AND relname IN
  ('user_facilities','sessions','roles','outbox_events');
-- the role that makes policies bite (0004): NOBYPASSRLS, NOLOGIN, and the
-- connecting role must be a member of it, or SET LOCAL ROLE fails at runtime
SELECT rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'hms_app';
SELECT pg_has_role(current_user, 'hms_app', 'MEMBER');
-- the tenant resolver fails loudly, not silently (as hms_app, GUC unset):
BEGIN; SET LOCAL ROLE hms_app; SELECT app.current_facility(); ROLLBACK;
-- 37 expected
SELECT count(*) FROM pg_constraint WHERE contype='c' AND conname LIKE 'ck\_%\_%';
-- audit_logs UPDATE and DELETE must both raise
-- overlapping resource booking must raise; back-to-back must succeed
```

> ⚠️ **Policy presence is not policy enforcement.** Every check above can pass
> while RLS protects nothing, if the connected role carries `BYPASSRLS` — which
> is exactly what happened on Neon: `neondb_owner` has it (Neon grants the
> attribute to roles created through its own console), and `BYPASSRLS` outranks
> `FORCE ROW LEVEL SECURITY`. All 61 policies were inert until `0004` created
> `hms_app` and the tenant transaction began dropping to it. This is why the
> checklist demands the role checks and the resolver probe *as that role*.
>
> ⚠️ **`SELECT count(*) FROM patients` proves nothing** on an empty table:
> PostgreSQL evaluates a policy **per row**, so the resolver is never invoked and
> the query silently returns `0`. The policy-level probe must run with a row
> already present (as `npm run db:verify` does). Equally, do not "clear" the GUC
> with `set_config('app.current_facility', '', true)` — an empty string still
> counts as *set*, so the resolver's NULL check never fires and the query quietly
> filters everything instead of raising.

---

---

## 7. Domain logic

All of this lives in `src/modules/<module>/domain/` or `src/shared/` and imports **nothing**
from Express or Prisma (ADR-011). 100% branch coverage, no mocks.

### 7.1 Business-ID allocation

`src/shared/ids.ts` — `formatBusinessId(series, at, sequence)` renders a series pattern:

| Token | Meaning | Example |
|---|---|---|
| `{YY}` | 2-digit year | `16` |
| `{MM}` | 2-digit month | `05` |
| `{DD}` | 2-digit day | `04` |
| `{N4}` | zero-padded sequence, width = series width | `0001` |

```
formatBusinessId(ID_SERIES.IMAGING_REQUEST, date, 3)  →  "SC16/05/04/0003"
formatBusinessId(ID_SERIES.PATIENT,         date, 1)  →  "EMR/16/05/0001"
formatBusinessId(ID_SERIES.PROCEDURE_REQUEST,date,112) →  "RQ16/05/0112"
```

**Allocation is atomic** inside the caller's transaction — `INSERT … ON CONFLICT … DO UPDATE
SET current = current + 1 RETURNING current` on `id_counters`. This is why series
allocation and the business write commit or roll back together: a failed insert never
burns a number, and two concurrent admissions can never receive the same EMR id.

Reset period comes from the series: `month` for `EMR/…`, `day` for imaging's `SCYY/MM/DD/…`,
`none` for sequences that run forever. `setClock()` makes IDs reproducible in tests.

> **`RQ16/05/0112` has no slash after `RQ`** while `EMR/16/05/0001` does. That is a
> pattern string, not a formatting bug — do not "fix" it.

### 7.2 EWS — Early Warning Score (ADR-013)

`src/modules/nursing/domain/ews.ts`, ported verbatim from `hms-frontend/lib/ews.ts`.

| Component | Scoring |
|---|---|
| Respiratory rate | `≤8→3` · `≤11→1` · `≤20→0` · `≤24→2` · else `3` |
| SpO₂ | `≤91→3` · `≤93→2` · `≤95→1` · else `0` |
| Systolic BP | `≤90→3` · `≤100→2` · `≤110→1` · `≤219→0` · else `3` |
| Pulse | `≤40→3` · `≤50→1` · `≤90→0` · `≤110→1` · `≤130→2` · else `3` |
| Temperature | `≤35→3` · `≤36→1` · `≤38→0` · `≤39→1` · else `2` |
| AVPU | `A→0`, `V`/`P`/`U`→`3` |

**Bands:** `≥7` Clinical emergency · `≥5` High risk · `≥1` Medium risk · else Low risk.
Alert thresholds come from `EWS_ALERT_WARN_THRESHOLD=5` / `EWS_ALERT_DANGER_THRESHOLD=7`.

**Computed on read from the latest vitals. Never persisted.** `Bed.ewsScore` does not
exist in the schema — the frontend's hand-set seed values and its recomputed values
disagreed, and the recompute wins.

> **The first hand-written fixture table had 4 wrong rows.** The port was correct; the
> expectations were not (`tachycardic` 3→4, `hypothermic` 3→1, `bradycardic` 3→1,
> `clinical emergency` 18→17, `hypoxic and tachycardic` 12→11). `scripts/derive-ews-fixtures.ts`
> now **generates** the table by executing the frontend reference, so they cannot drift again.
> Never hand-compute clinical fixtures.

### 7.3 State machines

`src/shared/status-registry.ts` → `TRANSITIONS`. Transitions are **declarative data**, not
`if` chains, so the same table validates the API call, generates the OpenAPI enum, and
documents the workflow.

```ts
lab: {
  "Open Request": ["Specimen taken", "Cancelled"],
  // Lab tests p2 — specimen collection is COMPULSORY, so "Received" is reachable
  // only from "Specimen taken", never directly from "Open Request".
  "Specimen taken": ["Received", "Rejected", "Cancelled"],
  Received: ["Result filled"],
  "Result filled": ["Awaiting approval"],
  "Awaiting approval": ["Approved", "Rejected"],
  Approved: [],
  Rejected: ["Specimen taken"],   // re-collect the specimen
  Cancelled: [],
},
imaging: {
  "Open request": ["Captured", "Cancelled"],
  Captured: ["Awaiting"],         // Imaging.pdf — captured but not yet reported
  Awaiting: ["Approved", "Rejected"],  //   can NO LONGER be cancelled.
  Approved: [], Rejected: [],
},
bed: { Available:["Reserved","Cleaning","Occupied"], Reserved:["Occupied","Available"],
       Occupied:["Cleaning","Available"], Cleaning:["Available"] },
```

**Rules:**
- Illegal transition → **`409 Conflict`** with `{ allowed: [...] }` in the problem body.
- Every accepted transition writes a `StateTransition`-equivalent audit row **in the same
  transaction**: actor, from, to, reason, timestamp, requestId.
- Terminal states (`Approved`, `Paid`, `Completed`, `Cancelled`) have `[]`.
- Guards are domain functions: you cannot reach `Awaiting approval` without a result row.

### 7.4 Patient search — reproducing the frontend's ranking

`components/app-shell/patient-search.tsx` scores candidates rather than filtering them.
The backend must reproduce this exactly, server-side, with `pg_trgm`:

| Rank | Condition | Score |
|---|---|---|
| 1 | `emrId` equals query | **100** |
| 2 | `emrId` ends with query | **80** |
| 3 | normalised phone ends with query | **70** |
| 4 | `name` starts with query | **60** |
| 5 | `name` contains query | **50** |
| 6 | any name token starts with query | **40** |

```sql
-- Trigram index makes "contains" cheap; the CASE ladder produces the score.
SELECT p.id, p.emr_id, …,
       CASE WHEN lower(p.emr_id) = $q THEN 100
            WHEN lower(p.emr_id) LIKE '%'||$q THEN 80
            WHEN regexp_replace(p.phone,'\s','','g') LIKE '%'||$q THEN 70
            WHEN lower(full_name) LIKE $q||'%' THEN 60
            WHEN lower(full_name) LIKE '%'||$q||'%' THEN 50
            ELSE 40 END AS score
FROM   patients p
WHERE  p.facility_id = app.current_facility()
  AND  (p.emr_id ILIKE '%'||$q OR p.full_name % $q OR p.phone LIKE '%'||$q)
ORDER  BY score DESC, full_name ASC
LIMIT  8;
```

**Hard `LIMIT 8`** — the combobox shows 8 rows. Results are **ranked**, never alphabetical.
Phone matching is on the **salted digest** (`phoneHash`), not plaintext, for the prefix
lookup — see §6.4.

### 7.5 Duplicate detection before create

The Find-and-Create module requires *"confirm existing record before creating a new one."*
Registration must run a similarity check and return candidates for confirmation rather
than silently creating a second record.

| Threshold | Env var | Behaviour |
|---|---|---|
| `≥ 0.94` | `PATIENT_DUPLICATE_STRICT_THRESHOLD` | **Block** — return `409` with the matches; the operator must open the existing record |
| `≥ 0.82` | `PATIENT_DUPLICATE_SIMILARITY_THRESHOLD` | **Warn** — return `200 { candidates, requiresConfirmation: true }`; creation proceeds only with `?confirm=create` |
| `< 0.82` | — | Create normally |

Scored on: normalised name, phone digest, `dateOfBirth`, sex, address. Windowed to
`PATIENT_DUPLICATE_WINDOW_DAYS` (365) on `registeredAt`.

Related: `PATIENT_ID_LOOKUP_BLOCK_AFTER_ATTEMPTS=5` / `LOCKOUT_MINUTES=30` rate-limits
EMR-id probing — an EMR id must not become a patient-identifier oracle.

### 7.6 Money, dates and time

| Concern | Rule |
|---|---|
| **Storage** | `Decimal(18,2)` in Postgres. **Never `float`.** |
| **In code** | `shared/money.ts` — minor-unit `bigint` arithmetic, **half-up rounding**, `scale = BILLING_ROUNDING_SCALE` (2) |
| **On the wire** | JSON **number** (display-ready), not a string — matches the frontend's `formatMoney()` which does `Intl.NumberFormat("en-NG", {style:"currency", currency:"NGN"})` |
| **Currency** | `NGN` from `DEFAULT_CURRENCY`. `facility.currency` overridable |
| **Timezone** | `Africa/Lagos` from `DEFAULT_TIMEZONE`. All storage `timestamptz(6)` |
| **On the wire** | ISO-8601 UTC: `2016-05-04T09:42:00.000Z`. The frontend slices `iso.slice(0,10)` / `.slice(11,16)` for display, so **truncation is safe only if the value is UTC** |
| **Dates only** | `@db.Date` columns serialise `YYYY-MM-DD` (`dateOfBirth`, `lmp`, `edd`) |
| **"Today"** | `GET /api/v1/meta/today` → `{ today, now }` — replaces the 6 hardcoded `"2016-05-04"` literals in `lib/` |
| **Bed charge** | `DailyBedCharge` accrues from `admittedAt`. `BED_CHARGE_PARTIAL_DAY_POLICY=full_day` |

### 7.7 Pagination

Cursor-based **only** (ADR-006). `shared/pagination.ts` produces opaque base64url
cursors; keyset, never offset.

```jsonc
// request
GET /api/v1/lab-requests?limit=50&cursor=eyJpZCI6Ii4uLiJ9&state=Open%20Request
// response
{ "data": [...],
  "meta": { "nextCursor": "eyJpZCI6Ij…", "hasMore": true, "total": 3812 } }
```

| Param | Default | Max |
|---|---|---|
| `limit` | `API_DEFAULT_PAGE_SIZE` (50) | `API_MAX_PAGE_SIZE` (200) |
| `cursor` | — | opaque; invalid cursor → `400` |
| `sort` | endpoint-specific | whitelist only — **never** a raw column name |

`total` is opt-in per endpoint (a count query on a large table is not free). Where omitted
the UI scrolls rather than showing page numbers.

### 7.8 Chart/SOAP progression

The 11 steps (`CLERKING_STEPS` in `lib/types.ts`) are sequential and enforced:

```
1 Chief complaint           7 Diagnosis
2 History of present illness  8 Management plan
3 Past medical history        9 Radiology investigation
4 Drug history               10 Prescription
5 Allergy check              11 Sign & close
6 Examination
```

- `Encounter.currentStep` is **1-indexed**, never `0`.
- Completing step *n* requires step *n* complete (except step 1).
- Step 5 (Allergy check) must surface the patient's **current** allergens (ADR-014) and
  record that they were reviewed — a null review blocks progression.
- Step 10 can raise lab / imaging / pharmacy / procedure orders (§1.5 gap #8's real purpose).
- Step 11 sets `signedOff = true`. **A signed chart is immutable** — corrections are an
  amendment row, never an in-place edit.

### 7.9 Alerts

`src/modules/dashboard` → `GET /api/v1/alerts`. Four branches, exactly as
`lib/alerts.ts` specifies:

| # | Condition | Tone | `href` |
|---|---|---|---|
| 1 | Latest vitals for an admitted patient → EWS ≥ 5 | `warn` (≥7 → `danger`) | `/dashboard/patients/{emrId}?tab=vitals` |
| 2 | Any `clinicalTask.status === "Overdue"` | `warn` | `/dashboard/clinical-tasks` |
| 3 | Any `labRequest.state === "Rejected"` | `danger` | `/dashboard/lab` |
| 4 | Inbound patients > 0 | `info` | `/dashboard/inpatients` |

---

---

## 8. API contract

Base path: `API_BASE_PATH` = `/api/v1`. All endpoints below are **relative to that**.

> **Status:** the read surface is **live and tested** (46 routes). The write surface is
> specified here and tracked as remaining work in §10. §8.1–8.3 are the binding conventions;
> §8.4 is what exists; §8.5 is what must still be built.

### 8.1 Universal conventions

| Concern | Convention |
|---|---|
| **Transport** | JSON only. `Content-Type: application/json` on requests with a body |
| **Encoding** | UTF-8, no BOM. `X-Content-Type-Options: nosniff` |
| **Envelope** | Success: `{ "data": ... }`, or `{ "data": [...], "meta": {...} }` when paginated |
| **Errors** | RFC 9457 `application/problem+json` (§9.4) |
| **Caching** | `Cache-Control: no-store` on every API response — clinical data is never cacheable |
| **Request ID** | `x-request-id` echoed on every response; also written to `audit_logs.request_id` |
| **Auth** | `Authorization: Bearer <accessToken>` (15 min) |
| **CSRF** | Double-submit: `X-CSRF-Token` cookie **and** header on all non-GET |
| **Idempotency** | `Idempotency-Key` header on `POST` — same key returns the stored response |
| **Concurrency** | `If-Match: "<version>"` on `PUT`/`PATCH` → `412 Precondition Failed` on mismatch |
| **Tenant** | Resolved from the JWT's `facilityId`; `X-Facility-Id` honours a switch-facility choice. **Never** from the request body |
| **Time** | ISO-8601 UTC. Dates `YYYY-MM-DD` |
| **Money** | JSON number, 2dp (§7.6) |
| **Null vs omit** | Optional contract fields **omit**; genuinely nullable fields are `null`. Do not mix |
| **IDs** | Business IDs (`EMR/16/05/0001`) for human-facing `id`; UUIDv7 accepted anywhere an id is an input |
| **EMR path segments** | Contain `/` → **must be URL-encoded**. Express 5 delivers the multi-segment wildcard to `req.params` as an **array**; `patientParamsSchema` rejoins it |
| **Versioning** | Path-versioned `/api/v1`. Breaking changes → `/api/v2` |

### 8.2 Query parameters (list endpoints)

| Param | Type | Notes |
|---|---|---|
| `patient` | string | EMR id **or** patient UUID. Present on every clinical list |
| `state` / `status` / `tab` | string | Exact vocabulary value — **case-sensitive**, incl. `"Open Request"` vs `"Open request"` |
| `clinic`, `q`, `billingProfile`, `inbound` | string/bool | Module-specific |
| `limit`, `cursor`, `sort`, `order` | — | §7.7 |

**`?patient=` accepts both forms** (ADR-004): `EMR/16/05/0001` or the UUIDv7. Detected by
`isUuid()`. A UUID that is not a patient in the caller's facility → `404`, never `403`
(403 would confirm existence across tenants).

### 8.3 Response shapes

```ts
// Single resource
{ "data": { "emrId": "EMR/16/05/0001", "firstName": "…", … } }

// List, non-paginated (the frontend's bare mock arrays)
{ "data": [ … ] }

// List, paginated
{ "data": [ … ],
  "meta": { "nextCursor": "eyJpZCI6Ii4uLiJ9", "hasMore": true, "total": 3812 } }
```

> **Which list shape applies matters.** `mock-data.ts` exports some collections as bare
> arrays (`clinics`, `resources`, `wards`, `beds`, `drugBatches`) and others as filtered
> views of larger tables. Bare-array endpoints return plain `{ data }` — **not** `Paginated`.
> Getting this wrong breaks `frontend.map()` on the first render.

### 8.4 Live endpoints (47 routes — tested)

**Unauthenticated**

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/auth/login` | Argon2id verify → access + refresh. Lockout after `LOGIN_MAX_FAILED_ATTEMPTS` |
| `POST` | `/auth/refresh` | Rotate refresh token (single-use; replay revokes the chain) |
| `POST` | `/auth/logout` | Revoke session |
| `POST` | `/auth/switch-facility` | Re-issue access token for another facility |
| `POST` | `/auth/change-password` | Requires current password |
| `GET` | `/auth/me` | Current actor, facility, roles, permissions |
| `GET` | `/auth/sessions` · `DELETE /auth/sessions/:id` | Session management |
| `GET` | `/meta/today` | `{ today, now }` — kills the hardcoded `2016-05-04` |
| `GET` | `/meta/config` · `/meta/limits` | Non-secret public config |

**Health (outside the API base path)** — `GET /healthz` · `GET /readyz` · `GET /metrics` (own port `PORT_METRICS`)

**Authenticated, tenant-scoped**

| Method | Path | Permission | Notes |
|---|---|---|---|
| `GET` | `/patients` | `patients:read` | keyset, newest-registered first |
| `GET` | `/patients/*emrId` | `patients:read` | 4-segment EMR id |
| `GET` | `/patients/search` | `patients:read` | §7.4 ranked hits, `?q=` required, max 8 — registered before the `*emrId` wildcard |
| `GET` | `/appointments` | `appointments:read` | chronological |
| `GET` | `/appointments/loss-follow-ups` | `appointments:read` | `state === "Missed"` |
| `GET` | `/encounters` | `encounters:read` | open-first ordering |
| `GET` | `/clinics` · `/resources` | `directory:read` | bare `{ data }` |
| `GET` | `/medical-history` · `/referral-companies` | `directory:read` | bare `{ data }` |
| `GET` | `/drugs/batches` · `/drugs` | `directory:read` / `pharmacy:read` | co-mounted on `/drugs` |
| `GET` | `/wards` · `/beds` · `/admissions` | `inpatient:read` | `?inbound=`, `?patient=` |
| `GET` | `/beds/occupancy` | `directory:read` | co-mounted with inpatient's `/beds` |
| `GET` | `/vital-readings` · `/clinical-tasks` · `/mar` · `/fluid-balance` · `/special-events` | `nursing:read` | EWS derived on read |
| `GET` | `/lab-requests` | `lab:read` | `"Open Request"` verbatim |
| `GET` | `/imaging-requests` | `imaging:read` | `"Open request"` verbatim |
| `GET` | `/prescriptions` | `pharmacy:read` | |
| `GET` | `/procedures` | `procedures:read` | six relations in one `include` |
| `GET` | `/consumable-requests` | `consumables:read` | |
| `GET` | `/billing?tab=` | `billing:read` | 7-category `BillLine`, 8 tabs |
| `GET` | `/invoices` · `/claims` | `billing:read` | |
| `GET` | `/physiotherapy` · `/antenatal` · `/medical-reports` · `/referrals` | per-module read | |
| `GET` | `/dashboard/summary` | `dashboard:read` | **23 KPIs** (§8.6) |
| `GET` | `/dashboard/nav-counts` | `dashboard:read` | 8 sidebar badge depths |
| `GET` | `/alerts` | `dashboard:read` | 4-branch feed (§7.9) |

### 8.5 Write endpoints (specified — build in §10 Phase 8+)

Grouped so a single agent can own each. All are `POST`/`PATCH`/`PUT`/`DELETE`, all require
`Idempotency-Key`, `If-Match` where noted, an audit row in-transaction, and a legal
transition per §7.3.

**Patients** — `POST /patients` (runs §7.5 duplicate check), `PATCH /patients/:id`,
`POST /patients/:id/allergens` (+ `DELETE`/`retire` per ADR-014), `POST /patients/:id/history`,
`POST /patients/:id/documents`, `POST /patients/:id/consents`, `POST /patients/:id/verify-identity`

**Scheduling** — `POST /appointments` (**double-booking rejected by the `btree_gist`
exclusion constraint**), `PATCH /appointments/:id` (state machine: Unconfirmed→Confirmed/Missed),
`POST /appointments/:id/check-in`, `POST /appointments/:id/cancel`, `POST /resource-bookings`

**Encounters (the big one)** — `POST /encounters`, `POST /encounters/:id/start`,
`PUT /encounters/:id/steps/:n` (**§7.8 SOAP chart**), `POST /encounters/:id/orders` (lab/imaging/rx/procedure),
`POST /encounters/:id/sign`, `POST /encounters/:id/amend`, `POST /encounters/:id/refer`

**Inpatient** — `POST /admissions` (assigns bed, starts `DailyBedCharge`),
`PATCH /admissions/:id/bed`, `POST /admissions/:id/discharge` (`DischargeType`),
`PATCH /beds/:id/status`

**Nursing** — `POST /vital-readings` (**derives EWS on read**), `POST /clinical-tasks/:id/complete`,
`POST /mar/:id/administer` (dose + stock move + bill line, one transaction), `POST /mar/:id/withhold`,
`POST /fluid-balance`, `POST /special-events`

**Laboratory** — `POST /lab-requests`, `POST /lab-requests/:id/specimen`,
`POST /lab-requests/:id/results` (**computes `flag` from reference range**),
`POST /lab-requests/:id/approve`, `POST /lab-requests/:id/reject` (reason required),
`POST /lab-requests/:id/cancel`

**Imaging** — `POST /imaging-requests`, `POST /imaging-requests/:id/capture` (cancellation becomes illegal after this),
`POST /imaging-requests/:id/report`, `POST /imaging-requests/:id/approve|reject`

**Pharmacy** — `POST /prescriptions`, `POST /prescriptions/:id/fill` (**FEFO batch picking, allergy gate**),
`POST /prescriptions/:id/substitute` (reason required), `POST /prescriptions/:id/dispense`,
`POST /drugs/batches/:id/stock-adjust`, `POST /drugs/batches` (receive stock)

**Procedures** — `POST /procedures`, `POST /procedures/:id/start|conclude|cancel`,
`PUT /procedures/:id/checklist` (§1.5 gap #2), `POST /procedures/:id/notes`,
`POST /procedures/:id/consumables`

**Billing** — `POST /billing/charge` (one order → one `BillLine`, `sourceType`/`sourceId`),
`POST /billing/review`, `POST /invoices` (bill-out), `POST /payments`,
`POST /claims` (`Draft→Open→Paid`), `POST /claims/:id/submit`, `POST /write-offs`
(**approval required above `WRITE_OFF_REQUIRES_APPROVAL_ABOVE`**)

**Fees** — `GET|POST /fees`, `PATCH|DELETE /fees/:id` (facility-scoped `FeeItem`
catalogue; billing recomputes charge amounts from the active fee price)

**Online payments** — `POST /payments/gateway/initiate`,
`GET|PUT /payments/gateway/settings` (facility selects one active provider),
`POST /payments/gateway/webhook/:provider` (public, raw-body HMAC verified)

**Unified inventory** — `/inventory/items`, `/inventory/stores`,
`/inventory/suppliers`, `/inventory/stock`, `/inventory/moves`; mutations are
permission-gated and every stock movement appends to the stock ledger.

**Others** — `POST /consumable-requests/:id/fill`, `POST /physiotherapy/sessions`,
`POST /antenatal/bookings`, `POST /antenatal/bookings/:id/visits`,
`POST /medical-reports/:id/approve`, `POST /referrals`, `POST /referrals/import`

**Administration** — `POST /users`, `PATCH /users/:id`, `POST /users/:id/invite`,
`POST /roles`, `PATCH /roles/:id/permissions`, `POST /facilities`, `POST /facilities/:id/members`

### 8.6 `GET /dashboard/summary` — the 23 KPIs

Must map **field-for-field** onto `dashboardCounts()` in `lib/mock-data.ts` so the dashboard
renders unmodified:

```
appointmentsToday  checkedIn  awaitingConfirmation  walkIns
encountersInProgress  awaitingCharting  inbound
beds{ total, occupied, available, cleaning, reserved, percentOccupied }
labOpen  labAwaitingApproval  labRejected
imagingAwaiting
prescriptionsOpen  prescriptionsFilled  allergyAlerts
proceduresStarted
unbilledCount  unbilledTotal
claimsOpen  claimsDraft  claimsOutstanding
tasksDue  tasksOverdue
```

> **23, not the guide's original 22** — `dashboardCounts()` in `lib/` actually returns 23
> top-level keys. The frontend is the contract; do not "correct" it to 22.

### 8.7 `GET /dashboard/nav-counts` — 8 sidebar badges

Exact `getNavCounts()` semantics — note these are **not** all `summary` fields:

| Route | Count |
|---|---|
| `/dashboard/appointments` | appointments **today** |
| `/dashboard/encounters` | `awaitingCharting` |
| `/dashboard/inpatients` | `inbound` |
| `/dashboard/clinical-tasks` | **`tasksOverdue`** (not `tasksDue`) |
| `/dashboard/lab` | `Open Request` **+** `Awaiting approval` **+** `Rejected` |
| `/dashboard/imaging` | `Open request` **+** `Awaiting` |
| `/dashboard/pharmacy` | `prescriptionsOpen` |
| `/dashboard/billing` | `unbilledCount` **+** `claimsDraft` |

**7 routes deliberately have no badge** — `/dashboard/patients`, `/antenatal`,
`/physiotherapy`, `/procedures`, `/consumables`, `/medical-reports`, `/referrals`.
Returning a badge for them would be a bug.

---

---

## 9. Cross-cutting concerns

### 9.1 Authentication & sessions

```
POST /auth/login  →  Argon2id verify
                   →  access token  (JWT, 15 min, `jose`, alg pinned)
                   →  refresh token (opaque, 30 d, STORED ONLY AS SHA-256 HASH)
                   →  refresh cookie (HttpOnly, Secure, SameSite, Path=/api/v1/auth)
```

| Rule | Detail |
|---|---|
| **Hashing** | Argon2id `m=19456` (19 MiB), `t=2`, `p=1`. **No fallback hash exists** — native build failures must be fixed, not worked around |
| **Timing safety** | `fakeVerify()` runs a dummy compare when the user is unknown, so "no such user" and "wrong password" take equal time |
| **Password policy** | min 12 chars, upper+lower+number+symbol, `PASSWORD_REUSE_HISTORY=5` |
| **Rotation** | Refresh token is **single-use**. `rotatedFromId` chains each row to its predecessor; presenting an already-rotated token ⇒ **revoke the whole chain** (theft signal) |
| **Dual timeout** | Idle `SESSION_IDLE_TTL_HOURS=12` from `lastUsedAt`, **and** hard ceiling `SESSION_ABSOLUTE_TTL_HOURS=168` from `createdAt`. Activity never extends the ceiling |
| **Lockout** | `LOGIN_MAX_FAILED_ATTEMPTS=5` in `LOGIN_WINDOW_MINUTES=15` → `LOGIN_LOCKOUT_MINUTES=15` → **429**, not 401 |
| **MFA** | `otpauth` TOTP. Secret encrypted with `MFA_ENCRYPTION_KEY` (AES-256-GCM). `MFA_REQUIRED=false` today — **gap** |
| **Permission fingerprint** | JWT carries a hash of the actor's permission set. Changing a role's permissions **invalidates live sessions immediately** — no waiting for token expiry |
| **Facility switch** | `POST /auth/switch-facility` re-issues the access token; `X-Facility-Id` must then match or → 403 |

> **401 precedes 404.** An unauthenticated request to a non-existent resource returns
> **401**, not 404. Returning 404 first would let an anonymous caller probe which paths exist.

### 9.2 RBAC (ADR-005)

Permission strings are `<module>:<action>` — `lab:approve`, `billing:write_off`,
`patients:read_phi`, `admin:manage_users`. **7 `SYSTEM_ROLES`** are seeded; roles are
*data*, so a hospital can be granted custom bundles.

```ts
satisfies(granted, required)   // exact match OR "lab:*" wildcard OR "*:*"
requirePermission("lab:approve")   // Express middleware
assertPermission(actor, "lab:approve")   // service layer — belt and braces
```

| Layer | Answers |
|---|---|
| **RBAC** (app) | *May this user perform this action?* |
| **RLS** (Postgres) | *Whose data is this?* |

Never conflated. A user with `lab:read` at Facility A must see **only** Facility A's labs —
RBAC grants the verb, RLS constrains the rows.

**Break-glass** (`emergency_override`): requires a reason, writes an audit row, alerts the
compliance officer via the outbox.

### 9.3 Audit (ADR-007)

Written **inside the caller's transaction** — if the business write rolls back, so does the
audit row. Never a separate fire-and-forget write.

```jsonc
{ "sequence": 1041,          // BigInt, monotonic PER FACILITY — stable replay order
  "actorId": "…", "actorEmail": "a.okonkwo@meridian.health",
  "action": "lab.approve",
  "entityType": "lab_requests", "entityId": "…", "businessId": "LAB/16/05/0301",
  "before": {…}, "after": {…}, "diff": { "state": { "from": "Awaiting approval", "to": "Approved" } },
  "requestId": "…", "method": "POST", "path": "/api/v1/lab-requests/…/approve",
  "ipAddress": "…", "userAgent": "…",
  "prevHash": "…", "hash": "…" }
```

- **Hash chain per facility:** `hash = SHA-256(canonicalise(row) + prevHash)`.
- **`UPDATE` and `DELETE` are denied by a Postgres trigger.**
- `scripts/verify-audit-chain.ts` + the nightly `JOBS_AUDIT_CHAIN_CRON` job detect
  `hash_mismatch` / `broken_link` / `sequence_gap` and alert.
- `sanitiseForAudit()` strips secrets and PII digests before hashing.

> ⚠️ **Open question (§12):** there is no retention/purge path. The table grows unbounded,
> and purging *breaks the chain*. Needs a decision before production.

### 9.4 Errors — RFC 9457 `application/problem+json`

```jsonc
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "type": "https://api.meridian.health/problems/state-transition",
  "title": "Conflict",
  "status": 409,
  "detail": "A lab request cannot move from 'Open Request' to 'Approved'.",
  "instance": "/api/v1/lab-requests/LAB/16/05/0301/approve",
  "requestId": "01J…",
  "allowed": ["Specimen taken", "Cancelled"] }
```

| Status | `AppError` | Use |
|---|---|---|
| 400 | `BadRequestError` | Malformed syntax, bad cursor |
| 401 | `UnauthorizedError` | Missing/expired token, bad refresh |
| 403 | `ForbiddenError` | Authenticated but lacks permission **or** RLS denial (`42501`→403) |
| 404 | `NotFoundError` | Authenticated, permitted, not found (or not yours) |
| 409 | `ConflictError` | Illegal state transition, duplicate business ID |
| 412 | `PreconditionFailed` | `If-Match` version mismatch |
| 413 | `PayloadTooLargeError` | Body > `BODY_LIMIT`, upload > `UPLOAD_MAX_BYTES` |
| 422 | `ValidationError` | Zod failure → field-keyed `issues[]` for form binding |
| 429 | `RateLimitError` | Rate limit / lockout, with `Retry-After` |
| 500 | `InternalError` | Unhandled — **never** leak a stack trace or SQL |

Validation issue shape (frontend binds directly to inputs):

```jsonc
{ "status": 422, "title": "Validation failed",
  "issues": [ { "path": ["dateOfBirth"], "code": "invalid_date",
                "message": "Expected a date in YYYY-MM-DD." } ] }
```

### 9.5 Security checklist

- [x] `helmet` — CSP, HSTS (prod), `X-Frame-Options`, `nosniff`, referrer policy
- [x] CORS **allowlist** from `CORS_ORIGINS` — never `origin: true`
- [x] `SameSite` + `HttpOnly` + `Secure` on the refresh cookie
- [x] Double-submit CSRF on all non-GET
- [x] Rate limiting, 4 tiers: global / auth / write / search — actor-keyed when
      authenticated, IP-keyed otherwise, with draft-7 `RateLimit-*` headers
- [x] `Idempotency-Key` prevents double-submit on every `POST`
- [x] Body limit `BODY_LIMIT=2mb`, upload limit `UPLOAD_MAX_BYTES=25MB`
- [x] PII digests (`phoneHash`/`emailHash`) so plaintext is never indexed
- [x] Field-level AES-256-GCM for MFA secrets, version-prefixed, tag length asserted
- [x] Log redaction of `authorization`, `cookie`, `password*`, `token*`, `mfaSecret`,
      `policyNumber`, `phone`, `email`
- [x] SQL injection: Prisma parameterises everything; **no raw `query` with interpolation**
- [ ] **Account lockout → MFA challenge** (`MFA_REQUIRED=false` today)
- [ ] **Password age / forced rotation** (`PASSWORD_FORCE_ROTATION_DAYS=90` unused)
- [ ] **Dependency / secret scanning** in CI
- [ ] **Penetration test** before handling real patient data

### 9.6 Files & attachments

`StorageDriver` interface with two implementations (ADR-009):

| Driver | Config | Use |
|---|---|---|
| `local` | `LOCAL_STORAGE_PATH=./storage` | Development (no Docker → no MinIO container) |
| `s3` | `S3_*` | AWS S3 / Cloudflare R2 / Backblaze B2 / native MinIO |

`Attachment` rows are driver-agnostic: `driver`, `bucket`, `key`, `checksum` (SHA-256),
`sizeBytes`, `mimeType`, `category`, `ownerType`, `ownerId`, `uploadedById`.

Upload path: validate MIME against `UPLOAD_ALLOWED_MIME_TYPES` → enforce
`UPLOAD_MAX_BYTES` → stream to driver → compute checksum → insert row → virus-scan hook
(`VIRUS_SCAN_ENABLED`). Downloads are **short-lived signed URLs**
(`SIGNED_URL_TTL_SECONDS=900`), never public.

`ownerType`/`ownerId` is deliberate polymorphism — a document can hang off a patient, an
imaging request, or a procedure without a join table per owner.

### 9.7 Background jobs — graphile-worker (ADR-008)

Postgres-backed. **No Redis.** Enqueued in the *same transaction* as the business write, so
a job can never be lost or orphaned.

| Job | Schedule | Purpose |
|---|---|---|
| `clinical-task.overdue-sweep` | `JOBS_OVERDUE_TASK_CRON` `* * * * *` | Due → Overdue when past `TASK_OVERDUE_GRACE_MINUTES` |
| `laboratory.tat-breach-sweep` | `JOBS_TAT_SWEEP_CRON` `*/15 * * * *` | Compare age vs `LAB_TAT_*_MINUTES`; escalate criticals |
| `inpatient.bed-charge` | `JOBS_BED_CHARGE_CRON` `5 0 * * *` | Accrue `DailyBedCharge` for open admissions |
| `inventory.expiry-alert` | `JOBS_EXPIRED_BATCH_ALERT_CRON` `0 6 * * *` | Batches within `INVENTORY_EXPIRY_ALERT_DAYS` |
| `audit.chain-verify` | `JOBS_AUDIT_CHAIN_CRON` `0 2 * * *` | Walk the hash chain, alert on break |
| `report.nightly` | `JOBS_NIGHTLY_REPORT_CRON` `0 1 * * *` | Daily operations digest |
| `sequence.integrity` | `JOBS_SEQUENCE_INTEGRITY_CRON` `30 3 * * 0` | Business-ID counter gaps/duplicates |
| `notification.deliver` | event-driven | Outbox → in-app + email |
| `referral.import` | event-driven | `ExternalReferralImport` batches (§1.5 gap #11) |

`FOR UPDATE SKIP LOCKED` claim, idempotent via job keys, `JOBS_MAX_ATTEMPTS=5` with
exponential backoff (`JOBS_BACKOFF_BASE_MS=2000`).

### 9.8 Observability

| Signal | Implementation |
|---|---|
| **Logs** | `pino` JSON, one line per event, `requestId` on every line. `LOG_PRETTY=true` in dev via `pino-pretty`. Redaction list in §9.5 |
| **Metrics** | `prom-client` at `GET /metrics` on its **own port** `PORT_METRICS=9100` (never behind auth, never public). `METRICS_PREFIX=meridian_` |
| **Traces** | OpenTelemetry SDK + auto-instrumentations → OTLP HTTP. Sampled `parentbased_traceidratio` @ `OTEL_TRACES_SAMPLER_ARG` (0.1) |
| **Errors** | Structured `err` + `requestId` in the error handler. Sentry optional (`SENTRY_ENABLED=false`) |
| **Health** | §5.8 — `/healthz` liveness, `/readyz` readiness with per-check detail |

**Key metrics:** `http_server_duration_seconds{method,route,status}`,
`http_server_requests_total{code,route}`, `db_query_duration_seconds`,
`auth_login_attempts_total{outcome}`, `rate_limited_total{tier}`,
`jobs_queue_depth{job_name}`, `ews_alerts_total{band}`, `business_id_allocations_total{series}`.

> **Never label metrics with `patientId`, `emrId`, `facilityId`, `userId` or `email`.**
> Cardinality explodes *and* it is a PHI leak into your monitoring system.

### 9.9 Testing strategy

| Tier | Runner | Scope | Target |
|---|---|---|---|
| **Unit** | `vitest` | Pure domain — EWS, state machines, money, IDs, pagination, status registry | **100% branch** |
| **Service** | `vitest` + fake DB (`src/test-support/fake-db.ts`, 123 KB) | Use-cases, tenant scoping, audit writes | High |
| **HTTP** | `vitest` + **`supertest` over real sockets** | Routing, middleware order, headers, status codes | Every endpoint |
| **Contract** | OpenAPI conformance | Request/response matches the published schema | Every endpoint |
| **Integration** | `TEST_DATABASE_URL` (separate Neon branch) | Real Postgres: RLS, CHECK constraints, exclusion constraint, migrations | Before release |

> **Why supertest drives a real socket, not a handler:** `express.json()`, router
> middleware order, the error path and **header casing** all behave differently when called
> directly. Those differences are exactly what broke first.

**Current gate:** `npm run verify` = lint + typecheck + **813 tests / 48 files** — green.

### 9.10 Deployment (ADR-015 — no containers)

```bash
# Release
npm ci
npm run db:deploy      # prisma migrate deploy  (checked-in SQL, no shadow DB needed)
npm run build          # tsc -p tsconfig.build.json
npm run typecheck && npm run test
pm2 reload ecosystem.config.cjs
```

| Artifact | Purpose |
|---|---|
| `ecosystem.config.cjs` | PM2 process definition. `exec_mode: "fork"`, **one instance** — the rate limiter's budget is per-process memory, and `pm2 reload` already gives graceful drain. `wait_ready: true` pairs with `process.send?.("ready")` in `server.ts` |
| `scripts/backup-db.ps1` | Windows Task Scheduler backup — `pg_dump -Fc -Z6 --no-owner` over `sslmode=require`, password via `PGPASSWORD` (never argv), retention by `BACKUP_RETENTION_DAYS`. PowerShell 5.1-compatible, `-DryRun` supported |
| Secrets | Injected through OS/PM2 environment. dotenv `override: false` ⇒ a real env var always beats `.env` |

**Graceful shutdown:** stop accepting → drain in-flight (up to `SHUTDOWN_DRAIN_MS`) →
close Prisma pool → close job workers → flush telemetry → exit 0. `SIGTERM`/`SIGINT`.
Timeout after `SHUTDOWN_TIMEOUT_MS` → exit 1.

**Zero-downtime constraint:** `prisma migrate deploy` must be **backward-compatible** with
the running code for the duration of a deploy — additive migrations first, destructive
changes in a follow-up release (the expand/contract pattern).

---

---

## 10. Task breakdown

> **Truth source:** `hms-backend/BUILD_STATUS.md` is appended after every task and is the
> live record. This section is the plan; that file is the status. If they disagree,
> **BUILD_STATUS wins** — it reflects what the code actually does.

### 10.0 How to work a task

1. Read the task's **AC** before writing code.
2. Confirm dependencies marked **Dep** are ✅ in `BUILD_STATUS.md`.
3. Implement. Follow §4.2 module layout exactly.
4. Add tests *before* declaring done — no exceptions.
5. Run `npm run verify` (lint + `tsc --noEmit` + vitest). **Must be green.**
6. Append a row to `BUILD_STATUS.md` → Task status table, and a `## <module>` section
   recording wire decisions, divergences and gaps.
7. Never start two tasks that touch the same module concurrently.

**Status vocabulary for this table:** ✅ done · 🔄 in progress · ⬜ not started · ⛔ blocked

---

### Phase 1 — Foundation ✅ complete (1.1–1.4)

| Task | Title | Status | Dep | Acceptance criteria |
|---|---|---|---|---|
| 1.1 | Scaffold project | ✅ | — | `package.json` ESM (`"type":"module"`), `engines >=22`, all §3.8 scripts present, `npm.cmd run lint` executes |
| 1.2 | Config + env validation | ✅ | 1.1 | `env.ts` Zod-validates **all 249 keys**; boot fails on invalid; dotenv precedence §5.4; `redactedConfig()` leaks no secret; `.env` + `.env.example` key-parity |
| 1.3 | Toolchain config | ✅ | 1.1 | `tsconfig` strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` + `NodeNext` + `verbatimModuleSyntax`; `tsconfig.build.json`; `vitest.config.ts`; `eslint.config.js` incl. §4.3 `no-restricted-imports`; `.prettierrc.json`; `.gitignore` |
| 1.4 | Config drift tests | ✅ | 1.2 | 73 tests: key parity, UTF-8/BOM integrity, secret entropy + distinctness, redaction leak-proof, every `superRefine` guard broken individually |

---

### Phase 2 — Data layer ✅ complete (2.1–2.7)

| Task | Title | Status | Dep | Acceptance criteria |
|---|---|---|---|---|
| 2.1 | Prisma schema | ✅ | 1.2 | **71 models / 2,451 lines**; `prisma validate` green; `prisma format` applied; **zero invented columns** (§6.4); `@@map` on every model |
| 2.2 | Prisma client + tenant context | ✅ | 2.1 | One base client, extended; `TENANT_SCOPED` = 55 models; `TenantContextMissing` thrown, never empty; `translatePrismaError`; `directUrl` preferred |
| 2.3 | Transaction boundary | ✅ | 2.2 | `SET LOCAL app.current_facility` per tx; retry on `40001`/`40P01`; **`nextBusinessId`** atomic upsert; nested tx via `AsyncLocalStorage` (**not** a module variable) |
| 2.4 | Outbox | ✅ | 2.3 | `publish` in-transaction; `claim` with `FOR UPDATE SKIP LOCKED`; `EVENT_TYPES` vocabulary |
| 2.5 | Error envelope | ✅ | 1.2 | `AppError` hierarchy per §9.4; `zodIssues` field-keyed; `toAppError` |
| 2.6 | Shared primitives | ✅ | 1.2 | `datetime` (UTC ISO), `money` (minor-unit `bigint`, half-up), `ids` (UUIDv7 + `formatBusinessId`), `pagination` (base64url keyset, **no offset**) |
| 2.7 | Status registry | ✅ | 2.1 | `status-registry.ts` = ★ source of truth; all 36 vocabularies with page citations; `TRANSITIONS`; `checkConstraintSql()`; preserves `"Open Request"` vs `"Open request"` |

---

### Phase 3 — Auth primitives ✅ complete (3.1–3.3)

| Task | Title | Status | Dep | Acceptance criteria |
|---|---|---|---|---|
| 3.1 | Crypto | ✅ | 2.5 | Argon2id; `fakeVerify` timing equalisation; password policy; PII HMAC digests; AES-256-GCM with **pinned IV/tag lengths**, tag length asserted on decrypt |
| 3.2 | Tokens | ✅ | 3.1 | `jose`, alg pinned, `permissionFingerprint` invalidates live sessions on role change |
| 3.3 | RBAC | ✅ | 2.5 | 7 `SYSTEM_ROLES`; `satisfies()` with `module:*` wildcards; `assertPermission`; `rbac-errors` |

---

### Phase 4 — Audit ✅ complete (4.1–4.3)

| Task | Title | Status | Dep | Acceptance criteria |
|---|---|---|---|---|
| 4.1 | Audit hasher | ✅ | 2.5 | `computeAuditHash`, `canonicalise`, `verifyChain` detects `hash_mismatch`/`broken_link`/`sequence_gap` |
| 4.2 | Audit diff | ✅ | 4.1 | Field-level diff; `sanitiseForAudit` strips secrets/PII digests |
| 4.3 | Audit writer | ✅ | 4.1, 4.2 | Row written **inside the caller's tx**; ~90-value `AuditAction`; hash-chained per facility |

---

### Phase 5 — Domain & migrations ⚠️ 5.2 blocked (5.1–5.4)

| Task | Title | Status | Dep | Acceptance criteria |
|---|---|---|---|---|
| 5.1 | EWS port (ADR-013) | ✅ | 2.6 | Ported verbatim; 29 tests; **fixture table generated by running the reference** (`scripts/derive-ews-fixtures.ts`) |
| 5.2 | SQL migrations | ✅ | 2.1, 2.7 | `0001_init` (74 tables / 175 indexes), `0002_status_checks` (37 CHECKs), `0003_tenancy_and_guards`, `0004_app_role`. **All applied to Neon and verified** — `npm run db:verify` green (17 checks) |
| 5.3 | Status CHECK constraints | ✅ | 2.7 | Domain → (table, column) map; `UNCONSTRAINED_DOMAINS` forces a recorded reason; 42 tests incl. **byte-for-byte drift check** against `0002` |
| 5.4 | Offline migration generator | ✅ | 2.1 | `scripts/generate-migrations.ts`; emits without a database (Neon forbids `CREATE DATABASE`); **never touches `0003`** |

**⛔ To unblock 5.2:** fill `DATABASE_URL` / `DIRECT_DATABASE_URL` in `.env`, then
`npm run db:deploy` and execute the full checklist in `prisma/migrations/README.md`.

---

### Phase 6 — HTTP layer ✅ complete (6.1–6.8)

| Task | Title | Status | Dep | Acceptance criteria |
|---|---|---|---|---|
| 6.1 | Request pipeline | ✅ | 2.5 | `app.ts` assembly order; `security`, `request-context`, `request-logger`, `instrumentation`, `globalRateLimit` |
| 6.2 | Auth + tenant middleware | ✅ | 3.2, 3.3 | `authenticate` (JWT + session + permission fingerprint), `tenant`, `require-permission`. **401 precedes 404** |
| 6.3 | Responses + errors | ✅ | 2.5 | `{data, meta?}`; RFC 9457; `Cache-Control: no-store`; `translatePrismaError` incl. RLS `42501` → 403 |
| 6.4 | Validation | ✅ | 2.5 | Zod `query` stripped / `body`+`params` strict; fixed issue order; **fixed Express 5's setter-less `req.query` getter** |
| 6.5 | 404 / 405 | ✅ | 6.1 | `recordRoutes` fed by `router.ts`; sorted `Allow`; `requireJsonBody`; **wildcard matching verified against Express 5, not assumed** |
| 6.6 | Rate limiting | ✅ | 6.1 | 4 tiers; actor/IP keyed; draft-7 headers; `problem+json` 429 |
| 6.7 | Operational routes | ✅ | 6.1 | `/healthz`, `/readyz` (§5.8), `/metrics` on `PORT_METRICS`, `/meta/today` |
| 6.8 | HTTP test suites | ✅ | 6.1–6.7 | 12 files, **389 tests** over real sockets |

---

### Phase 7 — Read surface ✅ complete (7.1–7.16)

Every §1.2 read list is live and tested. **All write verbs remain.**

| Task | Module | Status | Dep | AC (summary) |
|---|---|---|---|---|
| 7.1 | Patients | ✅ | 6.x | `GET /patients`, `/patients/*emrId`; ADR-014 current-allergen filter; 4-segment wildcard rejoined |
| 7.2 | Appointments | ✅ | 7.1 | Keyset chronological; `/loss-follow-ups`; 5-relation `include`; `?patient=` both forms |
| 7.3 | Directory | ✅ | 7.1 | `/clinics` `/resources` `/medical-history` `/referral-companies` `/drugs/batches` `/beds/occupancy` — bare `{data}` |
| 7.4 | Encounters | ✅ | 7.1 | `/encounters`, open-first ordering |
| 7.5 | Inpatient | ✅ | 7.1 | `/wards` `/beds` `/admissions`; occupancy from **open bedded admissions**, not `beds.status` |
| 7.6 | Nursing | ✅ | 7.1 | 5 prefixes; **EWS derived on read**; voided readings excluded; Overdue→Due→Completed rank |
| 7.7 | Laboratory | ✅ | 7.1 | `/lab-requests`; specimen only when recorded *and* attributed; `"Open Request"` verbatim |
| 7.8 | Imaging | ✅ | 7.1 | `/imaging-requests`; `"Open request"` lowercase, **never** the lab's capital R |
| 7.9 | Pharmacy | ✅ | 7.1 | `/prescriptions` + `/drugs` catalogue; `cost`/`outstandingBill` Decimal → number |
| 7.10 | Procedures | ✅ | 7.1 | `/procedures`; 6 relations in one `include`; Started→Open→closed rank |
| 7.11 | Consumables | ✅ | 7.1 | `/consumable-requests`; `quantity`/`batch`/`cancelReason` omit when null |
| 7.12 | Billing | ✅ | 7.1 | `/billing?tab=` (8 tabs), `/invoices`, `/claims`; 7-category `BillLine` |
| 7.13 | Physiotherapy | ✅ | 7.1 | `/physiotherapy` |
| 7.14 | Antenatal | ✅ | 7.1 | `/antenatal`; **no `id` on the wire**; `lmp`/`edd` serialise `YYYY-MM-DD` |
| 7.15 | Medical reports | ✅ | 7.1 | `/medical-reports`; `referralCompany` from relation, `referrals` free text separate |
| 7.16 | Referrals | ✅ | 7.1 | `/referrals`; no `?patient=` (contract exposes none) |

---

### Phase 8 — Dashboard & meta ✅ complete (8.x)

| Task | Title | Status | Dep | AC |
|---|---|---|---|---|
| 8.x | Dashboard + alerts | ✅ | 7.x | `/dashboard/summary` (**23 KPIs**, §8.6), `/dashboard/nav-counts` (8 badges, §8.7), `/alerts` (4 branches, §7.9). 28 tests |

---

### Phase 9 — Identity & deployment 🔄 9.x in progress

| Task | Title | Status | Dep | AC |
|---|---|---|---|---|
| 9.1 | Auth service | ✅ | 3.x, 6.x | login / refresh / logout / me / sessions / switch-facility / change-password; 56 tests; lockout → **429**; refresh waives JSON-body rule |
| 9.2 | Admin module (users, roles, facilities) | ⬜ | 9.1 | §8.5 Administration group |
| 9.3 | Seed / fixtures | ⬜ | 5.2 | §Appendix B |
| 9.4 | Verify migrations on Neon | ✅ | 5.2 | Full `prisma/migrations/README.md` checklist — all 17 checks green (`npm run db:verify`) on the applied 0001–0004 |
| 9.5 | Live `/readyz` probe + RLS isolation test | ✅ | 9.4 | §6.10 both directions — resolver raises and cross-tenant isolation run as `hms_app`; also proves 0004's grants |
| 9.6 | Audit-chain job end-to-end | ⬜ | 4.x | `scripts/verify-audit-chain.ts` alerts on a break |
| 9.7 | Backups on Windows Task Scheduler | ⬜ | 9.4 | `scripts/backup-db.ps1` runs + retention prunes |
| 9.8 | PM2 release rehearsal | ⬜ | 9.4 | `db:deploy` → `build` → `pm2 reload` with graceful drain |

---

### Phase 10 — Write paths ⬜ not started (the bulk of remaining work)

> **This is the largest remaining phase.** Every module currently has `*:write` / `*:approve`
> permissions **declared but guarding nothing**. Start here after Phase 9.
>
> **Universal requirements for every write task** (do not repeat per-task):
> `Idempotency-Key` on POST · `If-Match` version check where the aggregate is mutable ·
> legal transition per §7.3 or `409` with `allowed[]` · audit row **in the same transaction** ·
> outbox event where a side effect exists · permission checked in middleware **and** service ·
> tests covering happy path + illegal transition + missing permission + cross-tenant 404.

**Dependency-ordered. Tasks in the same row are parallelisable across different agents.**

| Task | Title | Dep | Acceptance criteria |
|---|---|---|---|
| **10.1** | Patients CRUD | 7.1, 9.1 | `POST /patients` runs §7.5 duplicate check (block ≥0.94, warn ≥0.82, `?confirm=create` to force) · `PATCH /patients/:id` with `If-Match` · identity verify flag |
| **10.2** | Allergens + medical history (ADR-014) | 10.1 | Effective-dated rows; `effectiveFrom/effectiveTo/retiredAt/retiredBy/retireReason`; current-read query; **no in-place update of a clinical allergy**; audit row per change |
| **10.3** | Scheduling writes | 7.2, 10.1 | `POST /appointments` → **double-booking rejected by the `btree_gist` exclusion constraint**, back-to-back legal · `PATCH` state machine `Unconfirmed→Confirmed/Missed` · check-in · cancel · `POST /resource-bookings` |
| **10.4** | Encounter start + SOAP chart **(biggest task)** | 7.4, 10.1 | `POST /encounters` · `POST /:id/start` · `PUT /:id/steps/:n` per §7.8 — sequential enforcement, `stepNumber` 1-indexed, **step 5 requires allergen review recorded**, step 10 opens orders, step 11 sets `signedOff` and makes the chart **immutable** |
| **10.5** | Orders from the chart | 10.4, 10.7, 10.8, 10.9, 10.11 | One `POST /:id/orders` raising a lab / imaging / prescription / procedure request **with its `BillLine` in the same transaction** |
| **10.6** | Admission & discharge | 7.5, 10.1 | `POST /admissions` assigns a bed (→ `Bed.status` Occupied) and starts `DailyBedCharge` · `PATCH /:id/bed` · `POST /:id/discharge` with `DischargeType` (Normal / Refer / Deceased) frees the bed → `Cleaning` · inbound/derived flags match `idx_admissions_inbound` |
| **10.7** | Laboratory writes | 7.7, 10.1 | `POST /lab-requests` · specimen (compulsory — `Open Request → Received` is illegal) · `POST /:id/results` **computes `flag` from the reference range** · approve / reject (**reason required**) / cancel; all per §7.3 |
| **10.8** | Imaging writes | 7.8, 10.1 | capture (**cancellation becomes illegal after this**) · report + attachments · approve / reject |
| **10.9** | Pharmacy writes | 7.9, 10.10 | `POST /prescriptions` · **fill: allergy gate + FEFO batch pick + stock decrement + bill line** · substitute (**reason required**, `SUBSTITUTION_REASON_REQUIRED`) · dispense · respects `INVENTORY_ALLOW_NEGATIVE_STOCK` |
| **10.10** | Inventory & stock ledger | 7.9 | Unified `/inventory` catalogues for items, stores and suppliers · `/inventory/stock` and `/inventory/moves` · every movement updates the on-hand balance and appends an immutable ledger row · keep pharmacy `DrugBatch` FEFO and expiry handling |
| **10.11** | Procedures writes | 7.10, 10.1 | start / conclude / cancel · `PUT /:id/checklist` (**§1.5 gap #2**) · notes (Pre/Findings/Post) · consumables → stock + bill line · bill-now vs bill-later |
| **10.12** | Billing engine **(highest risk)** | 10.7, 10.8, 10.9, 10.11, 10.6 | `FeeItem` catalog and clinic fee breakdown at `/fees`, used by billing prices · `POST /billing/charge` — one order → **one** `BillLine` via `sourceType`/`sourceId`, amount recomputed · `POST /invoices` bill-out · `POST /payments` + allocations · Paystack/Moniepoint initiate + signed webhook with facility-selected gateway · `POST /claims` `Draft→Open→Paid` · **`POST /write-offs` requires approval above `WRITE_OFF_REQUIRES_APPROVAL_ABOVE`, reason always required** |
| **10.13** | Nursing writes | 7.6, 10.6 | `POST /vital-readings` (**EWS derived, never stored**) · task complete · **`POST /mar/:id/administer` — dose + stock move + bill line in ONE transaction** · withhold · fluid balance · special events |
| **10.14** | Consumables writes | 7.11, 10.10 | fill → stock move + batch · cancel with reason · `onCombo` handling |
| **10.15** | Physiotherapy / antenatal / medical reports | 7.13–7.15, 10.1 | physio session record + package decrement · antenatal booking + visits + outcome · medical-report approve / note / release |
| **10.16** | Referrals + external import | 7.16 | `POST /referrals` · `POST /referrals/import` (§1.5 gap #11) — `ExternalReferralImport` batches, `REFERRAL_IMPORT_MAX_BATCH=500`, idempotent via webhook signature |
| **10.17** | Documents & attachments | — | §9.6 upload → driver → checksum → `Attachment` row → scan hook; signed-URL download; MIME + size enforcement |
| **10.18** | Patient summary (14 tabs) | 10.x | `GET /patients/:emrId/summary` composed per §1.4 — one round trip per tab group |

---

### Phase 11 — Platform completion ⬜

| Task | Title | Dep | Acceptance criteria |
|---|---|---|---|
| **11.1** | Admin module | 9.1 | `POST/PATCH /users`, invite, `POST/PATCH /roles` + permissions, `POST /facilities`, members; break-glass with reason |
| **11.2** | Job workers | 2.4 | All 9 jobs in §9.7 registered and scheduled; idempotent; retry/backoff; failures alert |
| **11.3** | Notifications | 11.2 | Outbox → in-app + email; `MAIL_DRIVER=console` in dev; digest mode; EWS escalation |
| **11.4** | Storage driver | 10.17 | `local` + `s3` behind `StorageDriver`; signed URLs; checksum verification |
| **11.5** | OpenAPI 3.1 + docs | 6.x, 8.x | Generated from Zod at `/api/docs`; every live endpoint present; example values from Appendix A |
| **11.6** | Password reset / invitation flow | 9.1 | `VerificationToken` single-use, hashed, TTL'd; email via 11.3 |
| **11.7** | MFA (TOTP) | 9.1 | Enrol, challenge, `MFA_ENCRYPTION_KEY` storage; wire `MFA_REQUIRED` |
| **11.8** | Audit purge decision | — | **§12 open question.** Either archive-and-rewrite with a documented chain cut, or explicitly defer with a size alert |

---

### Phase 12 — Verification & release ⬜

| Task | Title | Dep | Acceptance criteria |
|---|---|---|---|
| **12.1** | Integration suite on a real DB | 9.4 | `TEST_DATABASE_URL` (separate branch); §6.10 checklist; RLS both directions; CHECK constraints live; exclusion constraint live |
| **12.2** | Migration rehearsal | 12.1 | `db:generate` → `db:deploy` on a clean branch → data round-trip |
| **12.3** | Seed data | 9.4 | Appendix B — must reproduce the dashboard's KPIs |
| **12.4** | Contract tests | 11.5 | Response conforms to published OpenAPI for every endpoint |
| **12.5** | Load & soak | 12.1 | p95 latency targets on `/dashboard/summary`, `/patients`, `/lab-requests`; connection-pool behaviour under Neon |
| **12.6** | Security hardening | 12.1 | §9.5 checklist complete; dependency + secret scan; no `raw` query interpolation |
| **12.7** | Backup + restore drill | 9.7 | **Restore from backup and verify** — a backup you have not restored is not a backup |
| **12.8** | Release runbook | all | §9.10 documented; rollback procedure; expand/contract migration policy |

---

### Phase 13 — Frontend integration ⬜ (frontend repo)

| Task | Title | AC |
|---|---|---|
| **13.1** | API client | `lib/api.ts` — base URL from `NEXT_PUBLIC_API_URL`, attaches Bearer, refresh-once-on-401, `x-request-id` capture, typed errors |
| **13.2** | Replace `mock-data.ts` | Swap the 58 named exports for fetch calls **without touching any page** — the module's own header promises this |
| **13.3** | Wire `next.config.ts` | Add `NEXT_PUBLIC_API_URL`; optionally `rewrites()` to proxy `/api/*` and avoid CORS in dev |
| **13.4** | Auth screens | Real `POST /auth/login`, cookie refresh, route protection via `middleware.ts` |
| **13.5** | Forms → mutations | Every inert `<button type="button">` becomes a real mutation with optimistic UI + `If-Match` |
| **13.6** | Loading / error / empty states | `loading.tsx`, `error.tsx`, `not-found.tsx`; none exist today |

---

---

## 11. Definition of Done

A task is **done** only when every box below is checked. "It compiles" is not done.

### 11.1 The gate

```bash
npm run verify        # = lint (--max-warnings 0) + tsc --noEmit + vitest
```

**Currently: green — 0 lint errors, clean typecheck, 813/813 tests.**

### 11.2 Per-task checklist

- [ ] **AC met** — every acceptance criterion in §10 for this task
- [ ] **Tests written** — happy path, illegal transition, missing permission, cross-tenant 404, bad input
- [ ] **`npm run verify` green** — not just your file; the whole suite
- [ ] **No invented vocabulary** — every status string traced to `status-registry.ts`
- [ ] **Tenant-scoped** — every query carries `facilityId`; no raw `findMany` bypassing the extension
- [ ] **Audit row in-transaction** for every state change
- [ ] **`If-Match`** on every mutable aggregate update
- [ ] **Idempotency** on every `POST`
- [ ] **No secrets in logs**, no `console.log`, no commented-out code
- [ ] **No raw SQL with string interpolation** — Prisma `$queryRawUnsafe` is a review failure
- [ ] **Money** via `shared/money.ts`, never `parseFloat`/`toFixed`/`Math.round`
- [ ] **Timestamps** UTC ISO-8601; never `toISOString().slice()` for business logic
- [ ] **BUILD_STATUS.md appended** — table row + a `## <module>` section recording wire
      decisions, deliberate divergences, and gaps deferred to a later task
- [ ] **Open questions filed** in `BUILD_STATUS.md` → *Unresolved* rather than silently guessed

### 11.3 Per-module checklist

- [ ] `schemas.ts` Zod request + response, typed and exported
- [ ] `domain/` has **zero** imports from Express or Prisma (ADR-011)
- [ ] Router mounted in `http/router.ts` with its own permission
- [ ] Repository is the only file importing `@prisma/client`
- [ ] Public surface limited to `*.module.ts` (§4.3) and enforced by ESLint
- [ ] `?patient=` accepts **both** EMR id and UUID
- [ ] Wire `id` is the business ID where the frontend expects one (§1.6)
- [ ] Optional contract fields **omit**, never `null`
- [ ] List shape correct: `{data}` vs `{data, meta}` (§8.3)

### 11.4 Release checklist

- [ ] Migrations applied and §6.10 checklist passes
- [ ] RLS verified **both directions** (no leakage, no empty-for-missing-tenant)
- [ ] Seed loads and reproduces the dashboard KPIs (Appendix B)
- [ ] OpenAPI published at `/api/docs` and contract tests pass
- [ ] `/readyz` green with all four checks
- [ ] Backups running **and a restore has been tested**
- [ ] PM2 rehearsal: deploy → drain → reload
- [ ] §9.5 security checklist: every `[ ]` either `[x]` or an accepted, documented risk

---

## 12. Risks & open questions

### 12.1 Risks

| # | Risk | Sev | Mitigation |
|---|---|---|---|
| R1 | ~~**Migration `0003` never applied**~~ → **Resolved.** 0001–0004 applied to Neon and `npm run db:verify` exits 0 (17 checks). What verification found: the connecting role carries `BYPASSRLS` (Neon-specific), which outranks `FORCE ROW LEVEL SECURITY` — all 61 policies were inert until `0004_app_role` created `hms_app` and `withTenantTransaction` began dropping to it via `SET LOCAL ROLE`. See §6.2 ADR-002 appendix | **Resolved** | None — but see §12.2 Q7 for the still-open test-branch gap |
| R2 | **No credentials** — originally blocking `db:deploy`, `/readyz`, integration tests, seed and backups. Neon URLs are now live; seed (`SEED_ADMIN_PASSWORD`, `SEED_DEMO_PASSWORD`) and `PGPASSWORD` for backups still read `CHANGE_ME` | **High** | Fill the remaining `CHANGE_ME` values in `.env`. Unblocks 9.3 seed, 9.7 backups, 12.1 |
| R3 | **Write paths entirely absent** — 100% of `*:write` / `*:approve` permissions guard nothing. The system is a read-only shell | **High** | Phase 10. Size it realistically: this is the majority of remaining work |
| R4 | **Audit log grows unbounded** and purging breaks the hash chain | **Medium** | §12.2 open question — needs a decision before production |
| R5 | **No OpenAPI yet** — frontend integration (Phase 13) has no published contract to code against | **Medium** | 11.5. §8.4 is the interim contract and is accurate today |
| R6 | **Guide version pins that do not exist** — `graphile-worker@^0.28.0`, `@scalar/express-api-reference@^1.25.0`, `@opentelemetry/exporter-metrics-prometheus` (withdrawn) | **Resolved** | Substitutions recorded in `BUILD_STATUS.md` → *Deviations*. `prom-client` serves `/metrics` instead |
| R7 | **Node 24 vs guide's Node 22** | **Low** | `engines` widened to `>=22`. Re-verify on the target host |
| R8 | **No git repo** — no commits, no history, no rollback. The `Commit` column in BUILD_STATUS stays `—` | **Medium** | **`git init` immediately.** This is the single highest-value, lowest-cost action available |
| R9 | **Native builds** (`argon2`, Prisma engines) need MSVC build tools | **Medium** | §5.9. No fallback hash is acceptable in a medical system |
| R10 | **Double-booking protection depends on generated DDL + an unapplied constraint** | **Resolved** | `btree_gist` is applied and `db:verify`'s exclusion-constraint probe is green. `10.3` still needs its own `409`-vs-constraint tests at the router layer |
| R11 | **`steps/:n` chart immutability** — a signed chart that can be edited in place is a clinical-safety and legal failure | **High** | 10.4: `signedOff` blocks `PUT`; corrections are amendment rows only. Test explicitly |
| R12 | **Frontend still has no network layer** — until Phase 13, nothing validates the contract end-to-end | **Medium** | 13.2 replaces the 58 named exports with fetch; do it early to surface contract drift |

### 12.2 Open questions — need a decision

| # | Question | Options | Recommendation |
|---|---|---|---|
| **Q1** | **Audit retention/purge.** `audit_logs` is append-only (trigger rejects `UPDATE`/`DELETE`) but has no retention window, so it grows forever. Purging breaks `verifyChain`'s `previousHash` links from the cut point onward | (a) Archive to cold storage + write a signed "chain epoch" anchor at the cut, so `verifyChain` verifies *within* an epoch. (b) Keep forever, alert on size. (c) Partition by month, drop whole partitions and start a new chain | **(a)** for healthcare — regulators want long retention but you still need bounded growth. If undecided, do **(b)** and set a size alert: unbounded growth is a cost problem, data loss is not recoverable |
| **Q2** | ~~**Neon credentials**~~ → **Resolved.** URLs live in `.env`; 0001–0004 applied | — | Was decided **(a)** |
| **Q3** | **Frontend repo ownership** — Phase 13 touches `hms-frontend`, which is outside `hms-backend` | (a) Same agent continues. (b) Separate agent/session given this guide | **(b)** — Phase 13 needs `AGENTS.md`'s Next.js rules *and* this guide |
| **Q4** | **Seed date.** The frontend hardcodes `TODAY = "2016-05-04"` in 6 places; `SEED_ID_DATE=2016-05-04` reproduces the IDs `EMR/16/05/…` | (a) Seed with 2016 dates so IDs and `lib/` agree. (b) Seed with today's date and fix the frontend separately | **(a)** for now — matches Appendix B and makes the dashboard render correctly on day one. Track the frontend fix under 13.2 |
| **Q5** | **MFA required?** `MFA_REQUIRED=false`; clinical + financial data argues for yes | (a) Off until Phase 11.7 is built. (b) Required for `admin:*` / `billing:*` roles at launch | **(b)** for privileged roles, (a) for general clinical staff |
| **Q6** | **`BillLine` has no business-id series** (§1.6 registers none) and `/invoices` serves raw Prisma rows because the frontend defines no invoice type | (a) Register `INV/YY/MM/NNNN` + `UBL/…` series. (b) Keep UUIDs | **(a)** — printed invoices and phone conversations need a human-readable number |
| **Q7** | **Test database branch.** `TEST_DATABASE_URL` must reach a *different Neon branch*: a branch is identified by its endpoint id, so `ep-xxx-pooler` and `ep-xxx` are the same branch through different routes, and pointing tests at it would wipe development data once integration suites run (12.1). This cannot be created from inside the database — Neon's API/console only | (a) Create a scratch branch (`hms-test`) in the Neon console and paste its pooled connection string into `TEST_DATABASE_URL`. (b) Keep the placeholder | **(a)** before 12.1. Until then the key stays a placeholder (`ep-yyyyyy.REGION`), which is fail-safe: nothing can accidentally connect. `env.test.ts` enforces "not the dev branch" and would go red the moment the dev URL is pasted in |

---

## Appendix A — Status vocabulary reference

Transcribed from `hms-frontend/lib/types.ts` + `components/ui/badge.tsx`.
**Exact strings, exact casing.** These are wire format.

### A.1 Pipelines with a casing trap

```ts
LAB_STATES     = ["Open Request","Specimen taken","Received","Result filled",
                  "Awaiting approval","Approved","Rejected","Cancelled"]     // capital R
IMAGING_STATES = ["Open request","Captured","Awaiting","Approved","Rejected"] // lowercase r
```

### A.2 All vocabularies

| Vocabulary | Values |
|---|---|
| `APPOINTMENT_TYPES` | `Regular visit` · `Follow up visit` · `Investigation review` |
| `APPOINTMENT_STATES` | `Confirmed` · `Unconfirmed` · `Missed` |
| `ENCOUNTER_STATES` | `Scheduled` · `Checked in` · `In progress` · `Completed` · `Cancelled` |
| `CLERKING_STEPS` | Chief complaint · History of presenting illness · Past medical history · Drug history · Allergy check · Examination · Diagnosis · Management plan · Radiology investigation · Prescription · Sign & close |
| `BED_STATUSES` | `Occupied` · `Available` · `Cleaning` · `Reserved` |
| `DISCHARGE_TYPES` | `Normal discharge` · `Refer to another facility` · `Deceased` |
| `REFERRAL_SCOPES` | `Within this Facility` · `To Another Facility` |
| `LAB_ORDERED_VIA` | `Laboratory module` · `Chart/SOAP` · `Patient profile` |
| `IMAGING_ORDERED_VIA` | `Imaging module` · `Chart/SOAP` · `Patient profile` |
| `PROCEDURE_ORDERED_VIA` | `Procedure module` · `Patient profile` |
| `PRESCRIPTION_WRITTEN_VIA` | `Encounter Chart/SOAP` · `Patient regimen tab` · `Pharmacy module` |
| `LAB_PRIORITIES` / `PRIORITIES` | `Routine` · `Urgent` · `STAT` |
| `LAB_RESULT_FLAGS` | `Abnormal High` · `Abnormal Low` · `Normal` |
| `PRESCRIPTION_STATES` | `Open` · `Filled` · `Completed` · `Substituted` · `Cancelled` |
| `PRESCRIPTION_ORIGINS` | `Internal` · `External` |
| `PROCEDURE_STATUSES` | `Open` · `Started` · `Concluded` · `Cancelled` |
| `PROCEDURE_NOTE_TYPES` | `Pre-procedure` · `Findings` · `Post-procedure` |
| `CONSUMABLE_STATES` | `Open` · `Filled` · `Completed` · `Cancelled` |
| `CLAIM_STATES` | `Draft` · `Open` · `Paid` · `Cancelled` |
| `BILLING_CATEGORIES` | `Lab` · `Procedure` · `Radiology` · `Drug` · `Consumable` · `Nursing` · `Misc` |
| `BILLING_TABS` | `Unbilled` · `To be reviewed` · `Insurance Bills` · `Invoice/Claims` · `Holding Account` · `PA Codes` · `Quotation` · `Packages` |
| `BILLING_CHOICES` | `Bill Now` · `Bill Later` |
| `BILLING_PROFILES` | `Private` · `Insurance` |
| `MEDICAL_REPORT_STATES` | `Open` · `Approved` · `Cancelled` |
| `CLINICAL_TASK_STATUSES` | `Due` · `Overdue` · `Completed` |
| `CLINICAL_TASK_CATEGORIES` | `Temperature` · `Blood pressure` · `Pulse` · `Respiratory rate` · `Oxygen saturation` · `Weight` · `Fluid balance` · `Medication` |
| `MAR_STATUSES` | `Due` · `Administered` · `Not administered` |
| `MEDICAL_HISTORY_STATUSES` | `Active` · `Chronic` · `Resolved` |
| `FLUID_DIRECTIONS` | `Input` · `Output` |
| `AVPU_VALUES` | `A` · `V` · `P` · `U` |
| `RESOURCE_KINDS` | `Location` · `Device` |
| `SEX_VALUES` | `Male` · `Female` |
| `ALLERGEN_CATEGORIES` | `Drug` · `Food` · `Environmental` · `Other` |
| `ALLERGEN_SEVERITIES` | `Mild` · `Moderate` · `Severe` |
| `EWS_LABELS` | `Low risk` · `Medium risk` · `High risk` · `Clinical emergency` |
| `ANTENATAL_REASONS` | `Routine` · `Complication` |
| `LMP_SOURCES` | `Patient` · `Scan` · `Unknown` |
| `USER_STATUSES` | `Pending` · `Active` · `Suspended` · `Disabled` |

### A.3 Badge tones (`components/ui/badge.tsx`)

`neutral` · `brand` · `info` · `warn` · `danger` · `success` — one `STATUS_TONES` map, one
place. The backend does not send tones; **the client looks up the status string.** That is
another reason the strings must match exactly — an unrecognised value renders `neutral`.

---

## Appendix B — Seed data plan

`npm run db:seed` → `prisma/seed.ts`. Idempotent (safe to re-run).

### B.1 Source

`hms-frontend/lib/mock-data.ts` is the dataset. Reproduce it faithfully — **12 patients**,
4 clinics, 16 beds across 4 wards, 8 resources, the 7 consultants, the 4 insurers.

### B.2 ID and date determinism

`SEED_ID_DATE=2016-05-04` (Q4). Counters are seeded so that the first records render the
**exact IDs from the mock data**:

| Series | First value | Example |
|---|---|---|
| patient | 1 | `EMR/16/05/0001` |
| appointment | 101 | `APT/16/05/0101` |
| encounter | 41 | `ENC/16/05/0041` |
| admission | 201 | `ADM/16/05/0201` |
| lab_request | 301 | `LAB/16/05/0301` |
| prescription | 401 | `RX/16/05/0401` |
| claim | 501 | `CLM/16/05/0501` |
| medical_report | 601 | `MR/16/05/0601` |
| consumable | 701 | `NDC/16/05/0701` |
| physiotherapy | 1 | `PT/16/05/0001` |
| procedure | 112 | `RQ16/05/0112` |
| imaging_request | 3 (day `04`) | `SC16/05/04/0003` |

Bed labels: `MW-01…06`, `SW-01…04`, `MWT-01…04`, `HDU-01…02`.

### B.3 Accounts

| Role | Email (`SEED_*`) | Password |
|---|---|---|
| Super admin | `SEED_ADMIN_EMAIL` | `SEED_ADMIN_PASSWORD` |
| Consultant (GOPD) | `SEED_DOCTOR_EMAIL` | `SEED_DEMO_PASSWORD` |
| Nurse | `SEED_NURSE_EMAIL` | `SEED_DEMO_PASSWORD` |
| Lab scientist | `SEED_LAB_EMAIL` | `SEED_DEMO_PASSWORD` |
| Pharmacist | `SEED_PHARMACIST_EMAIL` | `SEED_DEMO_PASSWORD` |
| Billing officer | `SEED_BILLING_EMAIL` | `SEED_DEMO_PASSWORD` |

**Every seeded account must have `UserStatus = Pending` or a forced change on first login**
when `NODE_ENV=production`, and `SEED_DEMO_DATA=false` must skip all demo rows.

### B.4 Acceptance for seed

Load the dashboard and confirm **`GET /api/v1/dashboard/summary` reproduces the mock
`dashboardCounts()` values** — same 23 numbers. That single test proves patients,
appointments, encounters, beds, labs, imaging, prescriptions, procedures, billing, claims
and clinical tasks all seeded consistently.

---

## Appendix C — Frontend migration plan

The frontend's own module header makes this contractually safe:

> *"Swap this module for API calls — nothing in the UI imports these arrays directly,
> only the named exports below."*

### C.1 Steps (frontend repo, own agent session — Q3)

1. **Add `NEXT_PUBLIC_API_URL`** and wire `next.config.ts` (currently empty).
2. **`lib/api.ts`** — base URL, `Authorization: Bearer`, refresh-once-on-401 with a request
   queue, capture `x-request-id`, map RFC 9457 problems to typed errors.
3. **Swap `lib/mock-data.ts`** — keep every named export as a thin async wrapper.
   **No page or component changes.** If a page breaks, the contract drifted: fix the backend.
4. **Replace `TODAY`/`NOW`** — the 6 hardcoded `"2016-05-04"` literals move to
   `GET /api/v1/meta/today`.
5. **Auth** — real `POST /auth/login`, httpOnly refresh cookie, `middleware.ts` route
   protection (`/dashboard/*` is public today).
6. **Mutations** — every inert `<button type="button">` becomes a mutation with optimistic
   UI and `If-Match`.
7. **States** — add `loading.tsx`, `error.tsx`, `not-found.tsx`. None exist.

### C.2 Backend changes the frontend will need

| Change | Why |
|---|---|
| ~~`PatientRef` search moves server-side~~ ✅ | **Done (BUILD_STATUS.md, "The patients module").** The 8-result ranked combobox (§7.4) now queries `GET /api/v1/patients/search?q=`, not a client array — ladder reproduced server-side, `?q=` required, max 8 hits. |
| `NEXT_PUBLIC_API_URL` in `next.config.ts` | Currently no env plumbing |
| Error handling UI | Today every failure path renders the empty state, because nothing can fail |

### C.3 Contract drift protocol

When frontend and backend disagree:

1. **`lib/types.ts` + `mock-data.ts` win.** They were derived from the 17 PDF manuals.
2. If the frontend is wrong, the frontend is fixed — the backend does not silently
   invent a field (see `BUILD_STATUS.md` → *Schema corrections — invented columns removed*,
   where 7 guessed columns were removed rather than kept).
3. Record the divergence in `BUILD_STATUS.md`, not only in code comments.
4. Add a contract test so it cannot recur.

---

**End of guide.** Live status: `hms-backend/BUILD_STATUS.md`.
