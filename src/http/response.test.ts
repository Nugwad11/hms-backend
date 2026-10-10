/**
 * The response envelope and its redaction contract.
 *
 * These are the two promises the whole API makes to every client, and neither is
 * visible to a type checker: a success body must be `{ data, meta? }`, and a problem
 * body must never carry a stack trace, a SQL fragment, or a connection string.
 * Asserting them here is what stops a later module from inventing a third shape.
 */
import type { Response } from "express";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AppError,
  BadRequestError,
  ConflictError,
  DatabaseError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError,
  UnprocessableError,
  ValidationError,
  zodIssues,
} from "../platform/errors/index.js";
import {
  accepted,
  created,
  noContent,
  noStore,
  ok,
  problemDocument,
  sendPaginated,
  sendProblem,
} from "./response.js";

/* ------------------------------------------------------------------- harness */

/** Captures what `response.ts` writes, without a socket. */
class FakeResponse {
  readonly headers: Record<string, string> = {};
  statusCode = 200;
  body: unknown;
  contentType: string | undefined;
  ended = false;
  readonly req = { originalUrl: "/api/v1/patients" };

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
    return this;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  type(value: string): this {
    this.contentType = value;
    return this;
  }

  json(payload: unknown): this {
    this.body = payload;
    this.ended = true;
    return this;
  }

  send(payload: unknown): this {
    this.body = payload;
    this.ended = true;
    return this;
  }

  end(): this {
    this.ended = true;
    return this;
  }

  /** The single cast from the harness to Express's `Response`, confined to one method. */
  asExpress(): Response {
    return this as unknown as Response;
  }
}

function res(): FakeResponse {
  return new FakeResponse();
}

function body(r: FakeResponse): Record<string, unknown> {
  return r.body as Record<string, unknown>;
}

/* ------------------------------------------------------------------- success */

describe("success envelope", () => {
  it("wraps data in `{ data }` and omits `meta` when none was given", () => {
    const r = res();
    ok(r.asExpress(), { emrId: "EMR/16/05/0001" });
    expect(r.statusCode).toBe(200);
    expect(Object.keys(body(r))).toEqual(["data"]);
    expect(body(r)["data"]).toEqual({ emrId: "EMR/16/05/0001" });
  });

  it("includes `meta` alongside `data` when meta is given", () => {
    const r = res();
    ok(r.asExpress(), [1, 2], { tookMs: 7 });
    expect(body(r)).toEqual({ data: [1, 2], meta: { tookMs: 7 } });
  });

  it("moves the ETag to the header and strips it from the body", () => {
    const r = res();
    ok(r.asExpress(), { id: 1 }, { etag: 'W/"abc"' });
    expect(r.headers["etag"]).toBe('W/"abc"');
    // A validator that is only in the payload is one no cache will use.
    expect(JSON.stringify(r.body)).not.toContain("etag");
    // An etag-only meta must not leave an empty `meta` object behind.
    expect(Object.keys(body(r))).toEqual(["data"]);
  });

  it("keeps the other meta fields when an ETag is also present", () => {
    const r = res();
    ok(r.asExpress(), { id: 1 }, { etag: 'W/"abc"', tookMs: 3 });
    expect(body(r)["meta"]).toEqual({ tookMs: 3 });
  });

  it("marks a create 201 and sets Location", () => {
    const r = res();
    created(r.asExpress(), { id: "x" }, "/api/v1/patients/x");
    expect(r.statusCode).toBe(201);
    expect(r.headers["location"]).toBe("/api/v1/patients/x");
    expect(body(r)).toEqual({ data: { id: "x" } });
  });

  it("omits Location when the caller has no canonical URL", () => {
    const r = res();
    created(r.asExpress(), { id: "x" });
    expect(r.headers["location"]).toBeUndefined();
  });

  it("marks an accept 202", () => {
    const r = res();
    accepted(r.asExpress(), { jobId: "j" });
    expect(r.statusCode).toBe(202);
    expect(body(r)).toEqual({ data: { jobId: "j" } });
  });

  it("sends 204 with no body at all", () => {
    const r = res();
    noContent(r.asExpress());
    expect(r.statusCode).toBe(204);
    expect(r.body).toBeUndefined();
    expect(r.ended).toBe(true);
  });

  it("passes an already-built paginated envelope through unchanged", () => {
    const r = res();
    const page = { data: [{ id: 1 }], meta: { nextCursor: "c1", hasMore: true, limit: 50 } };
    sendPaginated(r.asExpress(), page);
    expect(body(r)).toEqual(page);
    // The envelope already carries `meta`; wrapping it again would nest it.
    expect(Object.keys(body(r))).toEqual(["data", "meta"]);
  });

  it("forbids caching on every success shape", () => {
    const writes: Array<(r: FakeResponse) => void> = [
      (r) => ok(r.asExpress(), 1),
      (r) => created(r.asExpress(), 1),
      (r) => accepted(r.asExpress(), 1),
      (r) => noContent(r.asExpress()),
      (r) =>
        sendPaginated(r.asExpress(), { data: [], meta: { nextCursor: null, hasMore: false, limit: 50 } }),
    ];

    for (const write of writes) {
      const r = res();
      write(r);
      expect(r.headers["cache-control"]).toContain("no-store");
      expect(r.headers["pragma"]).toBe("no-cache");
    }
  });
});

/* -------------------------------------------------------------------- errors */

describe("problem documents", () => {
  const everyError = [
    new ValidationError("Invalid request body."),
    new BadRequestError("Malformed request."),
    new UnauthorizedError(),
    new ForbiddenError(),
    new NotFoundError("Patient", "EMR/16/05/0001"),
    new ConflictError("Duplicate."),
    new UnprocessableError("Bed is occupied."),
    new RateLimitError(),
    new InternalError("An unexpected error occurred.", {
      cause: new Error("pg: relation does not exist"),
    }),
    new DatabaseError("The database rejected the operation."),
  ];

  it("renders every AppError subclass as a well-formed problem document", () => {
    for (const err of everyError) {
      const doc = problemDocument(err);
      expect(doc.type).toMatch(/^https:\/\/meridian\.health\/problems\//);
      expect(doc.title).toBe(err.code);
      expect(doc.status).toBe(err.status);
      expect(typeof doc.detail).toBe("string");
      expect(doc.code).toBe(err.code);
    }
  });

  it("never leaks a stack trace, a cause, or a SQL fragment", () => {
    const internal = new InternalError("An unexpected error occurred.", {
      cause: new Error(
        "connect ECONNREFUSED 10.0.0.5:5432 — SELECT * FROM patients WHERE emr_id = $1",
      ),
    });
    const serialised = JSON.stringify(problemDocument(internal));
    for (const leak of ["ECONNREFUSED", "SELECT", "10.0.0.5", "patients", "at Object", ".ts:"]) {
      expect(serialised).not.toContain(leak);
    }
  });

  it("turns an arbitrary thrown value into a 500 without echoing it", () => {
    for (const thrown of ["a string", 42, null, undefined, { secret: "hunter2" }]) {
      const doc = problemDocument(thrown);
      expect(doc.status).toBe(500);
      expect(doc.code).toBe("internal_error");
      expect(doc.detail).toBe("An unexpected error occurred.");
      expect(JSON.stringify(doc)).not.toContain("hunter2");
    }
  });

  it("keeps a client error's own message — it was written to be shown", () => {
    expect(problemDocument(new ConflictError("That bed is already assigned.")).detail).toBe(
      "That bed is already assigned.",
    );
  });

  it("adds `instance` and `requestId` only when they are supplied", () => {
    const bare = problemDocument(new NotFoundError("Patient", "X"));
    expect(bare).not.toHaveProperty("instance");
    expect(bare).not.toHaveProperty("requestId");

    const tagged = problemDocument(new NotFoundError("Patient", "X"), "req-123", "/api/v1/patients/X");
    expect(tagged.instance).toBe("/api/v1/patients/X");
    expect(tagged.requestId).toBe("req-123");
  });

  it("renders `details` as `errors` and `issues` verbatim", () => {
    const doc = problemDocument(
      new ValidationError("Invalid request body.", {
        issues: [{ field: "lines.0.strength", message: "Required", code: "custom" }],
        details: { "lines.0.strength": "Required" },
      }),
    );
    expect(doc.errors).toEqual({ "lines.0.strength": "Required" });
    expect(doc.issues).toEqual([{ field: "lines.0.strength", message: "Required", code: "custom" }]);
  });

  it("writes the problem with the right status and content type, and forbids caching", () => {
    const r = res();
    const returned = sendProblem(r.asExpress(), new NotFoundError("Patient", "X"), "req-9");
    expect(returned).toBeInstanceOf(NotFoundError);
    expect(r.statusCode).toBe(404);
    expect(r.contentType).toBe("application/problem+json");
    expect(r.headers["cache-control"]).toContain("no-store");
    expect(body(r)["instance"]).toBe("/api/v1/patients");
    expect(body(r)["requestId"]).toBe("req-9");
  });

  it("maps a NotFoundError's status override to 405 while keeping the resource", () => {
    const doc = problemDocument(
      new NotFoundError("Endpoint", "POST /api/v1/patients", {
        status: 405,
        code: "method_not_allowed",
        details: { allow: "GET" },
      }),
    );
    expect(doc.status).toBe(405);
    expect(doc.code).toBe("method_not_allowed");
    expect(doc.errors).toEqual({ allow: "GET" });
  });
});

/* --------------------------------------------------------------- zod bridge */

describe("Zod failure normalisation", () => {
  it("turns a Zod failure into a 422 with per-field issues", () => {
    const schema = z.object({ emrId: z.string().min(1), age: z.coerce.number().int() });
    const parsed = schema.safeParse({ emrId: "", age: "not-a-number" });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;

    const doc = problemDocument(parsed.error);
    expect(doc.status).toBe(422);
    expect(doc.code).toBe("validation_failed");
    expect((doc.issues ?? []).map((issue) => issue.field).sort()).toEqual(["age", "emrId"]);
    // `details` is the field-keyed shorthand the frontend binds straight to inputs.
    expect(Object.keys(doc.errors ?? {}).sort()).toEqual(["age", "emrId"]);
  });

  it("labels the whole payload `(root)` when the failure is not field-scoped", () => {
    // An array element reports its index; a whole-payload failure reports no path.
    const parsed = z.string().safeParse(1);
    if (parsed.success) throw new Error("expected a validation failure");
    expect(zodIssues(parsed.error)[0]?.field).toBe("(root)");
  });

  it("reports an array element's index as its field", () => {
    const parsed = z.array(z.string()).safeParse(["ok", 1]);
    if (parsed.success) throw new Error("expected a validation failure");
    expect(zodIssues(parsed.error)[0]?.field).toBe("1");
  });

  it("joins a nested path with dots so the frontend can bind to the input", () => {
    const schema = z.object({ lines: z.array(z.object({ strength: z.string() })) });
    const parsed = schema.safeParse({ lines: [{ strength: "ok" }, { strength: 5 }] });
    if (parsed.success) throw new Error("expected a validation failure");
    expect(zodIssues(parsed.error).map((issue) => issue.field)).toContain("lines.1.strength");
  });

  it("keeps the Zod code so a client can branch without parsing the message", () => {
    const parsed = z.object({ age: z.number() }).safeParse({ age: "x" });
    if (parsed.success) throw new Error("expected a validation failure");
    expect(zodIssues(parsed.error)[0]?.code).toBe("invalid_type");
  });
});

/* ------------------------------------------------------------------ noStore */

describe("noStore", () => {
  it("sets both headers — no-cache alone would still permit storage", () => {
    const r = res();
    noStore(r.asExpress());
    expect(r.headers["cache-control"]).toBe("no-store, no-cache, must-revalidate, private");
    expect(r.headers["pragma"]).toBe("no-cache");
  });
});

/* ------------------------------------------------------------- AppError core */

describe("AppError invariants", () => {
  it("uses the class name as the default code and honours an override", () => {
    expect(new NotFoundError("x").code).toBe("not_found");
    expect(new NotFoundError("x", "1", { code: "method_not_allowed" }).code).toBe("method_not_allowed");
  });

  it("marks 4xx as not reportable and 5xx as reportable", () => {
    expect(new ConflictError().reportable).toBe(false);
    expect(new DatabaseError().reportable).toBe(true);
    // An explicit override wins: a 500 caused by bad input is not an incident.
    expect(new InternalError("x", { reportable: false }).reportable).toBe(false);
  });

  it("classifies client vs server errors by status", () => {
    expect(new BadRequestError().isClientError).toBe(true);
    expect(new InternalError().isClientError).toBe(false);
  });

  it("lowercases the code into the problem `type`, so the URL is stable", () => {
    expect(new RateLimitError().toJSON().type).toBe("https://meridian.health/problems/rate_limited");
  });

  it("keeps `cause` for the log without putting it in the JSON", () => {
    const cause = new Error("secret detail");
    const err = new AppError("safe", 500, { cause });
    expect(err.cause).toBe(cause);
    expect(JSON.stringify(err.toJSON())).not.toContain("secret detail");
  });

  it("names itself after the concrete class, not the base", () => {
    expect(new NotFoundError("x").name).toBe("NotFoundError");
    expect(new NotFoundError("x").name).not.toBe("Error");
  });
});
