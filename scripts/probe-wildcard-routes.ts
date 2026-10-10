/**
 * Probe: how does Express 5 (path-to-regexp v8) match a path parameter that spans
 * slashes, and what does a named wildcard capture?
 *
 * Written because `not-found.ts`'s `matches()` compares route patterns segment-wise,
 * and EMR ids in this system are `EMR/16/05/0001` — four segments. A `:name` segment
 * matches exactly one, so a segment-wise comparison cannot decide whether such a route
 * answers `DELETE /patients/EMR/16/05/0001`, and an `Allow` header that is right only
 * by luck is worse than none.
 *
 * Also pins two things `matches()` now depends on: whether a trailing slash is
 * significant (Express defaults `strict routing` off, so it should not be), and what a
 * multi-segment wildcard puts in `req.params` — which is how the patients module will
 * have to read an EMR id back out.
 */
import express from "express";

const PATTERNS = [
  "/patients/:emrId",
  "/patients/*emrId",
  "/patients/{*emrId}",
  "/patients/:emrId{/*rest}",
] as const;

const REQUESTS = [
  "/patients",
  "/patients/",
  "/patients/abc",
  "/patients/abc/",
  "/patients/abc//",
  "/patients/EMR/16/05/0001",
  "/patients/EMR/16/05/0001/",
  "/patients/a/b",
] as const;

/** Mounts one pattern and reports, per request path, the status and captured param. */
async function probePattern(pattern: string): Promise<void> {
  const router = express.Router();
  let captured: string = "(not reached)";
  router.get(pattern, (req, res) => {
    // A multi-segment wildcard arrives as an array; path-to-regexp v8 joins the
    // elements with a comma, so the raw value is not the original path text.
    captured = JSON.stringify(req.params);
    res.json({ ok: true });
  });

  const app = express();
  app.use(router);
  app.use((_req, res) => {
    res.status(404).json({});
  });

  const server = app.listen(0);
  const { port } = server.address() as { port: number };
  const rows: string[] = [];
  try {
    for (const path of REQUESTS) {
      captured = "(not reached)";
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual" });
      await response.arrayBuffer();
      const outcome = response.status === 404 ? "404" : `${response.status}  ${captured}`;
      rows.push(`  ${path.padEnd(28)} ${outcome}`);
    }
  } finally {
    server.close();
  }

  console.log(`\n${pattern}`);
  console.log(rows.join("\n"));
}

for (const pattern of PATTERNS) {
  await probePattern(pattern);
}