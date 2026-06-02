import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_ADMIN } from '../supabase/supabase.module';

export interface CreateUserData {
  id: string;
  email: string;
  username: string;
  referredBy?: string | null;
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
  ) {}

  async create(data: CreateUserData) {
    const { error } = await this.supabase.from('users').insert({
      id: data.id,
      email: data.email,
      username: data.username,
      referred_by: data.referredBy || null,
      role: 'creator',   // ← همه کاربران جدید creator هستن
      status: 'active',
    });
    if (error) throw new Error(`Create user failed: ${error.message}`);
  }

  async findById(id: string) {
    const { data, error } = await this.supabase
      .from('users')
      .select(
        'id, email, username, role, status, referral_code, social_platform, social_handle, social_followers, creator_verified_at, created_at',
      )
      .eq('id', id)
      .single();

    if (error || !data) throw new NotFoundException('کاربر یافت نشد');
    return data;
  }

  async existsByUsername(username: string): Promise<boolean> {
    const { count } = await this.supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('username', username);
    return (count ?? 0) > 0;
  }

  async findIdByReferralCode(code: string): Promise<string | null> {
    const { data } = await this.supabase
      .from('users')
      .select('id')
      .eq('referral_code', code)
      .single();
    return (data?.id as string) || null;
  }

  async getProfile(userId: string) {
    const { data, error } = await this.supabase
      .from('users')
      .select(
        `id, email, username, role, status,
        referral_code, social_platform, social_handle,
        social_followers, created_at`,
      )
      .eq('id', userId)
      .single();

    if (error || !data) throw new NotFoundException('کاربر یافت نشد');
    return data;
  }
}
