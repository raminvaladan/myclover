import { Injectable, CanActivate, ExecutionContext, ForbiddenException, Inject } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../../supabase/supabase.module'

@Injectable()
export class CreatorGuard implements CanActivate {
  constructor(@Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest()
    const user = req.user
    if (!user?.id) throw new ForbiddenException('Authentication required')

    // role رو از JWT میخونیم — اگه نبود از DB چک میکنیم
    if (user.role === 'creator' || user.role === 'admin') return true

    // fallback: از DB چک کن (بعد از upgrade، JWT قدیمی هنوز role=user داره)
    const { data } = await this.supabase
      .from('users')
      .select('role')
      .eq('id', user.id)
      .single()

    if (!data || (data.role !== 'creator' && data.role !== 'admin')) {
      throw new ForbiddenException('Only creators can perform this action')
    }
    return true
  }
}
