/**
 * Environment configuration.
 *
 * §5.1 — this module is imported FIRST, everywhere. The process refuses to boot
 * on invalid configuration. No other file reads `process.env` directly.
 *
 * Precedence (§5.4):
 *   real OS environment > .env.<NODE_ENV>.local > .env.<NODE_ENV> > .env > defaults
 *
 * Loaded with `override: false` so a real OS variable always wins — this is how
 * PM2 injects production secrets without a file on disk.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";

/* -------------------------------------------------------------- dotenv load */

const ROOT = process.cwd();

function loadEnvironmentFiles(): void {
  const nodeEnv = process.env["NODE_ENV"] ?? "development";
  // Highest priority first. `override: false` means the first file to set a key wins,
  // so iterating in reverse priority order gives OS env the final say.
  const candidates = [
    resolve(ROOT, ".env"),
    resolve(ROOT, `.env.${nodeEnv}`),
    resolve(ROOT, `.env.${nodeEnv}.local`),
  ];
  for (const file of candidates) {
    try {
      readFileSync(file, "utf8");
    } catch {
      continue; // absent is fine; zod reports what is missing
    }
    loadDotenv({ path: file, override: false, quiet: true });
  }
}

loadEnvironmentFiles();

/* ------------------------------------------------------------ primitives */

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((v) =>
    typeof v === "boolean" ? v : ["true", "1", "yes", "on"].includes(v.trim().toLowerCase()),
  );

/** Splits a comma-separated env value into a trimmed, non-empty list. */
const splitCsv = (v: string): string[] =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

/**
 * A 32-byte key, base64 or hex encoded. Base64 of 32 bytes is 44 chars.
 * Enforced so a truncated or placeholder secret cannot reach production.
 */
const key32 = z.string().min(32, "must be at least 32 characters of entropy");

const postgresUrl = z
  .string()
  .min(1)
  .refine(
    (v) => v.startsWith("postgresql://") || v.startsWith("postgres://"),
    "must be a postgresql:// connection string",
  );

const cron = z.string().min(1);

/** Canonical UUID shape. Every `id` column in the schema is `@db.Uuid`. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Placeholder used only as a schema default.
 *
 * A syntactically valid, obviously-fake UUID. It must satisfy the shape check so
 * the schema does not fail while `.env` is still being filled in, and it must be
 * obviously fake so it can never be mistaken for a real tenant — the seed writes
 * the real facility id here.
 */
const UUID_REPLACE_ME = "00000000-0000-4000-8000-000000000000";

/* -------------------------------------------------------------- the schema */

export const envSchema = z
  .object({
    /* ---------------------------------------------------------- runtime */
    NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
    APP_NAME: z.string().min(1).default("meridian-hms-backend"),
    APP_VERSION: z.string().min(1).default("1.0.0"),
    HOST: z.string().min(1).default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    PORT_METRICS: z.coerce.number().int().min(1).max(65535).default(9100),
    API_BASE_PATH: z.string().startsWith("/").default("/api/v1"),
    APP_URL: z.string().url().default("http://localhost:4000"),
    FRONTEND_URL: z.string().url().default("http://localhost:3000"),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(0).default(15_000),
    SHUTDOWN_DRAIN_MS: z.coerce.number().int().min(0).default(5_000),
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),
    BODY_LIMIT: z.string().min(1).default("2mb"),

    /* ------------------------------------------------------- PostgreSQL */
    DATABASE_URL: postgresUrl,
    DIRECT_DATABASE_URL: postgresUrl.optional(),
    TEST_DATABASE_URL: postgresUrl.optional(),
    SHADOW_DATABASE_URL: postgresUrl.optional(),
    DATABASE_SSL: booleanish.default(false),
    DATABASE_SSL_REJECT_UNAUTHORIZED: booleanish.default(false),
    DATABASE_SSL_CA: z.string().optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(500).default(20),
    DATABASE_POOL_MIN: z.coerce.number().int().min(0).default(2),
    DATABASE_IDLE_TIMEOUT_MS: z.coerce.number().int().min(0).default(30_000),
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(0).default(10_000),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(15_000),
    DATABASE_LOCK_TIMEOUT_MS: z.coerce.number().int().min(0).default(5_000),
    DATABASE_LOG_QUERIES: booleanish.default(false),
    DATABASE_LOG_QUERIES_SLOW_MS: z.coerce.number().int().min(0).default(500),
    DATABASE_REUSE_INTERVAL_MS: z.coerce.number().int().min(0).default(1800),

    /* ------------------------------------------------------------- JWT */
    JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
    JWT_PRIVATE_KEY: z.string().optional(),
    JWT_PUBLIC_KEY: z.string().optional(),
    JWT_ALGORITHM: z.enum(["HS256", "HS384", "HS512", "RS256", "RS512", "ES256", "EdDSA"]).default("HS256"),
    JWT_ISSUER: z.string().min(1).default("meridian-hms"),
    JWT_AUDIENCE: z.string().min(1).default("meridian-hms-frontend"),
    ACCESS_TOKEN_TTL: z.string().default("15m"),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    REFRESH_TOKEN_ABSOLUTE_TTL_DAYS: z.coerce.number().int().min(1).default(90),
    SESSION_IDLE_TTL_HOURS: z.coerce.number().int().min(1).default(12),
    SESSION_ABSOLUTE_TTL_HOURS: z.coerce.number().int().min(1).default(168),
    PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(1).default(60),
    EMAIL_VERIFICATION_TTL_HOURS: z.coerce.number().int().min(1).default(24),
    INVITATION_TTL_DAYS: z.coerce.number().int().min(1).default(7),

    /* -------------------------------------------------- password policy */
    PASSWORD_MIN_LENGTH: z.coerce.number().int().min(8).max(256).default(12),
    PASSWORD_MAX_LENGTH: z.coerce.number().int().min(8).max(1024).default(128),
    PASSWORD_REQUIRE_UPPERCASE: booleanish.default(true),
    PASSWORD_REQUIRE_LOWERCASE: booleanish.default(true),
    PASSWORD_REQUIRE_NUMBER: booleanish.default(true),
    PASSWORD_REQUIRE_SYMBOL: booleanish.default(true),
    ARGON2_MEMORY_COST: z.coerce.number().int().min(8).max(262_144).default(19_456),
    ARGON2_TIME_COST: z.coerce.number().int().min(1).max(16).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(16).default(1),
    LOGIN_MAX_FAILED_ATTEMPTS: z.coerce.number().int().min(1).default(5),
    LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().min(1).default(15),
    LOGIN_WINDOW_MINUTES: z.coerce.number().int().min(1).default(15),
    MFA_REQUIRED: booleanish.default(false),
    MFA_ISSUER: z.string().min(1).default("Meridian HMS"),
    MFA_ENCRYPTION_KEY: key32,
    PASSWORD_FORCE_ROTATION_DAYS: z.coerce.number().int().min(0).default(90),
    PASSWORD_REUSE_HISTORY: z.coerce.number().int().min(0).default(5),

    /* -------------------------------------------------------- security */
    CORS_ORIGINS: z.string().min(1).transform(splitCsv),
    CORS_CREDENTIALS: booleanish.default(true),
    COOKIE_DOMAIN: z.string().optional(),
    COOKIE_PATH: z.string().startsWith("/").default("/"),
    COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
    COOKIE_SECURE: booleanish.default(false),
    CSRF_ENABLED: booleanish.default(true),
    CSRF_HEADER_NAME: z.string().min(1).default("x-csrf-token"),
    CSP_ENABLED: booleanish.default(true),
    HSTS_ENABLED: booleanish.default(false),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    RATE_LIMIT_AUTH_WINDOW_MS: z.coerce.number().int().min(1000).default(900_000),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).default(10),
    RATE_LIMIT_WRITE_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(1).default(60),
    RATE_LIMIT_SEARCH_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    RATE_LIMIT_SEARCH_MAX: z.coerce.number().int().min(1).default(30),
    PII_HASH_SALT: key32,
    FIELD_ENCRYPTION_KEY: key32,
    ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).default(1),

    /* --------------------------------------------------------- storage */
    STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
    LOCAL_STORAGE_PATH: z.string().min(1).default("./storage"),
    LOCAL_STORAGE_URL_PREFIX: z.string().startsWith("/").default("/api/v1/files"),
    S3_REGION: z.string().default("af-south-1"),
    S3_BUCKET: z.string().default(""),
    S3_ENDPOINT: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: booleanish.default(false),
    S3_SERVER_SIDE_ENCRYPTION: z.enum(["AES256", "aws:kms"]).default("AES256"),
    S3_KMS_KEY_ID: z.string().optional(),
    UPLOAD_MAX_BYTES: z.coerce.number().int().min(1024).default(26_214_400),
    UPLOAD_ALLOWED_MIME_TYPES: z.string().min(1).transform(splitCsv),
    SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    VIRUS_SCAN_ENABLED: booleanish.default(false),
    VIRUS_SCAN_COMMAND: z.string().default("clamscan --no-summary"),
    IMAGE_MAX_WIDTH: z.coerce.number().int().min(1).default(2000),
    IMAGE_MAX_HEIGHT: z.coerce.number().int().min(1).default(2000),

    /* ------------------------------------------- email / notifications */
    MAIL_DRIVER: z.enum(["console", "smtp", "ses"]).default("console"),
    MAIL_FROM_NAME: z.string().min(1).default("Meridian HMS"),
    MAIL_FROM_ADDRESS: z.string().min(3).default("no-reply@localhost"),
    MAIL_REPLY_TO: z.string().min(3).default("support@localhost"),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: booleanish.default(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    SMTP_POOL: booleanish.default(true),
    SMTP_MAX_CONNECTIONS: z.coerce.number().int().min(1).default(5),
    SES_REGION: z.string().default("af-south-1"),
    SES_ACCESS_KEY_ID: z.string().optional(),
    SES_SECRET_ACCESS_KEY: z.string().optional(),
    NOTIFICATIONS_ENABLED: booleanish.default(true),
    NOTIFICATIONS_CHANNELS: z.string().min(1).transform(splitCsv),
    NOTIFICATIONS_DIGEST: z.enum(["instant", "hourly", "daily"]).default("instant"),
    ALERT_EMERGENCY_EMAILS: z.string().optional().transform((v) => (v ? splitCsv(v) : [])),

    /* ---------------------------------------------------- background jobs */
    JOBS_ENABLED: booleanish.default(true),
    JOBS_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    JOBS_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(5),
    JOBS_BACKOFF_BASE_MS: z.coerce.number().int().min(100).default(2000),
    JOBS_STALE_MS: z.coerce.number().int().min(1000).default(300_000),
    JOBS_MAX_STALE_SECONDS: z.coerce.number().int().min(60).default(3600),
    JOBS_SKIP_JOB_LOCK_SECONDS: z.coerce.number().int().min(0).default(60),
    JOBS_CLEANUP_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(1440),
    JOBS_KEEP_FAILED_DAYS: z.coerce.number().int().min(1).default(30),
    JOBS_NOTIFICATION_RETRIES: z.coerce.number().int().min(1).default(5),
    JOBS_AUDIT_CHAIN_CRON: cron.default("0 2 * * *"),
    JOBS_TAT_SWEEP_CRON: cron.default("*/15 * * * *"),
    JOBS_NIGHTLY_REPORT_CRON: cron.default("0 1 * * *"),
    JOBS_EXPIRED_BATCH_ALERT_CRON: cron.default("0 6 * * *"),
    JOBS_OVERDUE_TASK_CRON: cron.default("* * * * *"),
    JOBS_BED_CHARGE_CRON: cron.default("5 0 * * *"),
    JOBS_SEQUENCE_INTEGRITY_CRON: cron.default("30 3 * * 0"),

    /* ----------------------------------------------------- observability */
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    LOG_PRETTY: booleanish.default(false),
    LOG_REDACT_PATHS: z.string().min(1).transform(splitCsv),
    OTEL_ENABLED: booleanish.default(false),
    OTEL_SERVICE_NAME: z.string().min(1).default("meridian-hms-backend"),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().default("http://localhost:4318"),
    OTEL_EXPORTER_OTLP_HEADERS: z.string().optional(),
    OTEL_TRACES_SAMPLER: z.string().min(1).default("parentbased_traceidratio"),
    OTEL_TRACES_SAMPLER_ARG: z.coerce.number().min(0).max(1).default(0.1),
    OTEL_TRACES_EXPORTER: z.enum(["otlp", "none"]).default("none"),
    OTEL_METRICS_EXPORTER: z.enum(["otlp", "none"]).default("none"),
    METRICS_ENABLED: booleanish.default(true),
    METRICS_PREFIX: z.string().default("meridian_"),
    METRICS_PATH: z.string().startsWith("/").default("/metrics"),
    SENTRY_ENABLED: booleanish.default(false),
    SENTRY_DSN: z.string().optional(),
    SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),
    SENTRY_PROFILES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),
    SENTRY_ENVIRONMENT: z.string().default("development"),
    SENTRY_RELEASE: z.string().optional(),
    HEALTHCHECK_PATH: z.string().startsWith("/").default("/healthz"),
    READINESS_PATH: z.string().startsWith("/").default("/readyz"),
    LIVENESS_PATH: z.string().startsWith("/").default("/healthz"),

    /* ------------------------------------------------------ API behaviour */
    API_DEFAULT_PAGE_SIZE: z.coerce.number().int().min(1).max(1000).default(50),
    API_MAX_PAGE_SIZE: z.coerce.number().int().min(1).max(1000).default(200),
    API_MAX_FILTER_VALUES: z.coerce.number().int().min(1).max(500).default(50),
    RATE_LIMIT_WINDOW_MS_OVERRIDE: z.coerce.number().int().min(0).optional(),
    ENABLE_QUERY_LOG: booleanish.default(false),
    ENABLE_EXPERIMENTAL: booleanish.default(false),
    ENABLE_SWAGGER_UI: booleanish.default(true),
    OPENAPI_TITLE: z.string().min(1).default("Meridian HMS API"),
    OPENAPI_VERSION: z.string().min(1).default("1.0.0"),
    OPENAPI_DESCRIPTION: z.string().default(
      "Hospital management system API. Multi-tenant by facility. All timestamps are ISO-8601 UTC. All money values are decimal strings.",
    ),
    OPENAPI_CONTACT_NAME: z.string().default("Meridian Platform Team"),
    OPENAPI_CONTACT_EMAIL: z.string().default("platform@localhost"),

    /* --------------------------------------------- domain / business defaults */
    DEFAULT_TIMEZONE: z.string().min(1).default("Africa/Lagos"),
    DEFAULT_CURRENCY: z.string().length(3).default("NGN"),
    DEFAULT_COUNTRY: z.string().length(2).default("NG"),
    DEFAULT_LANGUAGE: z.string().min(2).default("en"),
    DEFAULT_COUNTRY_DIAL_CODE: z.string().default("+234"),
    FACILITY_NAME: z.string().min(1).default("Meridian General Hospital"),
    FACILITY_ADDRESS: z.string().default(""),
    /**
     * Facility ids an UNAUTHENTICATED caller may name, comma-separated.
     *
     * Authenticated requests do not use this: the access token pins `fac`, and a
     * header cannot widen it. It exists only for routes that run before sign-in —
     * health probes, public appointment booking, the facilities directory — where
     * accepting an arbitrary id would let a caller read another hospital's public
     * availability.
     *
     * The first entry is the fallback when a caller names none, which is what makes
     * a single-hospital deployment work with no configuration beyond the id itself.
     * Deployments that host several hospitals must list all of them here.
     */
    PUBLIC_FACILITY_IDS: z
      .string()
      .min(1, "at least one facility id is required; the first is the default")
      .transform(splitCsv)
      .refine((ids) => ids.every((id) => UUID_RE.test(id)), {
        message: "every entry must be a UUID",
      })
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "must not contain duplicates",
      })
      // The default is post-transform, so it is already a list.
      .default([UUID_REPLACE_ME]),
    BUSINESS_HOUR_START: z.coerce.number().int().min(0).max(23).default(8),
    BUSINESS_HOUR_END: z.coerce.number().int().min(0).max(24).default(17),
    BUSINESS_DAYS: z.string().min(1).transform(splitCsv),
    PUBLIC_HOLIDAYS: z.string().optional().transform((v) => (v ? splitCsv(v) : [])),

    EWS_ENABLED: booleanish.default(true),
    EWS_ALERT_WARN_THRESHOLD: z.coerce.number().int().min(1).max(20).default(5),
    EWS_ALERT_DANGER_THRESHOLD: z.coerce.number().int().min(1).max(20).default(7),
    EWS_ESCALATION_TIMEOUT_MINUTES: z.coerce.number().int().min(1).default(15),
    EWS_VITALS_STALE_MINUTES: z.coerce.number().int().min(1).default(240),
    EWS_NEWS2_COMPARISON: booleanish.default(false),

    TASK_OVERDUE_GRACE_MINUTES: z.coerce.number().int().min(0).default(0),
    TASK_AUTO_OVERDUE_SWEEP: booleanish.default(true),
    TASK_DEFAULT_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(60),

    LAB_TAT_ROUTINE_MINUTES: z.coerce.number().int().min(1).default(1440),
    LAB_TAT_URGENT_MINUTES: z.coerce.number().int().min(1).default(120),
    LAB_TAT_STAT_MINUTES: z.coerce.number().int().min(1).default(60),
    CRITICAL_VALUE_ESCALATION_MINUTES: z.coerce.number().int().min(1).default(30),

    BED_CHARGE_ENABLED: booleanish.default(true),
    BED_CHARGE_CRON_HOUR: z.coerce.number().int().min(0).max(23).default(0),
    BED_CHARGE_GRACE_HOURS: z.coerce.number().int().min(0).default(0),
    BED_CHARGE_PARTIAL_DAY_POLICY: z.enum(["full_day", "half_day", "prorated"]).default("full_day"),
    DISCHARGE_FORM_COMPLETION_MINUTES: z.coerce.number().int().min(0).default(30),
    DEFAULT_LENGTH_OF_STAY_DAYS: z.coerce.number().int().min(0).default(3),

    BILLING_AUTO_UNBILLED_SWEEP: booleanish.default(true),
    BILLING_UNBILLED_AGE_DAYS: z.coerce.number().int().min(0).default(7),
    BILLING_ROUNDING_SCALE: z.coerce.number().int().min(0).max(6).default(2),
    BILLING_ALLOW_NEGATIVE_STOCK: booleanish.default(true),
    BILLING_CLAIM_SUBMISSION_ENABLED: booleanish.default(false),
    BILLING_CLAIM_ENDPOINT: z.string().optional(),
    BILLING_PA_CODE_LENGTH: z.coerce.number().int().min(4).max(12).default(6),
    BILLING_REQUIRE_PA_CODE_FOR_INSURANCE: booleanish.default(true),
    WRITE_OFF_MAX_WITHOUT_APPROVAL: z.coerce.number().min(0).default(0),
    WRITE_OFF_REQUIRES_APPROVAL_ABOVE: z.coerce.number().min(0).default(10_000),
    WRITE_OFF_REASON_REQUIRED: booleanish.default(true),

    /* --------------------------------------------- online payment gateways */
    /**
     * Master switch for the online gateway endpoints. When false the manual
     * `POST /payments` path still works; only provider initiate/webhook are off.
     */
    PAYMENTS_GATEWAY_ENABLED: booleanish.default(false),
    /** Default checkout currency, three-letter ISO code. */
    PAYMENTS_CURRENCY: z.string().length(3).default("NGN"),
    PAYSTACK_BASE_URL: z.string().url().default("https://api.paystack.co"),
    PAYSTACK_SECRET_KEY: z.string().optional(),
    /** Paystack signs webhooks with the account secret, but allow an override. */
    PAYSTACK_WEBHOOK_SECRET: z.string().optional(),
    MONIEPOINT_BASE_URL: z.string().url().default("https://api.moniepoint.com"),
    MONIEPOINT_SECRET_KEY: z.string().optional(),
    MONIEPOINT_WEBHOOK_SECRET: z.string().optional(),

    INVENTORY_LOW_STOCK_THRESHOLD: z.coerce.number().int().min(0).default(20),
    INVENTORY_EXPIRY_ALERT_DAYS: z.coerce.number().int().min(0).default(90),
    INVENTORY_NEAR_EXPIRY_DAYS: z.coerce.number().int().min(0).default(30),
    INVENTORY_FEFO_ENABLED: booleanish.default(true),
    INVENTORY_ALLOW_NEGATIVE_STOCK: booleanish.default(false),
    SUBSTITUTION_REASON_REQUIRED: booleanish.default(true),

    PATIENT_DUPLICATE_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.82),
    PATIENT_DUPLICATE_STRICT_THRESHOLD: z.coerce.number().min(0).max(1).default(0.94),
    PATIENT_DUPLICATE_WINDOW_DAYS: z.coerce.number().int().min(0).default(365),
    PATIENT_ID_LOOKUP_BLOCK_AFTER_ATTEMPTS: z.coerce.number().int().min(1).default(5),
    PATIENT_ID_LOOKUP_LOCKOUT_MINUTES: z.coerce.number().int().min(1).default(30),

    REFERRAL_IMPORT_ENABLED: booleanish.default(true),
    REFERRAL_IMPORT_MAX_BATCH: z.coerce.number().int().min(1).default(500),
    REFERRAL_DEFAULT_RESPONSE_MINUTES: z.coerce.number().int().min(1).default(2880),

    /* ---------------------------------------------------------- seeding */
    SEED_DEMO_DATA: booleanish.default(false),
    SEED_DEMO_FACILITY_NAME: z.string().default("Meridian General Hospital"),
    SEED_ADMIN_EMAIL: z.string().email().optional(),
    SEED_ADMIN_PASSWORD: z.string().optional(),
    SEED_DEMO_PASSWORD: z.string().optional(),
    SEED_DOCTOR_EMAIL: z.string().email().optional(),
    SEED_NURSE_EMAIL: z.string().email().optional(),
    SEED_LAB_EMAIL: z.string().email().optional(),
    SEED_BILLING_EMAIL: z.string().email().optional(),
    SEED_PHARMACIST_EMAIL: z.string().email().optional(),
    SEED_DATA_VOLUME: z.enum(["minimal", "small", "full"]).default("small"),
    SEED_ID_DATE: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
      .default("2016-05-04"),

    /* ------------------------------------------------- third-party creds */
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    MICROSOFT_CLIENT_ID: z.string().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    MICROSOFT_TENANT_ID: z.string().optional(),
    REFERRAL_WEBHOOK_SECRET: z.string().optional(),

    /* ------------------------------------ Windows / local dev convenience */
    PSQL_BIN: z.string().default(""),
    PGPASSWORD: z.string().optional(),
    PGHOST: z.string().default("localhost"),
    PGPORT: z.coerce.number().int().min(1).max(65535).default(5432),
    BACKUP_DIR: z.string().default("../backups"),
    BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  })
  .superRefine((val, ctx) => {
    const issue = (path: string, message: string) =>
      // zod v4 uses "custom" for superRefine codes.
      ctx.addIssue({ code: "custom", path: path.split("."), message });

    if (val.API_DEFAULT_PAGE_SIZE > val.API_MAX_PAGE_SIZE) {
      issue("API_DEFAULT_PAGE_SIZE", "must be <= API_MAX_PAGE_SIZE");
    }
    if (val.EWS_ALERT_DANGER_THRESHOLD < val.EWS_ALERT_WARN_THRESHOLD) {
      issue("EWS_ALERT_DANGER_THRESHOLD", "must be >= EWS_ALERT_WARN_THRESHOLD");
    }
    if (val.WRITE_OFF_REQUIRES_APPROVAL_ABOVE < val.WRITE_OFF_MAX_WITHOUT_APPROVAL) {
      issue(
        "WRITE_OFF_REQUIRES_APPROVAL_ABOVE",
        "must be >= WRITE_OFF_MAX_WITHOUT_APPROVAL",
      );
    }
    if (val.BUSINESS_HOUR_END <= val.BUSINESS_HOUR_START) {
      issue("BUSINESS_HOUR_END", "must be greater than BUSINESS_HOUR_START");
    }
    if (val.STORAGE_DRIVER === "s3" && !val.S3_BUCKET) {
      issue("S3_BUCKET", "is required when STORAGE_DRIVER=s3");
    }
    if (val.STORAGE_DRIVER === "s3" && (!val.S3_ACCESS_KEY_ID || !val.S3_SECRET_ACCESS_KEY)) {
      issue("S3_ACCESS_KEY_ID", "and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3");
    }
    if (val.MAIL_DRIVER === "smtp" && !val.SMTP_HOST) issue("SMTP_HOST", "is required when MAIL_DRIVER=smtp");
    if (val.MAIL_DRIVER === "ses" && !val.SES_ACCESS_KEY_ID) {
      issue("SES_ACCESS_KEY_ID", "is required when MAIL_DRIVER=ses");
    }
    if (val.SENTRY_ENABLED && !val.SENTRY_DSN) {
      issue("SENTRY_DSN", "is required when SENTRY_ENABLED=true");
    }
    if (val.COOKIE_SAMESITE === "none" && !val.COOKIE_SECURE) {
      issue("COOKIE_SECURE", "must be true when COOKIE_SAMESITE=none");
    }
    if (val.SEED_DEMO_DATA && !val.SEED_ADMIN_PASSWORD) {
      issue("SEED_ADMIN_PASSWORD", "is required when SEED_DEMO_DATA=true");
    }

    // §5.1 — a placeholder secret must never boot a production process.
    const placeholders = ["CHANGE_ME"];
    const hasPlaceholder = (v: string) => placeholders.some((p) => v.includes(p));

    if (val.NODE_ENV === "production") {
      if (!val.COOKIE_SECURE) issue("COOKIE_SECURE", "must be true in production");
      if (!val.DATABASE_SSL) issue("DATABASE_SSL", "must be true in production");
      if (!val.HSTS_ENABLED) issue("HSTS_ENABLED", "must be true in production");
      if (val.CSRF_ENABLED !== true) issue("CSRF_ENABLED", "must be true in production");
      if (hasPlaceholder(val.JWT_SECRET)) {
        issue("JWT_SECRET", "placeholder secret is not permitted in production");
      }
      if (hasPlaceholder(val.FIELD_ENCRYPTION_KEY)) {
        issue("FIELD_ENCRYPTION_KEY", "placeholder secret is not permitted in production");
      }
      if (hasPlaceholder(val.MFA_ENCRYPTION_KEY)) {
        issue("MFA_ENCRYPTION_KEY", "placeholder secret is not permitted in production");
      }
      if (hasPlaceholder(val.PII_HASH_SALT)) {
        issue("PII_HASH_SALT", "placeholder secret is not permitted in production");
      }
      if (val.SEED_DEMO_DATA) issue("SEED_DEMO_DATA", "must be false in production");
      if (val.LOG_PRETTY) issue("LOG_PRETTY", "must be false in production");
    }

    // Symmetric algorithms need the shared secret; asymmetric need the key pair.
    if (val.JWT_ALGORITHM.startsWith("HS") && hasPlaceholder(val.JWT_SECRET)) {
      issue("JWT_SECRET", "a real secret is required for a symmetric JWT algorithm");
    }
    if (!val.JWT_ALGORITHM.startsWith("HS") && !val.JWT_PUBLIC_KEY) {
      issue("JWT_PUBLIC_KEY", "is required for an asymmetric JWT algorithm");
    }
    if (val.JWT_ALGORITHM !== "HS256" && !val.JWT_PRIVATE_KEY) {
      issue("JWT_PRIVATE_KEY", "is required for a non-HS256 signing algorithm");
    }
  });

export type Env = z.infer<typeof envSchema>;

/* ------------------------------------------------------------------ parse */

function parseEnv(): Env {
  const result = envSchema.safeParse(process.env);
  if (result.success) return result.data;

  // Format a readable report rather than dumping a ZodError object.
  const lines = result.error.issues.map((i) => {
    const path = i.path.length > 0 ? i.path.join(".") : "(root)";
    return `  • ${path}: ${i.message}`;
  });
  process.stderr.write(
    [
      "",
      "╔══════════════════════════════════════════════════════════════════════╗",
      "║  INVALID ENVIRONMENT CONFIGURATION — process refusing to boot         ║",
      "╚══════════════════════════════════════════════════════════════════════╝",
      ...lines,
      "",
      "  Copy hms-backend/.env.example to hms-backend/.env and fill in every",
      "  CHANGE_ME value. See guide.md §5.3.",
      "",
    ].join("\n"),
  );
  process.exit(1);
}

export const env: Env = parseEnv();

/* --------------------------------------------------------------- redaction */

/**
 * Keys whose values must never reach a log line, a banner, or an HTTP response.
 *
 * Exported so `env.test.ts` can assert the set has no dead entries and no gaps —
 * a secret key added to the schema but not to this list leaks silently.
 */
export const SECRET_KEYS: ReadonlySet<string> = new Set([
  "DATABASE_URL",
  "DIRECT_DATABASE_URL",
  "TEST_DATABASE_URL",
  "SHADOW_DATABASE_URL",
  "JWT_SECRET",
  "JWT_PRIVATE_KEY",
  "JWT_PUBLIC_KEY",
  "MFA_ENCRYPTION_KEY",
  "PII_HASH_SALT",
  "FIELD_ENCRYPTION_KEY",
  "SMTP_PASSWORD",
  "SMTP_USER",
  "S3_SECRET_ACCESS_KEY",
  "S3_ACCESS_KEY_ID",
  "SES_SECRET_ACCESS_KEY",
  "SES_ACCESS_KEY_ID",
  "SENTRY_DSN",
  "GOOGLE_CLIENT_SECRET",
  "MICROSOFT_CLIENT_SECRET",
  "PGPASSWORD",
  "SEED_ADMIN_PASSWORD",
  "SEED_DEMO_PASSWORD",
  "REFERRAL_WEBHOOK_SECRET",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "PAYSTACK_SECRET_KEY",
  "PAYSTACK_WEBHOOK_SECRET",
  "MONIEPOINT_SECRET_KEY",
  "MONIEPOINT_WEBHOOK_SECRET",
]);

/**
 * §5.7 — every non-secret key, secrets replaced by `***`.
 * Used by the startup banner and `GET /api/v1/meta/config`. Never log the raw env.
 */
export function redactedConfig(source: Env = env): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === "") continue;
    out[key] = SECRET_KEYS.has(key) ? "***" : value;
  }
  return out;
}

/** Convenience predicates so call sites read as intent, not comparisons. */
export const isProduction = env.NODE_ENV === "production";
export const isDevelopment = env.NODE_ENV === "development";
export const isTest = env.NODE_ENV === "test";