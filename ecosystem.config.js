/**
 * MY CLOVER — PM2 process topology (scale-topology plan, Phase 1).
 *
 *   clover-api    → N clustered NestJS instances SHARING port :3000 (Node cluster
 *                   round-robins connections). APP_ROLE=api disables the queue worker
 *                   and all schedulers in these processes — they serve HTTP only.
 *   clover-worker → exactly ONE fork-mode instance (APP_ROLE=worker): pgmq queue
 *                   worker + lottery/alerts/treasury schedulers, no HTTP listener.
 *                   Handlers are idempotent (atomic claims, visibility timeout), so
 *                   even a crash/kill here is recovered safely on restart.
 *
 * Usage (after `cd backend && npm run build`):
 *   pm2 start ecosystem.config.js      # start everything
 *   pm2 ls                             # status
 *   pm2 logs clover-api                # tail logs (also: clover-worker)
 *   pm2 reload clover-api              # ZERO-DOWNTIME deploy of a new build
 *   pm2 restart clover-worker          # worker has no traffic — plain restart is fine
 *   pm2 scale clover-api <N>           # change API instance count live
 *   pm2 stop all / pm2 delete all      # stop / remove
 *
 * API_INSTANCES defaults to 4 — sized for the current 8-core / 8 GB dev-host so the
 * webapp (:3001), Go wallet service (:8080), and the OS keep headroom. On a dedicated
 * production server raise it toward the core count ($env:API_INSTANCES=8 before
 * `pm2 start`, or `pm2 scale clover-api 8` live).
 *
 * Phase-1 known trade-off (fixed in Phase 4 with Redis): @nestjs/throttler buckets are
 * per-process, so the effective rate-limit for one client is up to N× the configured
 * 60 req/min until throttler storage moves to Redis.
 */
const path = require('path')

const BACKEND = path.join(__dirname, 'backend')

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
  ],
}
