/**
 * `validate` — the boundary between an untrusted request and a typed handler.
 *
 * The behaviour under test is the asymmetry the file header commits to: **query is
 * stripped, body and params are strict**. It is worth its own suite because the two
 * halves pull in opposite directions and the wrong one is easy to write by accident:
 * a strict query schema breaks every future frontend that sends a parameter this
 * server has not heard of, and a lenient body schema silently discards a field the
 * user typed because its name was misspelled.
 *
 * Every read of a response body goes through `body<T>()` rather than `response.body`,
 * because supertest declares `body` as `any` and `no-unsafe-member-access` will not
 * let an assertion check a property the compiler cannot see. Naming the shape per
 * test is the point: a response that stops matching becomes a type error.
 */
import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { body } from "../../test-support/http.js";
import { validate } from "./validate.js";

/** What the echo handler below returns. */
interface Echoed {
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  body: unknown;
}

/** What the local error handler below returns instead of a problem document. */
interface RenderedFailure {
  code?: string;
  issues?: { field: string; code: string; message: string }[];
  errors?: Record<string, unknown>;
}

/** The echoed handler's three views of the request. */
function echoed(response: request.Response): Echoed {
  return body<Echoed>(response);
}

/** The fields the local error handler copied out of the thrown error. */
function rendered(response: request.Response): RenderedFailure {
  return body<RenderedFailure>(response);
}

/**
 * A minimal app whose only job is to echo what the handler sees.
 *
 * Built per-test with the schemas under test, so the assertions are about
 * `validate` and not about any real route.
 */
function echoApp(schemas: Parameters<typeof validate>[0]): Express {
  const app = express();
  app.use(express.json());
  const echo: RequestHandler = (req, res) => {
    res.json({ params: req.params, query: req.query, body: req.body });
  };
  // Express 5's path-to-regexp v8 removed the `:id?` optional-parameter syntax and
  // rejects it outright at registration time, so "with an id" and "without" are two
  // routes. The guard is attached per route rather than once with `app.use`, because
  // `app.use("/echo/:id")` would run only for paths under that prefix and would never
  // see `/echo`. One `validate(...)` instance on both routes is safe: it closes over the
  // schemas and holds no per-request state.
  const guard = validate(schemas);
  app.all("/echo", guard, echo);
  app.all("/echo/:id", guard, echo);
  // `validate` reports through `next(err)`, and the tests assert the raw rejection
  // rather than a rendered problem document — the renderer has its own suite.
  app.use((err: unknown, _req: Request, res: Response, _next: () => void) => {
    const failure = err as {
      status?: number;
      code?: string;
      issues?: { field: string; code: string; message: string }[];
      details?: Record<string, unknown>;
    };
    res.status(failure.status ?? 500).json({
      code: failure.code,
      issues: failure.issues,
      errors: failure.details,
    });
  });
  return app;
}

/* ---------------------------------------------------------------- query */

describe("query validation", () => {
  const query = z
    .object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      cursor: z.string().optional(),
    })
    .strip();

  it("coerces a string query into the number the schema declares", async () => {
    const response = await request(echoApp({ query })).get("/echo?limit=25");
    expect(response.status).toBe(200);
    // Without the swap this would be `"25"`, and `limit + 1` would be `"251"`.
    expect(echoed(response).query).toEqual({ limit: 25 });
  });

  it("applies the schema default when the parameter is absent", async () => {
    const response = await request(echoApp({ query })).get("/echo");
    expect(echoed(response).query).toEqual({ limit: 50 });
  });

  it("drops an unrecognised query parameter instead of rejecting the request", async () => {
    // A browser link or a newer frontend will send keys this server does not know.
    // Rejecting the whole request turns a harmless addition into an outage.
    const response = await request(echoApp({ query })).get("/echo?limit=10&futureFlag=1&trace=abc");
    expect(response.status).toBe(200);
    expect(echoed(response).query).toEqual({ limit: 10 });
  });

  it("rejects a query value outside the declared range, naming the field", async () => {
    const response = await request(echoApp({ query })).get("/echo?limit=5000");
    expect(response.status).toBe(422);
    expect(rendered(response).code).toBe("validation_failed");
    expect(rendered(response).issues).toEqual([expect.objectContaining({ field: "limit" })]);
  });

  it("rejects a non-numeric query value rather than coercing it to NaN", async () => {
    const response = await request(echoApp({ query })).get("/echo?limit=many");
    expect(response.status).toBe(422);
    expect(rendered(response).errors).toHaveProperty("limit");
  });

  it("overrides Express's read-only `query` getter instead of throwing on it", async () => {
    // Express 5 defines `req.query` on `Request.prototype` with a getter and no
    // setter. `req.query = parsed` therefore throws `TypeError` under ESM, so a
    // plain assignment would 500 every query-validated route in the app. What has to
    // survive is the *shadowing*, not the value: an own data property on the instance
    // is what a later read resolves to, and the prototype getter must not get a
    // chance to re-parse the raw URL and undo the swap.
    const app = express();
    let firstRead: unknown;
    let secondRead: unknown;
    let descriptor: PropertyDescriptor | undefined;
    app.get("/q", validate({ query }), (req: Request, res: Response) => {
      descriptor = Object.getOwnPropertyDescriptor(req, "query");
      firstRead = req.query;
      secondRead = req.query;
      res.json({ query: req.query });
    });

    const response = await request(app).get("/q?limit=7");
    expect(response.status).toBe(200);
    expect(firstRead).toEqual({ limit: 7 });
    // A stable identity proves the prototype getter was shadowed, not merely outrun:
    // the getter re-parses on every access, so two reads would not be the same object.
    expect(secondRead).toBe(firstRead);
    // The key assertion is that the own property is a *data* property. Reading
    // `descriptor.get` directly would trip eslint's `unbound-method` rule, which reads
    // an accessor as a function detached from its object, so the presence of the key
    // is checked instead: `defineProperty` with `value` produces no `get`/`set` keys.
    expect(descriptor).toBeDefined();
    expect(descriptor !== undefined && "get" in descriptor).toBe(false);
    expect(descriptor !== undefined && "value" in descriptor).toBe(true);
    expect(descriptor?.writable).toBe(true);
    expect(descriptor?.enumerable).toBe(true);
  });
});

/* ----------------------------------------------------------------- body */

describe("body validation", () => {
  const body_ = z
    .object({
      emrId: z.string().min(4),
      age: z.coerce.number().int().nonnegative(),
    })
    .strict();

  it("accepts a well-formed body and hands the handler the parsed values", async () => {
    const response = await request(echoApp({ body: body_ }))
      .post("/echo")
      .send({ emrId: "EMR/16/05/0001", age: 44 });
    expect(response.status).toBe(200);
    expect(echoed(response).body).toEqual({ emrId: "EMR/16/05/0001", age: 44 });
  });

  it("rejects an unknown key, because a typo'd field is a silently lost value", async () => {
    // `emr_id` instead of `emrId`: a stripped body would discard the number the user
    // typed and store a patient with no identifier at all.
    const response = await request(echoApp({ body: body_ }))
      .post("/echo")
      .send({ emrId: "EMR/16/05/0001", emr_id: "x" });
    expect(response.status).toBe(422);
    expect(rendered(response).code).toBe("validation_failed");
  });

  it("names every missing required field so a form can highlight them", async () => {
    const response = await request(echoApp({ body: body_ })).post("/echo").send({});
    expect(response.status).toBe(422);
    const fields = (rendered(response).issues ?? []).map((issue) => issue.field).sort();
    expect(fields).toEqual(["age", "emrId"]);
  });

  it("reports the location as the request body, so the message names the input", async () => {
    // `age` is supplied so the only failure is `emrId`: a test that leaves a second
    // required field out asserts on the *first* issue while actually measuring the
    // count, and passes for the wrong reason if Zod ever reorders them.
    const response = await request(echoApp({ body: body_ })).post("/echo").send({ emrId: "x", age: 44 });
    expect(rendered(response).issues).toEqual([
      expect.objectContaining({ field: "emrId", code: "too_small", message: expect.stringContaining("4 characters") }),
    ]);
  });
});

/* --------------------------------------------------------------- params */

describe("param validation", () => {
  const params = z.object({ id: z.uuid() });

  it("accepts a well-formed parameter", async () => {
    const response = await request(echoApp({ params }))
      .get("/echo/6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70");
    expect(response.status).toBe(200);
  });

  it("rejects a parameter that is not the declared shape", async () => {
    const response = await request(echoApp({ params })).get("/echo/not-a-uuid");
    expect(response.status).toBe(422);
    expect(rendered(response).issues).toEqual([expect.objectContaining({ field: "id" })]);
  });
});

/* ------------------------------------------------------- fixed order, headers */

describe("several locations at once", () => {
  const params = z.object({ id: z.uuid() });
  const query = z.object({ limit: z.coerce.number().int().default(10) }).strip();
  const body_ = z.object({ note: z.string().min(1) }).strict();

  it("validates every location, not just the first", async () => {
    const app = echoApp({ params, query, body: body_ });
    const good = await request(app)
      .post("/echo/6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70?limit=5")
      .send({ note: "ok" });
    expect(good.status).toBe(200);
    expect(body<Echoed>(good)).toEqual({
      params: { id: "6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70" },
      query: { limit: 5 },
      body: { note: "ok" },
    });

    const badBody = await request(app)
      .post("/echo/6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70?limit=5")
      .send({ note: "" });
    expect(badBody.status).toBe(422);
  });

  it("reports params before query, and query before body, so the first failure is stable", async () => {
    // A form shows the first thing the user must fix. Reporting a random one
    // depending on object key order would move the message between releases.
    const app = echoApp({ params, query, body: body_ });
    const response = await request(app).post("/echo/not-a-uuid?limit=0").send({ note: "" });
    expect(response.status).toBe(422);
    expect(rendered(response).issues?.[0]?.field).toBe("id");
  });

  it("replaces the header set rather than merging into it", async () => {
    const headers = z.object({ "x-clinic-id": z.uuid() }).strip();
    const app = express();
    app.get("/h", validate({ headers }), (req: Request, res: Response) => {
      res.json({ headers: req.headers });
    });

    const response = await request(app).get("/h").set("X-Clinic-Id", "6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70");
    expect(response.status).toBe(200);
    // `host` and friends are gone: a stripped header object must not keep entries
    // the schema did not recognise, or a handler reading it sees stale keys.
    const seen = body<{ headers: Record<string, unknown> }>(response).headers;
    expect(Object.keys(seen)).toEqual(["x-clinic-id"]);
  });
});

/* ----------------------------------------------------------- no schemas */

describe("no schemas declared", () => {
  it("passes the request straight through", async () => {
    const response = await request(echoApp({})).post("/echo").send({ anything: true });
    expect(response.status).toBe(200);
    expect(echoed(response).body).toEqual({ anything: true });
  });
});

/* --------------------------------------------------- nested field paths */

describe("issue paths", () => {
  it("joins a nested path with dots so the frontend can bind to the input", async () => {
    const lines = z.object({ lines: z.array(z.object({ strength: z.string().min(1) })) }).strict();
    const response = await request(echoApp({ body: lines }))
      .post("/echo")
      .send({ lines: [{ strength: "5mg" }, { strength: "" }] });
    expect(response.status).toBe(422);
    expect(rendered(response).issues?.[0]?.field).toBe("lines.1.strength");
  });
});

/* ------------------------------------------------ helper used by tests */

describe("middleware construction", () => {
  it("returns a three-argument handler, so Express does not mistake it for an error handler", () => {
    // Express decides "is this an error handler?" purely by `fn.length === 4`. A
    // two- or three-argument validation guard would be skipped by the router on the
    // error path, so a failed validation would hang instead of 422-ing.
    const handler: RequestHandler = validate({ query: z.object({}).strip() });
    expect(handler.length).toBe(3);
  });
});
