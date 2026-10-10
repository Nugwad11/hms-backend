/**
 * Cryptographic primitives.
 *
 * Four distinct jobs, four distinct constructions:
 *
 *  1. Password hashing — Argon2id. Never reversible, deliberately slow, salted
 *     per password. §5.9: there is no acceptable fallback in a medical system.
 *  2. Searchable PII — HMAC-SHA256 with a server-side salt, so an exact match on
 *     a phone number can be indexed without storing the plaintext there.
 *  3. Field encryption — AES-256-GCM for values that must be decrypted (MFA
 *     seeds). Authenticated, so tampering is detected.
 *  4. Random tokens — `randomBytes`, URL-safe. Used for refresh tokens,
 *     verification tokens and idempotency keys.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import argon2 from "argon2";
import { env } from "../../config/env.js";
import { InternalError } from "../errors/index.js";

/* ------------------------------------------------------------- passwords */

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: env.ARGON2_MEMORY_COST,
  timeCost: env.ARGON2_TIME_COST,
  parallelism: env.ARGON2_PARALLELISM,
} as const;

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    // A malformed hash must read as "wrong password", never as a crash.
    return false;
  }
}

/**
 * Burns roughly the same CPU as a real verification. Called on the
 * "user does not exist" branch of login so response timing does not reveal
 * which emails are registered.
 */
const DUMMY_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHR2YWx1ZQ$Yn5J0h1vQKQ0kQ0hVQ0hVQ0hVQ0hVQ0hVQ0hVQ0hVQ0";

export async function fakeVerify(): Promise<void> {
  await verifyPassword(DUMMY_HASH, "timing-equalisation");
}

/** True when the stored hash was produced with weaker parameters than configured. */
export function needsRehash(hash: string): boolean {
  try {
    return argon2.needsRehash(hash, ARGON2_OPTIONS);
  } catch {
    return true;
  }
}

/**
 * §5.x password policy. Returned as a field-keyed map so the frontend can bind
 * each failure to the right input.
 */
export function checkPasswordPolicy(password: string): Record<string, string> {
  const failures: Record<string, string> = {};

  if (password.length < env.PASSWORD_MIN_LENGTH) {
    failures["password"] = `must be at least ${env.PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > env.PASSWORD_MAX_LENGTH) {
    failures["password"] = `must be at most ${env.PASSWORD_MAX_LENGTH} characters`;
  }
  if (env.PASSWORD_REQUIRE_UPPERCASE && !/[A-Z]/.test(password)) {
    failures["password.uppercase"] = "must contain an uppercase letter";
  }
  if (env.PASSWORD_REQUIRE_LOWERCASE && !/[a-z]/.test(password)) {
    failures["password.lowercase"] = "must contain a lowercase letter";
  }
  if (env.PASSWORD_REQUIRE_NUMBER && !/\d/.test(password)) {
    failures["password.number"] = "must contain a number";
  }
  if (env.PASSWORD_REQUIRE_SYMBOL && !/[^\w\s]/.test(password)) {
    failures["password.symbol"] = "must contain a symbol";
  }

  return failures;
}

export function isPasswordCompliant(password: string): boolean {
  return Object.keys(checkPasswordPolicy(password)).length === 0;
}

/**
 * Compares a candidate password against the stored history.
 * `history` holds hashes only — plaintext is never retained.
 */
export async function matchesPasswordHistory(
  password: string,
  history: readonly string[],
): Promise<boolean> {
  for (const hash of history.slice(0, env.PASSWORD_REUSE_HISTORY)) {
    if (await verifyPassword(hash, password)) return true;
  }
  return false;
}

/* ------------------------------------------------------- searchable PII */

function piiKey(): Buffer {
  return Buffer.from(env.PII_HASH_SALT, "base64");
}

/**
 * Deterministic keyed digest for exact-match lookup on a PII column.
 * Case- and whitespace-normalised by `normalisePhone`/`normaliseEmail` first, so
 * `+234 803 000 0001` and `08030000001` hash alike.
 */
export function piiDigest(value: string): string {
  return createHmac("sha256", piiKey()).update(value.trim().toLowerCase(), "utf8").digest("hex");
}

export function phoneDigest(phone: string | null | undefined): string | null {
  return phone ? piiDigest(normalisePhone(phone)) : null;
}

export function emailDigest(email: string | null | undefined): string | null {
  return email ? piiDigest(email) : null;
}

/**
 * Normalises a phone number for hashing and display.
 * Keeps a leading `+` and digits; strips spaces, dashes, brackets.
 */
export function normalisePhone(phone: string): string {
  const trimmed = phone.trim();
  const plus = trimmed.startsWith("+") ? "+" : "";
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  // A bare 11-digit local number is prefixed with the country dial code.
  if (!plus && digits.length === 11 && digits.startsWith("0")) {
    return `${env.DEFAULT_COUNTRY_DIAL_CODE}${digits.slice(1)}`;
  }
  return `${plus}${digits}`;
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/* ----------------------------------------------------- field encryption */

const ENCRYPTION_KEY = Buffer.from(env.FIELD_ENCRYPTION_KEY, "base64");
const AES_ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

/**
 * AES-256-GCM. Output layout: `v<version>.<iv>.<tag>.<ciphertext>`, all
 * base64url. The version prefix lets a future key rotation be detected at read
 * time rather than at decrypt time.
 */
export function encryptField(plaintext: string): string {
  try {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(AES_ALGORITHM, ENCRYPTION_KEY, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      `v${env.ENCRYPTION_KEY_VERSION}`,
      iv.toString("base64url"),
      tag.toString("base64url"),
      ciphertext.toString("base64url"),
    ].join(".");
  } catch (err) {
    throw new InternalError("Failed to protect a sensitive value.", { cause: err });
  }
}

export function decryptField(payload: string): string {
  try {
    const [version, ivRaw, tagRaw, dataRaw] = payload.split(".");
    if (!version || !ivRaw || !tagRaw || !dataRaw) {
      throw new Error("malformed ciphertext");
    }
    if (version !== `v${env.ENCRYPTION_KEY_VERSION}`) {
      throw new InternalError(
        `Field was encrypted with key version ${version}; this process reads v${env.ENCRYPTION_KEY_VERSION}.`,
      );
    }
    const iv = Buffer.from(ivRaw, "base64url");
    const tag = Buffer.from(tagRaw, "base64url");
    // Node's GCM tag is 16 bytes. Asserting it here means a truncated or
    // re-encoded payload is rejected as malformed instead of silently
    // producing a plausible-looking value.
    if (iv.length !== IV_LENGTH || tag.length !== AUTH_TAG_LENGTH) {
      throw new Error("ciphertext components have the wrong length");
    }
    const decipher = createDecipheriv(AES_ALGORITHM, ENCRYPTION_KEY, iv);
    decipher.setAuthTag(tag);
    // `final()` is what actually verifies the tag: any tampering with the
    // ciphertext, key, IV or tag makes it throw.
    return Buffer.concat([
      decipher.update(Buffer.from(dataRaw, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch (err) {
    if (err instanceof InternalError) throw err;
    throw new InternalError("Failed to read a protected value.", { cause: err });
  }
}

/* -------------------------------------------------------- random tokens */

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Digest used to store a token so a database leak does not yield usable tokens. */
export function tokenDigest(token: string): string {
  return createHmac("sha256", piiKey()).update(token, "utf8").digest("hex");
}

export function sha256(value: string | Buffer): string {
  return createHmac("sha256", piiKey())
    .update(typeof value === "string" ? Buffer.from(value, "utf8") : value)
    .digest("hex");
}

/** Constant-time string comparison for secrets of equal expected length. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Still burn a comparison so the timing does not leak the length difference.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}