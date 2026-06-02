import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  Inject,
  Logger,
} from '@nestjs/common';
import { SupabaseClient } from '@supabase/supabase-js';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { SUPABASE_ADMIN } from '../supabase/supabase.module';
import { RegisterDto, LoginDto, RefreshTokenDto } from './dto/auth.dto';
import { UsersService } from '../users/users.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly usersService: UsersService,
    private readonly cfg: ConfigService,
  ) {}

  async register(dto: RegisterDto) {
    const exists = await this.usersService.existsByUsername(dto.username);
    if (exists) throw new ConflictException('این نام کاربری قبلاً ثبت شده');

    const { data: authData, error: authError } =
      await this.supabase.auth.admin.createUser({
        email: dto.email,
        password: dto.password,
        email_confirm: true,
        user_metadata: { username: dto.username, role: 'creator' }, // ← همه creator
      });

    if (authError) {
      if (authError.message.includes('already registered'))
        throw new ConflictException('این ایمیل قبلاً ثبت شده');
      this.logger.error('Supabase createUser error', authError);
      throw new BadRequestException(authError.message);
    }

    const userId = authData.user.id;

    const referredById = dto.referral_code
      ? await this.usersService.findIdByReferralCode(dto.referral_code)
      : null;

    await this.usersService.create({
      id: userId,
      email: dto.email,
      username: dto.username,
      referredBy: referredById,
    });

    try {
      await this.createWalletForUser(userId);
    } catch (err) {
      this.logger.warn(
        `Wallet creation deferred for ${userId}: ${(err as Error).message}`,
      );
    }

    return {
      message: 'ثبت نام موفق',
      user: { id: userId, email: dto.email, username: dto.username },
    };
  }

  async login(dto: LoginDto) {
    const { data, error } = await this.supabase.auth.signInWithPassword({
      email: dto.email,
      password: dto.password,
    });

    if (error || !data.session)
      throw new UnauthorizedException('ایمیل یا رمز عبور اشتباه است');

    const user = await this.usersService.findById(data.user.id);

    return {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
      },
    };
  }

  async refreshToken(dto: RefreshTokenDto) {
    const { data, error } = await this.supabase.auth.refreshSession({
      refresh_token: dto.refresh_token,
    });
    if (error || !data.session)
      throw new UnauthorizedException('Refresh token نامعتبر است');

    return {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
    };
  }

  async forgotPassword(email: string) {
    await this.supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${this.cfg.get('FRONTEND_URL') || 'http://localhost:3000'}/reset-password`,
    });
    return { message: 'اگر ایمیل شما در سیستم باشد، لینک بازیابی ارسال شد' };
  }

  async resetPassword(userId: string, newPassword: string) {
    const { error } = await this.supabase.auth.admin.updateUserById(userId, {
      password: newPassword,
    });
    if (error)
      throw new BadRequestException('لینک بازیابی نامعتبر یا منقضی شده');
    return { message: 'رمز عبور با موفقیت تغییر کرد' };
  }

  async getMe(userId: string) {
    const user = await this.usersService.findById(userId);
    return {
      id: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
      referral_code: user.referral_code,
      social_platform: user.social_platform,
      social_handle: user.social_handle,
      social_followers: user.social_followers,
      creator_verified_at: user.creator_verified_at,
      created_at: user.created_at,
    };
  }

  async logout(accessToken: string) {
    const { createClient } = await import('@supabase/supabase-js');
    const client = createClient(
      this.cfg.getOrThrow('SUPABASE_URL'),
      this.cfg.getOrThrow('SUPABASE_ANON_KEY'),
      { global: { headers: { Authorization: `Bearer ${accessToken}` } } },
    );
    await client.auth.signOut();
    return { message: 'خروج موفق' };
  }

  private async createWalletForUser(userId: string) {
    const walletUrl =
      this.cfg.get('WALLET_SERVICE_URL') || 'http://localhost:8080';
    await axios.post(
      `${walletUrl}/api/v1/wallets`,
      { coin_type: 195 },
      {
        headers: {
          'X-User-ID': userId,
          'X-Internal-Key':
            this.cfg.get('INTERNAL_API_KEY') || 'lottery-internal-secret-2026',
        },
        timeout: 10_000,
      },
    );
  }
}
