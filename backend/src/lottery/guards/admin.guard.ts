import { Injectable, CanActivate, ExecutionContext, ForbiddenException, Inject } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../../supabase/supabase.module'

/**
 * Allows the request only if the authenticated user has `users.role = 'admin'`.
 * Mirrors CreatorGuard: trusts the JWT role claim, then falls back to a DB read
 * (a freshly-promoted admin may still carry an old role in their token).
 * Use together with JwtAuthGuard (which populates req.user).
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest()
    const user = req.user
    if (!user?.id) throw new ForbiddenException('Authentication required')
    if (user.role === 'admin') return true

    const { data } = await this.supabase.from('users').select('role').eq('id', user.id).single()
    if (!data || data.role !== 'admin') throw new ForbiddenException('Admin only')
    return true
  }
}
