/**
 * JWT issuing and verification — `jose`, not `jsonwebtoken` (§3.7).
 *
 * The access token is a short-lived bearer credential carrying the minimum a
 * request needs to authorise itself: subject, tenant, session, and a permission
 * digest. It deliberately does NOT carry the full permission list — that is read
 * from the database so a role change takes effect immediately instead of waiting
 * for the token to expire.
 */
import { SignJWT, jwtVerify, errors as joseErrors, type JWTPayload } from "jose";
import { env } from "../../config/env.js";
import { UnauthorizedError } from "../errors/index.js";

export interface AccessTokenClaims {
  /** User UUID. */
  sub: string;
  /** Facility UUID. */
  fac: string;
  /** Session UUID, so revoking a session invalidates its access tokens too. */
  sid: string;
  /** Role keys, for display and for coarse checks. */
  rol: string[];
  /** Permission-set fingerprint; a mismatch with the database invalidates the token. */
  pv: string;
  email: string;
  name: string;
}

export interface DecodedAccessToken {
  claims: AccessTokenClaims;
  payload: JWTPayload;
  expiresAt: Date;
  issuedAt: Date;
}

/* ------------------------------------------------------------- key material */

let signingKey: Uint8Array | null = null;
let verificationKey: Uint8Array | null = null;

function key(): { sign: Uint8Array; verify: Uint8Array } {
  if (!signingKey || !verificationKey) {
    if (env.JWT_ALGORITHM.startsWith("HS")) {
      const secret = new TextEncoder().encode(env.JWT_SECRET);
      signingKey = secret;
      verificationKey = secret;
    } else {
      const priv = env.JWT_PRIVATE_KEY;
      if (!priv) {
        throw new Error(`JWT_PRIVATE_KEY is required for ${env.JWT_ALGORITHM}.`);
      }
      signingKey = new TextEncoder().encode(priv);
      const pub = env.JWT_PUBLIC_KEY;
      if (!pub) throw new Error(`JWT_PUBLIC_KEY is required for ${env.JWT_ALGORITHM}.`);
      verificationKey = new TextEncoder().encode(pub);
    }
  }
  return { sign: signingKey, verify: verificationKey };
}

/* ---------------------------------------------------------------- issue */

export async function issueAccessToken(
  claims: AccessTokenClaims,
  options: { now?: Date; ttlSeconds?: number } = {},
): Promise<string> {
  const now = options.now ?? new Date();
  const ttl = options.ttlSeconds ?? env.ACCESS_TOKEN_TTL_SECONDS;

  return new SignJWT({
    fac: claims.fac,
    sid: claims.sid,
    rol: claims.rol,
    pv: claims.pv,
    email: claims.email,
    name: claims.name,
  })
    .setProtectedHeader({ alg: env.JWT_ALGORITHM, typ: "JWT" })
    .setSubject(claims.sub)
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setIssuedAt(Math.floor(now.getTime() / 1000))
    .setExpirationTime(Math.floor(now.getTime() / 1000) + ttl)
    .setJti(crypto.randomUUID())
    .sign(key().sign);
}

/* ------------------------------------------------------------- verify */

/**
 * Verifies signature, algorithm, issuer and audience.
 *
 * The algorithm is pinned from configuration rather than read from the token
 * header, so an attacker cannot downgrade to `none` or swap in a symmetric key.
 */
export async function verifyAccessToken(token: string): Promise<DecodedAccessToken> {
  try {
    const { payload } = await jwtVerify(token, key().verify, {
      algorithms: [env.JWT_ALGORITHM],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      clockTolerance: 5,
    });

    const sub = payload.sub;
    const fac = payload["fac"];
    const sid = payload["sid"];
    if (typeof sub !== "string" || typeof fac !== "string" || typeof sid !== "string") {
      throw new UnauthorizedError("The access token is missing required claims.");
    }

    const rol = Array.isArray(payload["rol"]) ? (payload["rol"] as unknown[]).map(String) : [];
    const pv = payload["pv"];
    const email = payload["email"];
    const name = payload["name"];

    return {
      claims: {
        sub,
        fac,
        sid,
        rol,
        pv: typeof pv === "string" ? pv : "",
        email: typeof email === "string" ? email : "",
        name: typeof name === "string" ? name : "",
      },
      payload,
      expiresAt: new Date((payload.exp ?? 0) * 1000),
      issuedAt: new Date((payload.iat ?? 0) * 1000),
    };
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    throw mapJoseError(err);
  }
}

function mapJoseError(err: unknown): UnauthorizedError {
  if (err instanceof joseErrors.JWTExpired) {
    return new UnauthorizedError("The access token has expired.", {
      details: { reason: "token_expired" },
    });
  }
  if (err instanceof joseErrors.JWTInvalid) {
    return new UnauthorizedError("The access token is not valid.", {
      details: { reason: "token_invalid" },
    });
  }
  if (err instanceof joseErrors.JWSSignatureVerificationFailed) {
    return new UnauthorizedError("The access token signature is not valid.", {
      details: { reason: "bad_signature" },
    });
  }
  if (err instanceof joseErrors.JWTClaimValidationFailed) {
    return new UnauthorizedError("The access token claims are not valid.", {
      details: { reason: "claim_validation_failed" },
    });
  }
  // Never echo the underlying message — it can describe key material.
  return new UnauthorizedError("The access token could not be verified.");
}

/* ------------------------------------------------- permission fingerprint */

/**
 * A stable digest of the permission set. Compared against the value computed
 * from the database on each authenticated request; a mismatch means the role
 * changed mid-session and the token is rejected with a `session_stale` reason,
 * which makes the client refresh instead of acting on stale authority.
 */
export function permissionFingerprint(permissions: Iterable<string>): string {
  const sorted = [...permissions].sort();
  let hash = 0x811c9dc5;
  for (const p of sorted) {
    for (let i = 0; i < p.length; i += 1) {
      hash ^= p.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 10;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/* ---------------------------------------------------------------- refresh */

/**
 * Refresh tokens are opaque random strings, not JWTs. They are stored hashed and
 * rotated on every use, so a captured token is single-use and a replay is
 * detectable (the predecessor chain shows the reuse).
 */
export function issueRefreshToken(): string {
  return crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
}