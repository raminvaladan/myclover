// MY CLOVER — generic k6 load probe (scale-topology Phase 5).
//
// One parametrized script for every hot path so runs stay comparable:
//   TARGET   — full URL to hammer            (default: webapp public grid)
//   VUS      — concurrent virtual users      (default: 40)
//   DURATION — test length                   (default: 30s)
//
// Examples (k6 binary lives in .runtime/k6/k6.exe — zip install, MSI avoided):
//   .runtime\k6\k6.exe run -e TARGET=http://localhost:3001/api/lotteries -e VUS=50 tests\load\k6-probe.js
//   .runtime\k6\k6.exe run -e TARGET=http://localhost:3000/api/v1/follow/search?q=clover tests\load\k6-probe.js
//
// NOTE for the backend API (:3000): the global throttler (60 req/min shared via Redis)
// will 429 a load test immediately — set THROTTLE_LIMIT high in backend/.env and
// `pm2 reload clover-api` first, then REMOVE it and reload again after testing.
//
// Numbers measured on the dev host are contention-skewed (k6 competes with the
// services for the same 8 cores) — treat them as RELATIVE (1 vs N instances) and
// as a capacity floor, not a precise ceiling.

import http from 'k6/http'
import { check } from 'k6'

const TARGET = __ENV.TARGET || 'http://localhost:3001/api/lotteries'

export const options = {
  vus: Number(__ENV.VUS || 40),
  duration: __ENV.DURATION || '30s',
  // record, don't abort — we want the full picture including error rates
  thresholds: {
    http_req_failed: [{ threshold: 'rate<0.01', abortOnFail: false }],
  },
}

export default function () {
  const res = http.get(TARGET)
  check(res, { 'status 200': (r) => r.status === 200 })
}
