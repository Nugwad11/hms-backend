/**
 * Probe: what does an Express 5 route layer actually expose?
 *
 * `recordRoutes()` in `http/middleware/not-found.ts` reads `layer.route.path` and
 * `layer.route.methods`. `router.get(path, handler)` produced no 405, so one of
 * those two is not shaped the way the recorder assumes. This prints the real shape
 * rather than guessing at it again.
 *
 * Run: npx tsx scripts/probe-route-layer.ts
 */
import { Router } from "express";

const router = Router();
router.get("/healthz", (_req, res) => res.send("ok"));
router.post("/today", (_req, res) => res.send("ok"));
router.get("/things/:id", (_req, res) => res.send("ok"));
router.get("/files/*splat", (_req, res) => res.send("ok"));

for (const layer of router.stack ?? []) {
  const candidate = layer as { name?: unknown; path?: unknown; route?: unknown; methods?: unknown };
  const route = candidate.route as
    | { path?: unknown; methods?: unknown; methods_?: unknown; stack?: unknown[] }
    | undefined;
  console.log("--- layer", candidate.name, "path:", JSON.stringify(candidate.path));
  console.log("  route.path       :", JSON.stringify(route?.path));
  console.log("  typeof methods   :", typeof route?.methods, Array.isArray(route?.methods) ? "array" : "not array");
  console.log("  methods          :", JSON.stringify(route?.methods));
  console.log("  methods_         :", JSON.stringify(route?.methods_));
  console.log("  route.stack len  :", route?.stack?.length);
}

process.exit(0);