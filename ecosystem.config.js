/**
 * MY CLOVER — PM2 process topology.
 *
 * Backend migration cutover (Phase 3, 2026-07-04): the API + background worker are now the
 * **ASP.NET Core** apps (`backend-dotnet/`), replacing the original NestJS backend. NestJS is
 * NOT deleted — it is retained in git as reference/fallback (see the LEGACY block below).
 *
 *   clover-api    → `Clover.Api` (.NET 10, Kestrel) on :5080, fork ×1. Kestrel is highly
 *                   concurrent inside one process (no Node-style cluster needed), and the
 *                   api-side worker-heartbeat MONITOR assumes a single instance — keep it ×1.
 *                   Serves /api/v1/* natively; nothing proxies to NestJS anymore.
 *                   Env MUST be Development so appsettings.Development.json (connection string,
 *                   Supabase keys, wallet internal key — all gitignored) loads.
 *   clover-worker → `Clover.Worker` (.NET 10 generic host), fork ×1: pgmq queue consumer +
 *                   on-chain handlers (draw/ticket/subscription) + schedulers (draw/alerts/
 *                   treasury/heartbeat). Reads DOTNET_ENVIRONMENT (NOT ASPNETCORE_). Exactly ONE
 *                   consumer — handlers are idempotent (atomic claims + pgmq visibility timeout),
 *                   so a crash/kill is recovered safely on restart. Wallet timeout is 60s here
 *                   (on-chain transfers), vs the api's 10s.
 *   clover-web    → N clustered Next.js instances SHARING port :3001 (`next start` via next's
 *                   bin so cluster mode can wrap it). Serves the LAST `next build` — rebuild
 *                   before reload to ship webapp changes. It talks to the API via
 *                   NEXT_PUBLIC_API_URL=http://localhost:5080 (webapp/.env.local; the code-level
 *                   fallback is now :5080 too). The process-local TTL cache in /api/lotteries +
 *                   /api/stats is per-instance (TTL-bounded; hit-rate splits across instances
 *                   until Redis L2).
 *   clover-wallet → the Go wallet service binary (:8080), fork ×1. PM2 only RUNS it
 *                   (interpreter:none); rebuild stays `go build`. It reads config.yaml + the
 *                   network flag AT STARTUP — `pm2 restart clover-wallet` after changing either.
 *   clover-redis  → Microsoft Garnet (Redis-protocol) on 127.0.0.1:6379 — shared rate-limit
 *                   buckets + shared cache L2 (webapp). LOCALHOST-ONLY bind; --lua for the
 *                   throttler EVAL. Everything degrades gracefully if it's down.
 *
 * Build before (re)start:
 *   .NET   : cd backend-dotnet && dotnet build Clover.slnx -c Debug   # produces the dll paths below
 *   webapp : cd webapp && npx next build
 * Usage:
 *   pm2 start ecosystem.config.js      # start everything
 *   pm2 ls                             # status
 *   pm2 logs clover-api                # tail logs (also: clover-worker, clover-web)
 *   pm2 restart clover-api             # .NET is fork mode — plain restart (brief blip, no users pre-launch)
 *   pm2 reload clover-web              # ZERO-DOWNTIME deploy of a new webapp build (Node cluster)
 *   pm2 restart clover-worker          # worker has no HTTP traffic — plain restart is fine
 *   pm2 save                           # persist the process list so `pm2 resurrect` restores it on boot
 *   pm2 stop all / pm2 delete all      # stop / remove
 *
 * WEB_INSTANCES defaults to 2 — sized for the current 8-core / 8 GB dev-host so the Go wallet
 * service (:8080) and the OS keep headroom. The .NET api/worker are single-instance by design.
 *
 * With REDIS_URL set (backend-dotnet appsettings + webapp/.env.local) the rate-limit buckets and
 * the lotteries/stats cache L2 are SHARED across web instances via clover-redis; if it's down,
 * everything degrades gracefully to per-process behaviour.
 */
const path = require('path')

const WEBAPP = path.join(__dirname, 'webapp')
const API_DOTNET = path.join(__dirname, 'backend-dotnet', 'src', 'Clover.Api')
const WORKER_DOTNET = path.join(__dirname, 'backend-dotnet', 'src', 'Clover.Worker')
// The .NET SDK muxer. Full path so `pm2 resurrect` on boot doesn't depend on the session PATH.
const DOTNET = 'C:\\Program Files\\dotnet\\dotnet.exe'

module.exports = {
  apps: [
    {
      name: 'clover-api',
      cwd: API_DOTNET, // content root — appsettings.json (Urls :5080) + appsettings.Development.json (secrets) live here
      script: path.join(API_DOTNET, 'bin', 'Debug', 'net10.0', 'Clover.Api.dll'),
      interpreter: DOTNET, // run the dll via the dotnet muxer (not a Node script)
      exec_mode: 'fork', // Kestrel manages its own concurrency; PM2 cluster mode is Node-only
      instances: 1, // keep ×1 — the api-side heartbeat monitor is a singleton
      env: { ASPNETCORE_ENVIRONMENT: 'Development', ASPNETCORE_URLS: 'http://localhost:5080' },
      kill_timeout: 10000, // grace for in-flight HTTP requests on restart/stop
      max_memory_restart: '600M',
      time: true, // timestamp prefix in pm2 logs
    },
    {
      name: 'clover-worker',
      cwd: WORKER_DOTNET, // content root for appsettings*.json (worker reads DOTNET_ENVIRONMENT)
      script: path.join(WORKER_DOTNET, 'bin', 'Debug', 'net10.0', 'Clover.Worker.dll'),
      interpreter: DOTNET,
      exec_mode: 'fork',
      instances: 1, // exactly ONE queue consumer + scheduler owner (idempotency makes a restart safe)
      env: { DOTNET_ENVIRONMENT: 'Development' },
      kill_timeout: 30000, // let in-flight on-chain jobs settle; pgmq VT recovers the rest
      max_memory_restart: '600M',
      time: true,
    },
    {
      name: 'clover-web',
      cwd: WEBAPP, // next reads .env.local + .next build output relative to cwd
      script: 'node_modules/next/dist/bin/next', // a JS entry, so cluster mode can wrap it
      args: 'start -p 3001',
      exec_mode: 'cluster',
      instances: Number(process.env.WEB_INSTANCES || 2),
      env: { NODE_ENV: 'production' },
      kill_timeout: 10000,
      max_memory_restart: '800M', // Next.js instances are heavier than the .NET ones
      time: true,
    },
    {
      name: 'clover-wallet',
      cwd: path.join(__dirname, 'crypto-wallet-service'), // config.yaml lives here
      script: 'wallet_service.exe',
      interpreter: 'none', // native binary, not a Node script
      exec_mode: 'fork',
      instances: 1, // single custodial-key holder — never scale this one
      kill_timeout: 15000,
      max_memory_restart: '400M',
      time: true,
    },
    {
      name: 'clover-redis',
      cwd: path.join(__dirname, '.runtime', 'garnet'),
      script: 'GarnetServer.exe',
      // localhost-only + Lua (throttler EVAL) + memory sized for cache/rate-limit duty
      args: '--bind 127.0.0.1 --port 6379 --lua -m 256m -i 16m',
      interpreter: 'none',
      exec_mode: 'fork',
      instances: 1,
      kill_timeout: 5000, // pure cache — nothing durable to flush
      max_memory_restart: '700M',
      time: true,
    },

    /*
     * ─── LEGACY (reference / fallback): original NestJS backend ───────────────────────────────
     * Retained in git per the 2026-07-04 decision (kept as reference/fallback, NOT deleted).
     * NO LONGER part of the running topology — clover-api/clover-worker (.NET) above replace it.
     * To fall back to NestJS: `cd backend && npm run build`, paste these two objects into `apps`
     * (remove the .NET ones), repoint webapp NEXT_PUBLIC_API_URL back to http://localhost:3000,
     * `cd webapp && npx next build`, then `pm2 restart ecosystem.config.js && pm2 save`.
     *
     * { name: 'clover-api', cwd: path.join(__dirname, 'backend'), script: 'dist/main.js',
     *   exec_mode: 'cluster', instances: Number(process.env.API_INSTANCES || 4),
     *   env: { NODE_ENV: 'production', APP_ROLE: 'api' }, wait_ready: true, listen_timeout: 15000,
     *   kill_timeout: 10000, max_memory_restart: '600M', time: true },
     * { name: 'clover-worker', cwd: path.join(__dirname, 'backend'), script: 'dist/main.js',
     *   exec_mode: 'fork', instances: 1, env: { NODE_ENV: 'production', APP_ROLE: 'worker' },
     *   kill_timeout: 30000, max_memory_restart: '600M', time: true },
     * ──────────────────────────────────────────────────────────────────────────────────────────
     */
  ],
}
