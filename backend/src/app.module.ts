import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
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
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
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
