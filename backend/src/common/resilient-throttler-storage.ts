import { Logger } from '@nestjs/common'
import { ThrottlerStorage } from '@nestjs/throttler'
import { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface'

/**
 * Scale-topology Phase 4 — Redis-backed rate limiting WITHOUT a new point of failure.
 *
 * Wraps the Redis throttler storage (shared buckets across the clustered api
 * instances → one true 60 req/min per client) and falls back to the per-process
 * in-memory storage if Redis errors or times out. Worst case is therefore the
 * exact pre-Phase-4 behaviour (per-process buckets, limit effectively ×N) — a
 * degraded rate-limit, never a 500 on every guarded route.
 */
export class ResilientThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(ResilientThrottlerStorage.name)
  private warnedFallback = false

  constructor(
    private readonly primary: ThrottlerStorage,
    private readonly fallback: ThrottlerStorage,
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    try {
      const record = await this.primary.increment(key, ttl, limit, blockDuration, throttlerName)
      this.warnedFallback = false // Redis is healthy (again)
      return record
    } catch (e) {
      if (!this.warnedFallback) {
        this.warnedFallback = true // log the transition once, not per request
        this.logger.warn(`Redis throttler storage failing — falling back to in-memory: ${e}`)
      }
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName)
    }
  }
}
