/**
 * MY CLOVER — PM2 process topology (scale-topology plan, Phases 1–2).
 *
 *   clover-api    → N clustered NestJS instances SHARING port :3000 (Node cluster
 *                   round-robins connections). APP_ROLE=api disables the queue worker
 *                   and all schedulers in these processes — they serve HTTP only.
 *   clover-worker → exactly ONE fork-mode instance (APP_ROLE=worker): pgmq queue
 *                   worker + lottery/alerts/treasury schedulers, no HTTP listener.
 *                   Handlers are idempotent (atomic claims, visibility timeout), so
 *                   even a crash/kill here is recovered safely on restart.
 *   clover-web    → N clustered Next.js instances SHARING port :3001 (`next start`
 *                   via next's bin so cluster mode can wrap it). Serves the LAST
 *                   `next build` — rebuild before reload to ship webapp changes.
 *                   Phase-2 note: the process-local TTL cache in /api/lotteries +
 *                   /api/stats is per-instance now (correctness unchanged — TTL-bounded;
 *                   hit-rate splits across instances until Redis L2 in Phase 4).
 *   clover-wallet → the Go wallet service binary (:8080), fork ×1 under PM2 for
 *                   autorestart/logs/resurrect. PM2 only RUNS it (interpreter:none);
 *                   rebuild stays `go build` per run_cmd.txt. It reads config.yaml +
 *                   the network flag AT STARTUP — `pm2 restart clover-wallet` after
 *                   changing either (network-switcher P3 is restart-based by design).
 *   clover-redis  → Microsoft Garnet (Redis-protocol server, scale-topology Phase 4)
 *                   on 127.0.0.1:6379 — shared rate-limit buckets (backend throttler)
 *                   + shared cache L2 (webapp). LOCALHOST-ONLY bind; --lua needed by
 *                   the throttler's EVAL script. Binary lives in .runtime/garnet
 *                   (gitignored; framework-dependent → needs the .NET 10 runtime).
 *                   Everything degrades gracefully if it's down (in-memory fallback).
 *
 * Usage (backend: `cd backend && npm run build` · webapp: `cd webapp && npx next build`):
 *   pm2 start ecosystem.config.js      # start everything
 *   pm2 ls                             # status
 *   pm2 logs clover-api                # tail logs (also: clover-worker, clover-web)
 *   pm2 reload clover-api              # ZERO-DOWNTIME deploy of a new backend build
 *   pm2 reload clover-web              # ZERO-DOWNTIME deploy of a new webapp build
 *   pm2 restart clover-worker          # worker has no traffic — plain restart is fine
 *   pm2 scale clover-api <N>           # change instance count live (also clover-web)
 *   pm2 stop all / pm2 delete all      # stop / remove
 *
 * API_INSTANCES defaults to 4 and WEB_INSTANCES to 2 — sized for the current
 * 8-core / 8 GB dev-host so the Go wallet service (:8080) and the OS keep headroom.
 * On a dedicated production server raise toward the core count
 * ($env:API_INSTANCES=8 before `pm2 start`, or `pm2 scale clover-api 8` live).
 *
 * Phase 4 (done): with REDIS_URL set (backend/.env + webapp/.env.local), rate-limit
 * buckets and the lotteries/stats cache L2 are SHARED across instances via clover-redis.
 * If clover-redis is down everything degrades gracefully to per-process behaviour.
 */
const path = require('path')

const BACKEND = path.join(__dirname, 'backend')
const WEBAPP = path.join(__dirname, 'webapp')

module.exports = {
  apps: [
    {
      name: 'clover-api',
      cwd: BACKEND, // ConfigModule reads backend/.env relative to cwd
      script: 'dist/main.js',
      exec_mode: 'cluster',
      instances: Number(process.env.API_INSTANCES || 4),
      env: { NODE_ENV: 'production', APP_ROLE: 'api' },
      wait_ready: true, // main.ts sends 'ready' only after listen() → zero-downtime reloads
      listen_timeout: 15000,
      kill_timeout: 10000, // grace for in-flight HTTP requests on reload/stop
      max_memory_restart: '600M',
      time: true, // timestamp prefix in pm2 logs
    },
    {
      name: 'clover-worker',
      cwd: BACKEND,
      script: 'dist/main.js',
      exec_mode: 'fork',
      instances: 1, // keep at 1 — idempotency makes >1 safe, but 1 avoids redundant polling
      env: { NODE_ENV: 'production', APP_ROLE: 'worker' },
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
      max_memory_restart: '800M', // Next.js instances are heavier than the NestJS ones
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
  ],
}
