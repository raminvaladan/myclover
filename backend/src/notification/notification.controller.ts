import { Controller, Get, Post, Param, UseGuards, Inject } from '@nestjs/common'
import { NotificationService } from './notification.service'
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'
import { CurrentUser } from '../auth/decorators/current-user.decorator'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationController {
  constructor(
    private readonly notificationService: NotificationService,
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
  ) {}

  // GET /notifications — همه notifications کاربر (20 تای آخر)
  @Get()
  async getNotifications(@CurrentUser() user: { id: string }) {
    const { data, error } = await this.supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(20)

    if (error) return { data: [] }
    return { data }
  }

  // GET /notifications/unread-count
  @Get('unread-count')
  async getUnreadCount(@CurrentUser() user: { id: string }) {
    const { count } = await this.supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('is_read', false)

    return { count: count ?? 0 }
  }

  // POST /notifications/mark-all-read
  @Post('mark-all-read')
  async markAllRead(@CurrentUser() user: { id: string }) {
    await this.notificationService.markAllRead(user.id)
    return { success: true }
  }

  // POST /notifications/:id/read
  @Post(':id/read')
  async markOneRead(@Param('id') id: string, @CurrentUser() user: { id: string }) {
    await this.supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('id', id)
      .eq('user_id', user.id)

    return { success: true }
  }
}
