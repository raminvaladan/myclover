import { Module, Global } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_CLIENT = 'SUPABASE_CLIENT';
export const SUPABASE_ADMIN = 'SUPABASE_ADMIN';

@Global()
@Module({
  providers: [
    {
      // Client کاربر — محدود به RLS
      provide: SUPABASE_CLIENT,
      inject: [ConfigService],
      useFactory: (cfg: ConfigService): SupabaseClient =>
        createClient(
          cfg.getOrThrow('SUPABASE_URL'),
          cfg.getOrThrow('SUPABASE_ANON_KEY'),
          { auth: { autoRefreshToken: false, persistSession: false } },
        ),
    },
    {
      // Admin client — bypass RLS، فقط server-side
      provide: SUPABASE_ADMIN,
      inject: [ConfigService],
      useFactory: (cfg: ConfigService): SupabaseClient =>
        createClient(
          cfg.getOrThrow('SUPABASE_URL'),
          cfg.getOrThrow('SUPABASE_SERVICE_ROLE_KEY'),
          { auth: { autoRefreshToken: false, persistSession: false } },
        ),
    },
  ],
  exports: [SUPABASE_CLIENT, SUPABASE_ADMIN],
})
export class SupabaseModule {}
