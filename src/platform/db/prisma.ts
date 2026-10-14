/**
 * Prisma client — singleton plus the tenant-scoping extension (ADR-002 layer 1).
 *
 * Every model in this schema carries `facilityId` and `facilityId` leads every
 * index, so injecting it into the `where` clause costs nothing at the index level.
 *
 * The extension is what makes tenancy impossible to forget: a repository that
 * writes `where: { emrId }` still gets `AND facilityId = <tenant>`.
 *
 * Exactly one `PrismaClient` exists per process, so the pool is not doubled. The
 * log handlers must be attached to that base instance *before* `$extends`: the
 * extended client's type deliberately omits `$on`.
 */
import { Prisma, PrismaClient as PrismaClientCtor } from "@prisma/client";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TenantContextMissingError,
  ValidationError,
} from "../errors/index.js";
import { getContext, requireFacilityId } from "./request-context.js";

/** Models the extension scopes. Every one has `facilityId`. */
const TENANT_SCOPED = new Set([
  "Patient",
  "Allergen",
  "MedicalHistoryEntry",
  "InsurancePolicy",
  "PatientConsent",
  "Appointment",
  "Encounter",
  "EncounterStep",
  "Diagnosis",
  "Admission",
  "DailyBedCharge",
  "VitalReading",
  "ClinicalTask",
  "MarEntry",
  "FluidEntry",
  "SpecialEvent",
  "LabTest",
  "LabPanel",
  "LabRequest",
  "LabPanelRequest",
  "LabResult",
  "ImagingInvestigation",
  "ImagingRequest",
  "Drug",
  "DrugBatch",
  "DrugStockMove",
  "Prescription",
  "PrescriptionLine",
  "ProcedureType",
  "ProcedureRequest",
  "ProcedureResource",
  "ProcedureConsumable",
  "ProcedureMedication",
  "ProcedureNote",
  "ProcedureChecklistItem",
  "ConsumableRequest",
  "BillLine",
  "Invoice",
  "Payment",
  "PaymentTransaction",
  "PaymentAllocation",
  "Claim",
  "WriteOff",
  "FeeItem",
  "InventoryItem",
  "InventoryStore",
  "InventorySupplier",
  "InventoryStockMove",
  "InventoryStockLevel",
  "PhysiotherapySession",
  "AntenatalEnrollment",
  "MedicalReport",
  "MedicalReportNote",
  "ReferralCompany",
  "Referral",
  "ExternalReferralImport",
  "ReferralImportBatch",
  "Attachment",
  "Clinic",
  "Resource",
  "ResourceBooking",
  "Ward",
  "Bed",
  // Admin module reference data.
  "Department",
  "UserCategory",
]);

/** Read operations that need the filter injected. */
const READ_OPERATIONS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "count",
  "aggregate",
  "groupBy",
]);

/** Write operations that need the value injected. */
const WRITE_OPERATIONS = new Set(["create", "createMany", "createManyAndReturn", "upsert"]);

/** Operations that carry a `where` clause the extension may extend. */
const WHERE_OPERATIONS = new Set([...READ_OPERATIONS, "updateMany", "deleteMany", "update", "delete"]);

function mergeTenantWhere(
  existing: Record<string, unknown> | undefined,
  facilityId: string,
): Record<string, unknown> {
  return { ...(existing ?? {}), facilityId };
}

/** Narrows an untyped Prisma payload to a record, or `undefined`. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Some `findUnique` calls must remain unique across the tenant, so scoping by a
 * composite is impossible. Those are expressed as `findFirst` with both keys.
 * Keeping this list explicit means an accidental unscoped `findUnique` is a lint
 * failure rather than a silent cross-tenant read.
 */
const UNIQUE_WITHIN_TENANT = new Set([
  "Patient",
  "Appointment",
  "Encounter",
  "Admission",
  "LabRequest",
  "ImagingRequest",
  "Prescription",
  "ProcedureRequest",
  "Claim",
  "PhysiotherapySession",
  "MedicalReport",
  "ConsumableRequest",
]);

/**
 * Prisma client extensions cannot intercept the model-level `findUnique` for
 * tenant-scoped models in a type-safe way, so those repositories use
 * `findFirst({ emrId, facilityId })` directly. This export exists to make that
 * requirement discoverable from one place.
 */
export const requiresFindFirst = (model: string): boolean => UNIQUE_WITHIN_TENANT.has(model);

/* ------------------------------------------------------- the extension */

/**
 * The argument Prisma passes to `$allOperations`.
 *
 * Prisma declares this callback as a *generic* function (`<A extends …>`), which
 * gives destructuring no contextual type — hence the explicit annotation.
 *
 * `args` really is whatever the caller wrote, so it is modelled as an open
 * record. The alternative (`any`) pushes `no-unsafe-*` errors into every line of
 * the body; an open record confines the dynamism to this one boundary while
 * still forcing the body to narrow before it touches a property.
 */
export interface AllOperationsArgs {
  model: string;
  operation: string;
  args: Record<string, unknown>;
  // Prisma types the result as `any` too; `unknown` is safe because every
  // return site is a passthrough, so no value is inspected downstream.
  query: (args: Record<string, unknown>) => Promise<unknown>;
}

/** The RLS tenant GUC is what a policy matches on; the extension is layer 1. */
const tenantScope = Prisma.defineExtension({
  name: "tenant-scope",
  model: {
    $allModels: {
      async $allOperations({ model, operation, args, query }: AllOperationsArgs) {
        if (!TENANT_SCOPED.has(model)) return query(args);

        // Background jobs and seeds run outside a request. They pass an explicit
        // facilityId in every write, and are covered by RLS in the database.
        const context = getContext();
        const supplied = asRecord(args.data)?.facilityId;
        const facilityId: string | undefined =
          context?.actor?.facilityId ??
          context?.facilityId ??
          (typeof supplied === "string" ? supplied : undefined);

        if (!facilityId) {
          throw new TenantContextMissingError(
            `${model}.${operation} requires an active tenant context or an explicit facilityId.`,
          );
        }

        // ---- creates
        if (WRITE_OPERATIONS.has(operation)) {
          const data = args.data;
          args.data =
            operation === "createManyAndReturn" && Array.isArray(data)
              ? data.map((row) => ({ ...asRecord(row), facilityId }))
              : { ...asRecord(data), facilityId };
          return query(args);
        }

        // ---- reads and scoped writes
        if (WHERE_OPERATIONS.has(operation)) {
          args.where = mergeTenantWhere(asRecord(args.where), facilityId);
        }

        return query(args);
      },
    },
  },
});

/* -------------------------------------------------------- construction */

const logQueries = Boolean(env.DATABASE_LOG_QUERIES || env.ENABLE_QUERY_LOG);

// Deliberately un-annotated: Prisma derives the `$on` event union from the `log`
// levels handed to the constructor, so widening the return type to
// `PrismaClientOptions` would collapse every event handler parameter to `never`.
// `log` is annotated instead, which keeps the inferred event union intact while
// still satisfying the constructor's `Subset<…>` parameter.
function baseClientOptions() {
  const log: Prisma.LogDefinition[] = logQueries
    ? [
        { emit: "event", level: "query" },
        { emit: "event", level: "warn" },
        { emit: "event", level: "error" },
      ]
    : [{ emit: "event", level: "error" }];

  const rawUrl = env.DIRECT_DATABASE_URL ?? env.DATABASE_URL;
  let datasourceUrl = rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("connection_limit")) {
      parsed.searchParams.set("connection_limit", String(env.DATABASE_POOL_MAX));
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set(
        "pool_timeout",
        String(Math.max(15, Math.ceil(env.DATABASE_CONNECT_TIMEOUT_MS / 1000))),
      );
    }
    datasourceUrl = parsed.toString();
  } catch {
    datasourceUrl = rawUrl;
  }

  return {
    log,
    errorFormat: "minimal" as const,
    datasourceUrl,
  };
}

/** The single underlying client. `$on` exists here and only here. */
const base = new PrismaClientCtor(baseClientOptions());

/**
 * Query parameters routinely carry emails, phones and policy numbers. Only the
 * shape is logged, never the values.
 */
function redactParams(params: unknown): unknown {
  if (!Array.isArray(params)) return "[params]";
  return params.map(() => "?");
}

if (logQueries) {
  base.$on("query", (e) => {
    const durationMs = Number(e.duration);
    const payload = { durationMs, query: e.query, params: redactParams(e.params) };
    if (durationMs > env.DATABASE_LOG_QUERIES_SLOW_MS) logger.warn(payload, "slow query");
    else logger.debug(payload, "query");
  });
}

base.$on("error", (e) => {
  logger.error({ target: e.target }, "prisma error");
});

base.$on("warn", (e) => {
  logger.warn({ message: e.message }, "prisma warning");
});

/** The application client. Safe to share across the process. */
export const prisma = base.$extends(tenantScope);

/**
 * The un-extended client, for migrations, the shadow database, seeding and
 * cross-tenant admin work. It bypasses tenant scoping entirely, so it is never
 * reachable from a request handler.
 */
export const rawPrisma = base;

export type PrismaClient = typeof prisma;

/** The client handed to a `$transaction` callback. */
export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/* ---------------------------------------------------------- lifecycle */

let disconnecting = false;

export async function connectDatabase(): Promise<void> {
  await base.$connect();
  logger.info("database connected");
}

export async function disconnectDatabase(): Promise<void> {
  if (disconnecting) return;
  disconnecting = true;
  try {
    await base.$disconnect();
  } catch (err) {
    logger.error({ err }, "error while disconnecting the database");
  } finally {
    disconnecting = false;
  }
}

/* ------------------------------------------------------ error mapping */

/**
 * Translates Prisma's error codes into the AppError hierarchy so the HTTP layer
 * never has to know about `P2002`.
 *
 * ## Statuses, not just messages
 *
 * The status is the part that matters. `DatabaseError` is a 500 by default, so
 * mapping everything to it turns "this EMR number already belongs to someone else"
 * into a server error: the client's integration retries, ops is paged, and nothing
 * tells the user what to change. Each code therefore picks the status that describes
 * who is at fault:
 *
 * | Code | Meaning | Status |
 * |---|---|---|
 * | `P2000` | value longer than its column | 422 — understood, cannot be stored |
 * | `P2002` | unique constraint violated | 409 — conflicts with existing data |
 * | `P2003` | foreign key points at nothing | 409 |
 * | `P2014` | would orphan a required child | 409 |
 * | `P2025` | the row to update is gone | 404 |
 * | `P2034` | serialisation conflict | 409, retryable |
 * | `42501` | RLS policy rejected the row | 403 |
 *
 * The 42501 row is ADR-002 layer 2 and the reason `translatePrismaError` looks at
 * Postgres codes at all. Prisma does not surface them as a first-class code: a
 * policy violation arrives as `P2004`/`P2010` with the SQLSTATE in `meta`, because
 * a *row* can be rejected by a policy the client cannot see. Mapping that to a 500
 * would hide the one database failure that is unambiguously an authorisation
 * failure and needs a human to look at it.
 */
export function translatePrismaError(err: unknown): unknown {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return translateKnownRequestError(err);
  }
  return err;
}

function translateKnownRequestError(err: Prisma.PrismaClientKnownRequestError): unknown {
  // Checked before `err.code`: a row-level policy violation can arrive under
  // several Prisma codes, and 42501 is the one fact that decides the answer.
  if (sqlStateOf(err) === "42501") {
    return new ForbiddenError("This record is outside your facility.", {
      cause: err,
      reportable: false,
    });
  }

  switch (err.code) {
    case "P2000":
      return new ValidationError("A value exceeded the maximum length for its column.", {
        cause: err,
        details: { value: "too long to store" },
      });
    case "P2002":
      return new ConflictError("That record already exists.", {
        cause: err,
        details: { constraint: targetOf(err) },
      });
    case "P2003":
      return new ConflictError("That operation references a record that does not exist.", {
        cause: err,
        details: { constraint: targetOf(err) },
      });
    case "P2014":
      return new ConflictError("That operation would break a required relationship.", { cause: err });
    case "P2025":
      return new NotFoundError("Record", undefined, { cause: err });
    case "P2034":
      return new ConflictError("The transaction conflicted with a concurrent write. Retry.", {
        cause: err,
      });
    default:
      return err;
  }
}

/**
 * The Postgres SQLSTATE Prisma reported, if any.
 *
 * It appears under different keys depending on how the failure reached Prisma:
 * `meta.code` for a raw statement (`P2010`), `meta.database_error` for a constraint
 * (`P2004`). All of them are read, and a five-character code that is not a SQLSTATE
 * is ignored rather than guessed at.
 */
function sqlStateOf(err: Prisma.PrismaClientKnownRequestError): string | undefined {
  const candidates = [err.meta?.["code"], err.meta?.["database_error"]];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^\d{5}$/.test(candidate)) return candidate;
  }
  return undefined;
}

/** The constraint name Prisma reported, or a marker when it did not. */
function targetOf(err: Prisma.PrismaClientKnownRequestError): string {
  const target = err.meta?.["target"];
  if (Array.isArray(target)) return target.join(", ");
  if (typeof target === "string") return target;
  return "unknown";
}

export { requireFacilityId };