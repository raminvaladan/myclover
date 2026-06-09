import {
  CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, Type, mixin,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../../supabase/supabase.module'

/**
 * Per-capability gate for admin endpoints — chain it AFTER AdminGuard. Reads the caller's
 * `admin_access` row: the OWNER (is_owner) always passes; every other admin needs the named
 * capability set to `allow`. An `approval`-level (or `block`) admin is denied (403) on a DIRECT
 * API call — which is the whole point: it closes the bypass where an approval-level admin could
 * hit the on-chain endpoint straight from the API. The approval flow runs the action under the
 * APPROVER's session (who holds `allow`), so legitimate approved actions still go through.
 *
 * Parameterized via the NestJS mixin pattern so it can be used as
 *   @UseGuards(JwtAuthGuard, AdminGuard, CapabilityGuard('lotteries.lifecycle'))
 */
export function CapabilityGuard(capability: string): Type<CanActivate> {
  @Injectable()
  class MixinCapabilityGuard implements CanActivate {
    constructor(@Inject(SUPABASE_ADMIN) readonly supabase: SupabaseClient) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
      const req = context.switchToHttp().getRequest()
      const user = req.user
      if (!user?.id) throw new ForbiddenException('Authentication required')

      const { data } = await this.supabase
        .from('admin_access')
        .select('is_owner, permissions')
        .eq('user_id', user.id)
        .maybeSingle()

      if (data?.is_owner) return true
      const state = (data?.permissions as Record<string, string> | null)?.[capability]
      if (state === 'allow') return true

      throw new ForbiddenException('You don’t have permission for this action')
    }
  }
  return mixin(MixinCapabilityGuard)
}
