import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { passportJwtSecret } from 'jwks-rsa';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(cfg: ConfigService) {
    const supabaseUrl = cfg.getOrThrow('SUPABASE_URL');

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // Supabase JWKS endpoint — کلیدهای عمومی ECC رو برمیگردونه.
      // کلیدِ امضای Supabase به‌ندرت عوض می‌شود؛ آن را ۲۴ ساعت کش می‌کنیم تا هر چند
      // دقیقه دوباره واکشی نشود (واکشیِ مجددِ همزمان + سقفِ نرخِ پایین، توکن‌های معتبر
      // را رد می‌کرد → خطاهای Unauthorized تناوبی). امنیت کم نمی‌شود: امضا و انقضا
      // همچنان کامل بررسی می‌شوند؛ توکن با kidِ جدید همچنان cache-miss و واکشی می‌شود.
      secretOrKeyProvider: passportJwtSecret({
        cache: true,
        cacheMaxEntries: 5,
        cacheMaxAge: 24 * 60 * 60 * 1000, // 24h
        rateLimit: true,
        jwksRequestsPerMinute: 10,
        jwksUri: `${supabaseUrl}/auth/v1/.well-known/jwks.json`,
      }),
      algorithms: ['ES256', 'RS256'],
    });
  }

  async validate(payload: any) {
    if (!payload?.sub) throw new UnauthorizedException();
    return {
      id: payload.sub,
      email: payload.email,
      role: payload.user_metadata?.role || 'user',
      username: payload.user_metadata?.username,
    };
  }
}
