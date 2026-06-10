import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard, ThrottlerStorageService } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import Redis from 'ioredis';
import { APP_GUARD } from '@nestjs/core';
import { ResilientThrottlerStorage } from './common/resilient-throttler-storage';
import { SupabaseModule } from './supabase/supabase.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { LotteryModule } from './lottery/lottery.module';
import { NotificationModule } from './notification/notification.module';
import { FollowModule } from './follow/follow.module';
import { SubscriptionModule } from './subscription/subscription.module';
import { MessageModule } from './message/message.module';
import { BlockModule } from './block/block.module';
import { CommentModule } from './comment/comment.module';
import { WalletModule } from './wallet/wallet.module';
import { AdminFinanceModule } from './admin-finance/admin-finance.module';
import { QueueModule } from './queue/queue.module';
import { AlertsModule } from './alerts/alerts.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // Scale-topology Phase 4: with REDIS_URL set, rate-limit buckets live in Redis and are
    // SHARED across the clustered api instances (ecosystem.config.js) — one true 60 req/min
    // per client instead of 60 per instance. ResilientThrottlerStorage falls back to the
    // per-process in-memory store if Redis is down, so Redis is never a point of failure.
    // Without REDIS_URL this is exactly the old in-memory ThrottlerModule.forRoot config.
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const url = process.env.REDIS_URL;
        let storage: ResilientThrottlerStorage | undefined;
        if (url) {
          const redis = new Redis(url, {
            maxRetriesPerRequest: 1, // fail fast → resilient fallback kicks in
            connectTimeout: 2_000,
            commandTimeout: 1_000,
            retryStrategy: (times) => Math.min(30_000, 1_000 * 2 ** times),
          });
          // swallow socket-level blips (idle ECONNRESET etc.) — ioredis auto-reconnects and
          // ResilientThrottlerStorage covers the gap; without a listener these spam the log
          // as "Unhandled error event".
          redis.on('error', () => {});
          storage = new ResilientThrottlerStorage(
            new ThrottlerStorageRedisService(redis),
            new ThrottlerStorageService(),
          );
        }
        return {
          // THROTTLE_* env knobs (scale-topology Phase 5): defaults unchanged (60 req/min);
          // override for load testing or production tuning without a code change.
          throttlers: [
            {
              ttl: Number(process.env.THROTTLE_TTL_MS || 60_000),
              limit: Number(process.env.THROTTLE_LIMIT || 60),
            },
          ],
          storage,
        };
      },
    }),
    SupabaseModule,
    AuthModule,
    UsersModule,
    LotteryModule,
    NotificationModule,
    FollowModule,
    SubscriptionModule,
    MessageModule,
    BlockModule,
    CommentModule,
    WalletModule,
    AdminFinanceModule,
    QueueModule,
    AlertsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
