/**
 * `requirePermission` — ADR-005 layer one.
 *
 * The thing being tested is the failure mode, not the happy path. A permission
 * middleware that passes everything is invisible until someone reads a chart they
 * should not have; one that fails everything is noticed within a minute. So the
 * suite spends most of its assertions on rejection, and on the two places a
 * wildcard can quietly widen or narrow access.
 *
 * Every route is mounted the way `router.ts` mounts one — `requestContext` first, so
 * an `AsyncLocalStorage` scope exists, then the guard — because the guard reads the
 * actor out of that scope and a test that fabricated the actor on `req` would be
 * testing a wiring that does not exist.
 */
import express, { type RequestHandler, type Response } from "express";
import request from "supertest";
import { describe, expect, expectTypeOf, it } from "vitest";

import { type Actor, setActor } from "../../platform/db/request-context.js";
import { requireAllPermissions, requireAnyPermission, requirePermission } from "./require-permission.js";
import { requestContext } from "./request-context.js";
import { problem } from "../../test-support/http.js";

const FACILITY = "6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70";

/** An actor holding exactly `permissions`. */
function actorWith(...permissions: string[]): Actor {
  return {
    userId: "b0b0b0b0-0000-4000-8000-000000000001",
    email: "nurse@example.test",
    displayName: "Nkechi Obi",
    facilityId: FACILITY,
    permissions: new Set(permissions),
    sessionId: "c0c0c0c0-0000-4000-8000-000000000002",
  };
}

/**
 * A guard under test, in an app that mirrors production wiring.
 *
 * `actor` is `undefined` for the unauthenticated case, which is a real state here:
 * `authenticate` passes through without setting one when a public route is reachable
 * but this guard is not mounted behind it.
 */
function guarded(actor: Actor | undefined, ...guards: RequestHandler[]): express.Express {
  const app = express();
  app.use(requestContext);
  app.use((_req, _res, next) => {
    if (actor) setActor(actor);
    next();
  });
  app.get("/thing", ...guards, (_req, res: Response) => {
    res.json({ reached: true });
  });
  app.use((err: unknown, _req: express.Request, res: Response, _next: () => void) => {
    const e = err as { status?: number; code?: string; details?: Record<string, unknown> };
    res.status(e.status ?? 500).type("application/problem+json").json({
      code: e.code,
      detail: (err as Error).message,
      errors: e.details,
    });
  });
  return app;
}

/* ---------------------------------------------------------------- no actor */

describe("with no actor on the request", () => {
  it("answers 401 rather than 403, because the caller has not proved who they are", async () => {
    const response = await request(guarded(undefined, requirePermission("lab:read"))).get("/thing");
    expect(response.status).toBe(401);
    expect(problem(response).code).toBe("unauthorized");
  });

  it("names the reason as missing credentials, not a missing permission", async () => {
    // The two are different remediations — "log in" versus "ask an administrator" —
    // and collapsing them into one 403 leaves the user with no action to take.
    const response = await request(guarded(undefined, requirePermission("lab:read"))).get("/thing");
    expect(problem(response).errors).toEqual({ reason: "no_credentials" });
  });

  it("reports the missing actor on every guard, not just the single-permission one", async () => {
    const any = await request(guarded(undefined, requireAnyPermission("lab:read", "lab:write"))).get("/thing");
    const all = await request(guarded(undefined, requireAllPermissions("lab:read", "lab:write"))).get("/thing");
    expect(any.status).toBe(401);
    expect(all.status).toBe(401);
  });
});

/* ------------------------------------------------------------- exact grant */

describe("with the permission held", () => {
  it("passes the request through to the handler", async () => {
    const response = await request(guarded(actorWith("lab:read"), requirePermission("lab:read"))).get("/thing");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ reached: true });
  });

  it("requires every permission under `requireAllPermissions`, not just one", async () => {
    const app = guarded(actorWith("lab:read"), requireAllPermissions("lab:read", "lab:approve"));
    const response = await request(app).get("/thing");
    expect(response.status).toBe(403);
  });

  it("accepts any one of several under `requireAnyPermission`", async () => {
    const app = guarded(actorWith("lab:write"), requireAnyPermission("lab:read", "lab:write"));
    expect((await request(app).get("/thing")).status).toBe(200);
  });

  it("reads the actor from the request scope, not from a value on the request", async () => {
    // Nothing on `req` is consulted, so a downstream middleware cannot smuggle in a
    // more privileged actor by assigning a property.
    const app = express();
    app.use(requestContext);
    app.use((req, _res, next) => {
      (req as unknown as { actor?: string }).actor = "superuser";
      setActor(actorWith("lab:read"));
      next();
    });
    app.get("/thing", requirePermission("billing:write"), (_req, res: Response) => {
      res.json({ reached: true });
    });
    app.use((err: unknown, _req: express.Request, res: Response, _next: () => void) => {
      res.status((err as { status?: number }).status ?? 500).json({ code: (err as { code?: string }).code });
    });
    const response = await request(app).get("/thing");
    expect(response.status).toBe(403);
  });
});

/* ---------------------------------------------------------------- refusal */

describe("with the permission absent", () => {
  it("answers 403, naming what was required", async () => {
    const response = await request(guarded(actorWith("lab:read"), requirePermission("lab:approve"))).get("/thing");
    expect(response.status).toBe(403);
    expect(problem(response).errors).toEqual({ required: "lab:approve" });
  });

  it("does not tell the caller which of several permissions it holds", async () => {
    // The requirement is echoed, not the actor's grants. An endpoint that leaked the
    // difference between "you hold none of these" and "you hold one" would let a user
    // enumerate a role's permissions one probe at a time.
    const response = await request(
      guarded(actorWith("patients:read"), requireAnyPermission("billing:write", "lab:approve")),
    ).get("/thing");
    expect(response.status).toBe(403);
    expect(problem(response).errors).toEqual({ required: "billing:write | lab:approve" });
  });

  it("names only the permissions actually absent from an `all` requirement", async () => {
    const response = await request(
      guarded(actorWith("lab:read", "patients:read"), requireAllPermissions("lab:read", "lab:write", "patients:read")),
    ).get("/thing");
    expect(problem(response).errors).toEqual({ required: "lab:write" });
  });

  it("never reaches the handler", async () => {
    let reached = false;
    const app = express();
    app.use(requestContext);
    app.use((_req, _res, next) => {
      setActor(actorWith());
      next();
    });
    app.get("/thing", requirePermission("admin:manage_users"), (_req, res: Response) => {
      reached = true;
      res.json({});
    });
    app.use((err: unknown, _req: express.Request, res: Response, _next: () => void) => {
      res.status((err as { status?: number }).status ?? 500).json({});
    });
    await request(app).get("/thing");
    expect(reached).toBe(false);
  });
});

/* --------------------------------------------------------------- wildcards */

describe("wildcard permissions", () => {
  it("lets a `module:*` grant satisfy any action in that module", async () => {
    const app = guarded(actorWith("lab:*"), requirePermission("lab:approve"));
    expect((await request(app).get("/thing")).status).toBe(200);
  });

  it("does not let one module's wildcard satisfy another module's action", async () => {
    // The trap: a naive `startsWith` on the prefix would let `lab:*` grant
    // `laboratory:read`, or a permission containing `lab` later in its name.
    const app = guarded(actorWith("lab:*"), requirePermission("billing:write"));
    expect((await request(app).get("/thing")).status).toBe(403);
  });

  it("does not treat a wildcard as a prefix of an unrelated permission", async () => {
    const app = guarded(actorWith("lab:*"), requirePermission("labadmin:read"));
    expect((await request(app).get("/thing")).status).toBe(403);
  });

  it("is not satisfied by a bare module name with no action", async () => {
    const app = guarded(actorWith("lab"), requirePermission("lab:read"));
    expect((await request(app).get("/thing")).status).toBe(403);
  });
});

/* ------------------------------------------------------ factory footgun */

describe("factory construction", () => {
  it("returns a three-argument handler, so Express does not treat it as an error handler", () => {
    // `function anyPermission(_req, _res, next)` — three parameters. A guard declared
    // with two would be installed as error middleware and never run on a 200.
    expect(requirePermission("lab:read").length).toBe(3);
    expect(requireAnyPermission("lab:read").length).toBe(3);
    expect(requireAllPermissions("lab:read").length).toBe(3);
  });

  it("refuses to build a guard from zero permissions", () => {
    // A type-level assertion, because that is where the rule lives. `[string, ...string[]]`
    // as the rest parameter makes `requireAnyPermission()` a compile error; there is no
    // runtime behaviour to observe, since esbuild strips the types and vitest never
    // type-checks. `expectTypeOf` fails `npm run typecheck` if the tuple rest is ever
    // relaxed back to `string[]`, which is exactly the moment the footgun returns.
    expectTypeOf(requireAnyPermission).parameters.toEqualTypeOf<[string, ...string[]]>();
    expectTypeOf(requireAllPermissions).parameters.toEqualTypeOf<[string, ...string[]]>();
  });
});