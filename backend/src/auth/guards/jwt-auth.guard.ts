import { Injectable, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> | Observable<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      // اگه token داره سعی کن decode کن، ولی اگه fail شد block نکن
      const request = context.switchToHttp().getRequest()
      const authHeader = request.headers?.authorization
      if (authHeader?.startsWith('Bearer ')) {
        return (Promise.resolve(super.canActivate(context)) as Promise<boolean>)
          .catch(() => true) // token invalid → ادامه بده بدون user
      }
      return true
    }

    return super.canActivate(context)
  }

  handleRequest(err: any, user: any, _info: any, context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) return user ?? null
    // Always surface a clean 401 (never the raw jwks/passport error): keeps logs
    // quiet and avoids leaking internal auth details to the client.
    if (err || !user) throw new UnauthorizedException()
    return user
  }
}
