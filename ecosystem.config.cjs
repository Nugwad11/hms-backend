/**
 * PM2 process definition — ADR-015 "deployment without containers".
 *
 * Release cycle on the target host (native Windows, no Docker):
 *
 *   npm run db:deploy        # prisma migrate deploy  (one-shot, not PM2)
 *   npm run build            # tsc -p tsconfig.build.json → dist/
 *   pm2 reload ecosystem.config.cjs   # graceful drain, wait_ready
 *
 * `server.ts` calls `process.send?.("ready")` once the port is bound, so PM2 is
 * configured with `wait_ready: true` — startup is only "up" when the listener is
 * live, and `pm2 reload` drains traffic before killing the old process.
 *
 * Secrets: PM2 inherits the parent environment, and the app's dotenv loader
 * uses precedence `real OS env > .env.<NODE_ENV> > .env > defaults`
 * (guide §5.4, `override: false`), so production secrets are injected through
 * the OS/PM2 environment rather than a file on disk. Do NOT copy credentials
 * into this file; only environment-neutral settings live here.
 */
module.exports = {
  apps: [
    {
      name: "meridian-hms-backend",
      script: "dist/server.js",
      cwd: __dirname,

      // Fork, one instance. The rate limiter keeps its budget in a per-process
      // in-memory store and sessions/JWTs do not need shared IPC state, but the
      // shared-IP login budget is sized per process — raising `instances` splits
      // that budget without a shared store. Scale by enlarging this box's
      // capacity first; if clustering is truly needed, revisit after the rate
      // limiter moves to a shared counter.
      exec_mode: "fork",
      instances: 1,

      // server.ts signals PM2 once the listener is bound.
      wait_ready: true,
      listen_timeout: 30000,

      // server.ts drains requests on SIGTERM and force-exits on a second
      // signal; give the drain enough headroom before PM2 escalates to SIGKILL.
      kill_timeout: 15000,

      restart_delay: 2000,
      max_restarts: 10,
      exp_backoff_restart_delay: 100,
      max_memory_restart: "512M",

      merge_logs: true,
      time: true,
      out_file: "logs/meridian-out.log",
      error_file: "logs/meridian-error.log",

      env: {
        NODE_ENV: "production",
      },
    },
  ],
};