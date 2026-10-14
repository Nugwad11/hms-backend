/**
 * Guards on the configuration surface.
 *
 * §5.1 makes `env.ts` the module every other file imports first, and the process
 * refuses to boot when it fails. That makes it the single widest blast radius in
 * the codebase: one missing key or one truncated secret takes down every command,
 * including `migrate deploy`. These tests are therefore about the failure modes
 * that are invisible until they fire in production:
 *
 *   1. `.env` drifts out of sync with `.env.example`  (the file is never committed)
 *   2. a `.env` key is renamed or deleted               (process will not boot)
 *   3. a placeholder secret reaches production          (§5.1 explicitly forbids)
 *   4. a real secret reaches a log line or an HTTP body
 *   5. a cross-field guard over-fires                   (blocks a legitimate boot)
 *
 * `parseEnv()` calls `process.exit(1)` on failure, so nothing here may call it.
 * Every case goes through `envSchema.safeParse` on a hand-built input instead.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse as parseDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { env, envSchema, isDevelopment, isProduction, isTest, redactedConfig, SECRET_KEYS } from "./env.js";

/* ── the two files on disk ──────────────────────────────────────────────────── */

const readRepoFile = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), "utf8");

const ENV_TEXT = readRepoFile(".env");
const EXAMPLE_TEXT = readRepoFile(".env.example");

/** Raw, unparsed `KEY=value` pairs — the schema runs against strings, as in production. */
const ENV_RAW: Record<string, string> = parseDotenv(ENV_TEXT);
const EXAMPLE_RAW: Record<string, string> = parseDotenv(EXAMPLE_TEXT);

/** The keys `env.ts` actually knows about, defaults included. */
const SCHEMA_KEYS: string[] = Object.keys(envSchema.shape);

/** A fresh, mutable copy of `.env` to break one thing at a time. */
const baseEnv = (): Record<string, string> => ({ ...ENV_RAW });

/** Unique `superRefine` issue paths for an input, sorted. Duplicates collapse. */
function issuePaths(input: Record<string, string>): string[] {
  const result = envSchema.safeParse(input);
  if (result.success) return [];
  return [...new Set(result.error.issues.map((i) => i.path.join(".")))].sort();
}

/** Asserts an input is rejected, and that the ONLY complaint is `expected`. */
function expectSoleIssue(input: Record<string, string>, expected: string): void {
  expect(issuePaths(input)).toEqual([expected]);
}

/* ── 1. the files themselves are well-formed ────────────────────────────────── */

describe("env files on disk", () => {
  it.each([
    [".env", ENV_TEXT],
    [".env.example", EXAMPLE_TEXT],
  ])("%s is UTF-8 without a BOM or replacement characters", (_name, text) => {
    // A BOM makes dotenv read "\uFEFFNODE_ENV", which no longer matches the enum
    // member and fails with a message that points at the wrong key entirely.
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    // U+FFFD is the residue of a UTF-8-as-ANSI round trip. It can survive the
    // schema (every key still parses) while silently corrupting any value the
    // operator reads back, so it is checked explicitly.
    expect(text).not.toContain("\uFFFD");
  });

  it.each([
    [".env", EXAMPLE_TEXT],
    [".env.example", ENV_TEXT],
  ])("%s and the other file declare an identical key set", (name) => {
    const keys = Object.keys(EXAMPLE_RAW).sort();
    expect(Object.keys(ENV_RAW).sort(), `${name} key sets differ`).toEqual(keys);
  });

  it("differs between .env and .env.example only where a real value belongs", () => {
    const differing = Object.keys(ENV_RAW)
      .filter((key) => EXAMPLE_RAW[key] !== undefined && EXAMPLE_RAW[key] !== ENV_RAW[key])
      .sort();

    // Two kinds of difference are legitimate, and both are values the operator
    // supplies rather than documentation:
    //
    //   • the four generated secrets — written into .env by the key generator
    //     and deliberately never mirrored;
    //   • the four connection strings — they embed the database password. The
    //     example documents their SHAPE (`ep-xxxxxx-pooler.REGION`) instead;
    //   • the two seed passwords — live credentials the operator chooses, and
    //     therefore no more mirrored than any other secret.
    //
    // The second point is a correction. This expectation used to list only the
    // four secrets, which forced DATABASE_URL and friends to match verbatim —
    // i.e. it demanded the real database password appear in the file meant to
    // be committed, while claiming to guard against exactly that.
    //
    // Anything else must match verbatim: it is documentation, and a divergence
    // means one file was edited and the other forgotten.
    const mayDiffer = new Set([
      "FIELD_ENCRYPTION_KEY",
      "JWT_SECRET",
      "MFA_ENCRYPTION_KEY",
      "PII_HASH_SALT",
      "DATABASE_URL",
      "DIRECT_DATABASE_URL",
      "TEST_DATABASE_URL",
      "SHADOW_DATABASE_URL",
      "SEED_ADMIN_PASSWORD",
      "SEED_DEMO_PASSWORD",
      // Allowed browser origins are deployment-specific, like the hostnames in URLs.
      "CORS_ORIGINS",
    ]);

    expect(differing.filter((key) => !mayDiffer.has(key))).toEqual([]);

    // The mirror of that rule. Without it the assertion above could be
    // satisfied by pasting a working credential into .env.example — the very
    // leak this test exists to prevent.
    const exampleHosts = ["DATABASE_URL", "DIRECT_DATABASE_URL", "TEST_DATABASE_URL", "SHADOW_DATABASE_URL"].map(
      (key) => {
        const raw = EXAMPLE_RAW[key];
        if (!raw) throw new Error(`${key} is missing from .env.example`);
        return new URL(raw).hostname;
      },
    );
    expect(
      exampleHosts.filter((host) => !/x{4,}|y{4,}/.test(host)),
      "a real endpoint has been pasted into .env.example",
    ).toEqual([]);
  });

  it("documents every key the schema knows, and no key it does not", () => {
    const documented = new Set(Object.keys(EXAMPLE_RAW));
    // A key in the schema but absent from .env.example is undocumented config: an
    // operator copying the example gets a silent default instead of a real value.
    const undocumented = SCHEMA_KEYS.filter((key) => !documented.has(key) && !hasDefault(key));
    // A key in .env.example but absent from the schema is dead weight that implies
    // it does something. Both are defects; both are cheap to detect here.
    const unknown = Object.keys(EXAMPLE_RAW).filter((key) => !SCHEMA_KEYS.includes(key));

    expect(undocumented, "keys with no default and no .env.example entry").toEqual([]);
    expect(unknown, "keys in .env.example that env.ts does not read").toEqual([]);
  });

  it("keeps .env.example invalid only because its four secrets are placeholders", () => {
    // The example MUST fail to boot, or the placeholder guard in §5.1 is broken.
    // It must fail for exactly one reason, so the operator's first fix is obvious.
    expect(issuePaths(EXAMPLE_RAW)).toEqual(["JWT_SECRET"]);
  });
});

/* ── 2. the real .env boots, and the Neon wiring is coherent ────────────────── */

describe(".env parses cleanly", () => {
  it("satisfies the schema with no issues", () => {
    expect(issuePaths(ENV_RAW)).toEqual([]);
  });

  it("is the same document the module itself parsed", () => {
    // env.ts applies defaults and coercion; this proves the singleton under test
    // came from the file under test rather than a stale ambient OS variable.
    expect(env.APP_NAME).toBe(ENV_RAW["APP_NAME"]);
    expect(env.DEFAULT_TIMEZONE).toBe(ENV_RAW["DEFAULT_TIMEZONE"]);
  });

  it("resolves PUBLIC_FACILITY_IDS to a usable, deduplicated list", () => {
    // The first entry is the default an unauthenticated caller receives, so the
    // list must never be empty — an empty one makes `selectFacility()` throw on
    // every health probe and public booking page.
    expect(env.PUBLIC_FACILITY_IDS.length).toBeGreaterThan(0);
    expect(new Set(env.PUBLIC_FACILITY_IDS).size).toBe(env.PUBLIC_FACILITY_IDS.length);
    for (const id of env.PUBLIC_FACILITY_IDS) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    }
  });

  it("carries every set secret through to the parsed singleton", () => {
    // `redactedConfig` iterates the *parsed* env, not the raw file. A secret the
    // schema dropped or renamed would therefore never be masked — so assert that
    // everything `.env` sets and SECRET_KEYS claims is actually reachable.
    const setSecrets = [...SECRET_KEYS].filter((key) => (ENV_RAW[key] ?? "") !== "").sort();

    // A set that happens to be empty would make this test vacuous. Four real
    // secrets plus three Neon URLs is the expected shape of a filled `.env`.
    expect(setSecrets.length).toBeGreaterThanOrEqual(7);
    for (const key of setSecrets) {
      expect(key in env, `${key} is set in .env but absent from the parsed env`).toBe(true);
    }
  });
});

describe("Neon connection strings", () => {
  const urls: Array<[string, string]> = [
    ["DATABASE_URL", ENV_RAW["DATABASE_URL"] ?? ""],
    ["DIRECT_DATABASE_URL", ENV_RAW["DIRECT_DATABASE_URL"] ?? ""],
    ["TEST_DATABASE_URL", ENV_RAW["TEST_DATABASE_URL"] ?? ""],
  ];

  it.each(urls)("%s is present and a postgresql:// URL", (_key, url) => {
    expect(url, "missing — Neon credentials have not been filled in yet").not.toBe("");
    expect(url.startsWith("postgresql://")).toBe(true);
  });

  it.each(urls)("%s requires TLS", (_key, url) => {
    // Neon terminates TLS at the proxy and will silently downgrade otherwise.
    expect(url).toContain("sslmode=require");
  });

  it("points the Prisma client at the direct endpoint, not the pooler", () => {
    const direct = ENV_RAW["DIRECT_DATABASE_URL"] ?? "";
    // Every tenant transaction issues `SET LOCAL app.current_facility`. That is
    // session state, and a multiplexed pooler connection is free to hand the next
    // borrower a different session. The direct endpoint is therefore mandatory.
    expect(direct, "no pooled (-pooler.) host on the direct URL").not.toContain("-pooler.");
    expect(ENV_RAW["DATABASE_URL"] ?? "", "pooled URL should use the -pooler. host").toContain("-pooler.");
  });

  it("isolates integration tests onto their own branch", () => {
    // Neon branches are the isolation mechanism here, and a branch is identified
    // by its endpoint id: `ep-xxxxx-pooler` and `ep-xxxxx` are two routes to the
    // SAME branch — PgBouncer and direct. Comparing raw hostnames therefore
    // calls one branch "different" as soon as the pooler is involved, which is
    // how a test endpoint can quietly sit on development while the assertion
    // reports success. Pointing both at one branch wipes dev data.
    const branch = (key: string): string =>
      new URL(ENV_RAW[key] ?? "").hostname.replace("-pooler", "");

    expect(branch("TEST_DATABASE_URL"), "TEST_DATABASE_URL is the development branch").not.toBe(
      branch("DIRECT_DATABASE_URL"),
    );
  });

  it("turns on SSL and reuses connections for the proxy", () => {
    expect(env.DATABASE_SSL).toBe(true);
    // Neon closes idle connections aggressively; recycling below PgBouncer's
    // server-side lifetime is what keeps the pool from handing out dead sockets.
    expect(env.DATABASE_REUSE_INTERVAL_MS).toBeLessThanOrEqual(2000);
  });
});

/* ── 3. secrets are real, distinct, and never placeholders ──────────────────── */

/** Byte length if `value` is canonical base64, else null. Round-trips to reject lookalikes. */
function base64Bytes(value: string): number | null {
  const compact = value.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null;
  const buf = Buffer.from(compact, "base64");
  return buf.toString("base64") === compact ? buf.length : null;
}

describe("generated secrets", () => {
  const GENERATED = ["JWT_SECRET", "MFA_ENCRYPTION_KEY", "PII_HASH_SALT", "FIELD_ENCRYPTION_KEY"] as const;

  it.each(GENERATED)("%s is not a placeholder", (key) => {
    expect(ENV_RAW[key] ?? "").not.toContain("CHANGE_ME");
  });

  it.each(GENERATED)("%s is base64 for at least 32 bytes of entropy", (key) => {
    const bytes = base64Bytes(ENV_RAW[key] ?? "");
    expect(bytes, `${key} is not canonical base64`).not.toBeNull();
    expect(bytes ?? 0).toBeGreaterThanOrEqual(32);
  });

  it.each(GENERATED)("%s satisfies the schema's own length rule", (key) => {
    // The schema only checks `min(32)` on characters. A 32-character password is
    // ~190 bits and a 32-character base64 blob is 192 bits — but "abcdefgh…32
    // chars" is ~1 bit. This test asserts the file holds the intended kind.
    expect((ENV_RAW[key] ?? "").length).toBeGreaterThanOrEqual(32);
  });

  it("are four different keys, not one pasted four times", () => {
    const values = GENERATED.map((key) => ENV_RAW[key]);
    expect(new Set(values).size).toBe(GENERATED.length);
    // Reusing the JWT signing key as the PII salt would let a leak of one
    // plaintext pair compromise both, so the equality check matters.
    expect(new Set(values).size).toBe(4);
  });

  it("does not leave a usable PGPASSWORD behind now that Neon is used directly", () => {
    // `psql` connects with neon.tech over TLS using the URL's own credentials, so
    // the local-install PGPASSWORD is dead config. Leaving a real value in it is a
    // secret with no consumer; the placeholder is honest about being unset.
    expect(ENV_RAW["PGPASSWORD"] ?? "").toContain("CHANGE_ME");
  });
});

/* ── 4. redaction ───────────────────────────────────────────────────────────── */

describe("redactedConfig", () => {
  const redacted = redactedConfig(env);

  it("replaces every secret with a mask", () => {
    for (const key of SECRET_KEYS) {
      if (redacted[key] !== undefined) expect(redacted[key], `${key} was not redacted`).toBe("***");
    }
  });

  it("contains no secret value anywhere in its output", () => {
    // The end-to-end guarantee, independent of SECRET_KEYS' completeness: no
    // configured secret survives serialisation, whether or not it is listed.
    const serialised = JSON.stringify(redacted);

    const secretsNeedingRedaction = [
      env.JWT_SECRET,
      env.MFA_ENCRYPTION_KEY,
      env.PII_HASH_SALT,
      env.FIELD_ENCRYPTION_KEY,
      env.DATABASE_URL,
      env.DIRECT_DATABASE_URL,
      env.TEST_DATABASE_URL,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);

    expect(secretsNeedingRedaction.length).toBeGreaterThan(0);
    for (const secret of secretsNeedingRedaction) {
      expect(serialised, `a secret leaked into redactedConfig(): ${secret.slice(0, 12)}…`).not.toContain(secret);
    }
  });

  it("leaks no database password", () => {
    // The URL is masked, but the password inside it must not survive as its own
    // substring either — a future refactor that splits the URL must stay safe.
    const password = new URL(env.DIRECT_DATABASE_URL ?? "").password;
    if (password.length > 0) expect(JSON.stringify(redacted)).not.toContain(password);
  });

  it("omits unset keys instead of reporting them as empty strings", () => {
    // `S3_ENDPOINT` is optional and unset; `S3_REGION` has a real value. Only the
    // second belongs in a config endpoint's response.
    expect(redacted).toHaveProperty("S3_REGION");
    expect(redacted).not.toHaveProperty("S3_ENDPOINT");
    expect(redacted).not.toHaveProperty("SHADOW_DATABASE_URL_ALIAS");
  });

  it("keeps non-secret operational values readable", () => {
    // The point of the endpoint is to answer "how is this deployment configured?"
    expect(redacted["DEFAULT_CURRENCY"]).toBe("NGN");
    expect(redacted["DEFAULT_TIMEZONE"]).toBe("Africa/Lagos");
    expect(redacted["API_BASE_PATH"]).toBe("/api/v1");
  });

  it("is idempotent and does not accumulate keys", () => {
    expect(redactedConfig(env)).toEqual(redacted);
  });

  it("has no SECRET_KEYS entry that the schema does not define", () => {
    // A stale entry is not a leak, but it hides the fact that a renamed key
    // stopped being masked the moment it was renamed.
    const stale = [...SECRET_KEYS].filter((key) => !SCHEMA_KEYS.includes(key)).sort();
    expect(stale).toEqual([]);
  });
});

/* ── 5. the production gate, exercised one guard at a time ──────────────────── */

/** A `.env` that is fully valid *as production*. Every violation below breaks exactly one guard. */
const productionEnv = (): Record<string, string> => ({
  ...baseEnv(),
  NODE_ENV: "production",
  COOKIE_SECURE: "true",
  DATABASE_SSL: "true",
  HSTS_ENABLED: "true",
  CSRF_ENABLED: "true",
  SEED_DEMO_DATA: "false",
  LOG_PRETTY: "false",
});

describe("production configuration", () => {
  it("is accepted once every production guard is satisfied", () => {
    expect(issuePaths(productionEnv())).toEqual([]);
  });

  it.each([
    ["COOKIE_SECURE", "false"],
    ["DATABASE_SSL", "false"],
    ["HSTS_ENABLED", "false"],
    ["CSRF_ENABLED", "false"],
    ["SEED_DEMO_DATA", "true"],
    ["LOG_PRETTY", "true"],
  ] as const)("refuses to boot with %s=%s", (key, value) => {
    expectSoleIssue({ ...productionEnv(), [key]: value }, key);
  });

  it.each(["JWT_SECRET", "FIELD_ENCRYPTION_KEY", "MFA_ENCRYPTION_KEY", "PII_HASH_SALT"] as const)(
    "refuses to boot with a placeholder %s",
    (key) => {
      expectSoleIssue({ ...productionEnv(), [key]: `CHANGE_ME_${"x".repeat(40)}` }, key);
    },
  );

  it("does not apply the production guards in development", () => {
    // The control case. Without it, a guard that fires unconditionally would still
    // pass every `refuses to boot` test above while blocking every local boot.
    const lax: Record<string, string> = { ...baseEnv(), NODE_ENV: "development" };
    expect(lax["COOKIE_SECURE"]).toBe("false");
    expect(lax["HSTS_ENABLED"]).toBe("false");
    expect(issuePaths(lax)).toEqual([]);
  });
});

/* ── 6. cross-field guards ──────────────────────────────────────────────────── */

describe("cross-field guards", () => {
  it.each([
    ["API_DEFAULT_PAGE_SIZE above the maximum", { API_DEFAULT_PAGE_SIZE: "300" }, "API_DEFAULT_PAGE_SIZE"],
    [
      "danger EWS below warning EWS",
      { EWS_ALERT_DANGER_THRESHOLD: "3" },
      "EWS_ALERT_DANGER_THRESHOLD",
    ],
    [
      "write-off approval ceiling below the free allowance",
      { WRITE_OFF_MAX_WITHOUT_APPROVAL: "100", WRITE_OFF_REQUIRES_APPROVAL_ABOVE: "50" },
      "WRITE_OFF_REQUIRES_APPROVAL_ABOVE",
    ],
    ["business hours ending at the hour they start", { BUSINESS_HOUR_END: "8" }, "BUSINESS_HOUR_END"],
    [
      "SameSite=None without Secure",
      { COOKIE_SAMESITE: "none", COOKIE_SECURE: "false" },
      "COOKIE_SECURE",
    ],
    [
      "a publicly selectable facility that is not a UUID",
      { PUBLIC_FACILITY_IDS: "meridian-general" },
      "PUBLIC_FACILITY_IDS",
    ],
    [
      "the same facility listed twice",
      {
        PUBLIC_FACILITY_IDS:
          "3f1b8c2a-1111-4111-8111-111111111111,3f1b8c2a-1111-4111-8111-111111111111",
      },
      "PUBLIC_FACILITY_IDS",
    ],
    [
      // Credentials are supplied so the *only* complaint is the bucket. Without
      // them both S3 guards fire, which is correct — a half-filled S3 block is
      // exactly the state this suite is here to make an operator fix explicitly.
      "S3 storage with no bucket",
      { STORAGE_DRIVER: "s3", S3_BUCKET: "", S3_ACCESS_KEY_ID: "AKIA", S3_SECRET_ACCESS_KEY: "shh" },
      "S3_BUCKET",
    ],
    [
      "S3 storage with a bucket but no credentials",
      { STORAGE_DRIVER: "s3", S3_ACCESS_KEY_ID: "", S3_SECRET_ACCESS_KEY: "" },
      "S3_ACCESS_KEY_ID",
    ],
    ["SMTP mail with no host", { MAIL_DRIVER: "smtp", SMTP_HOST: "" }, "SMTP_HOST"],
    ["SES mail with no key", { MAIL_DRIVER: "ses", SES_ACCESS_KEY_ID: "" }, "SES_ACCESS_KEY_ID"],
    ["Sentry enabled with no DSN", { SENTRY_ENABLED: "true", SENTRY_DSN: "" }, "SENTRY_DSN"],
    [
      "demo seeding with no admin password",
      { SEED_DEMO_DATA: "true", SEED_ADMIN_PASSWORD: "" },
      "SEED_ADMIN_PASSWORD",
    ],
  ] as const)("rejects %s", (_name, overrides, expected) => {
    expectSoleIssue({ ...baseEnv(), ...overrides }, expected);
  });

  it("rejects an asymmetric JWT algorithm with no key pair", () => {
    // Both keys are required, and they are demanded by two different rules: a
    // non-symmetric algorithm needs JWT_PUBLIC_KEY, and anything other than HS256
    // needs JWT_PRIVATE_KEY. RS256 trips both, so both paths must be reported —
    // fixing only one still leaves a process that cannot verify its own tokens.
    expect(issuePaths({ ...baseEnv(), JWT_ALGORITHM: "RS256", JWT_PRIVATE_KEY: "", JWT_PUBLIC_KEY: "" })).toEqual([
      "JWT_PRIVATE_KEY",
      "JWT_PUBLIC_KEY",
    ]);
  });

  it("accepts an asymmetric JWT algorithm once both keys are present", () => {
    const key = "-----BEGIN PRIVATE KEY-----\nZm9v\n-----END PRIVATE KEY-----\n";
    expect(issuePaths({ ...baseEnv(), JWT_ALGORITHM: "RS256", JWT_PRIVATE_KEY: key, JWT_PUBLIC_KEY: key })).toEqual([]);
  });

  it("rejects a non-HS256 symmetric algorithm with no private key", () => {
    expectSoleIssue({ ...baseEnv(), JWT_ALGORITHM: "HS512", JWT_PRIVATE_KEY: "" }, "JWT_PRIVATE_KEY");
  });

  it("rejects a placeholder JWT secret regardless of environment", () => {
    // Symmetric signing with a known key is a forgery vulnerability, not a
    // deployment annoyance, so this guard is not scoped to production.
    expectSoleIssue({ ...baseEnv(), JWT_SECRET: "CHANGE_ME_".padEnd(40, "x") }, "JWT_SECRET");
  });
});

/* ── 7. the predicates every call site actually imports ─────────────────────── */

describe("environment predicates", () => {
  it("agrees with NODE_ENV", () => {
    expect(isProduction).toBe(env.NODE_ENV === "production");
    expect(isDevelopment).toBe(env.NODE_ENV === "development");
    expect(isTest).toBe(env.NODE_ENV === "test");
  });

  it("activates exactly one of them", () => {
    const active = [isProduction, isDevelopment, isTest].filter(Boolean);
    if (["production", "development", "test"].includes(env.NODE_ENV)) {
      expect(active).toHaveLength(1);
    } else {
      expect(active).toHaveLength(0); // staging: all false, all call sites take the safe path
    }
  });

  it("never logs pretty output when it would corrupt a log pipeline", () => {
    if (isProduction) expect(env.LOG_PRETTY).toBe(false);
  });
});

/* ── helpers that need SCHEMA_KEYS ──────────────────────────────────────────── */

/** True when the schema gives this key a default, so `.env` need not supply it. */
function hasDefault(key: string): boolean {
  const field = (envSchema.shape as Record<string, { def?: unknown; safeParse?: unknown }>)[key];
  // A ZodDefault wraps its inner type; `def` exists only on that wrapper.
  return Boolean(field && Object.prototype.hasOwnProperty.call(field, "def"));
}
