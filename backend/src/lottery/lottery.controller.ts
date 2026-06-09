import {
  Controller, Get, Post, Patch, Body, Param,
  Query, UseGuards, HttpCode, HttpStatus,
} from '@nestjs/common'
import { Throttle } from '@nestjs/throttler'
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'
import { CreatorGuard } from './guards/creator.guard'
import { AdminGuard } from './guards/admin.guard'
import { CapabilityGuard } from './guards/capability.guard'
import { CurrentUser } from '../auth/decorators/current-user.decorator'
import { Public } from '../auth/decorators/public.decorator'
import { LotteryService } from './lottery.service'
import { DrawService } from './draw.service'
import {
  CreateLotteryStep1Dto,
  CreateLotteryConfigDto,
  BuyTicketDto,
  UpgradeToCreatorDto,
} from './dto/lottery.dto'

@Controller('lottery')
export class LotteryController {
  constructor(
    private readonly lotteryService: LotteryService,
    private readonly drawService: DrawService,
  ) {}

  // ── Public ──────────────────────────────────────────────────────────────────

  @Get('categories')
  @Public()
  getCategories() {
    return this.lotteryService.getCategories()
  }

  @Get()
  @Public()
  getLotteries(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.lotteryService.getLotteries({ status, category, page, limit })
  }

  @Get(':id')
  @Public()
  getLottery(@Param('id') id: string) {
    return this.lotteryService.getLottery(id)
  }

  // ── Authenticated ───────────────────────────────────────────────────────────

  @Get('me/tickets')
  @UseGuards(JwtAuthGuard)
  getMyTickets(@CurrentUser() user: any) {
    return this.lotteryService.getMyTickets(user.id)
  }

  @Post(':id/tickets')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  buyTicket(
    @CurrentUser() user: any,
    @Param('id') lotteryId: string,
    @Body() dto: BuyTicketDto,
  ) {
    return this.lotteryService.buyTicket(user.id, lotteryId, dto)
  }

  // Poll a "processing" purchase: reserved (confirming) → active (done) → gone (failed).
  @Get('ticket/:ticketId/status')
  @UseGuards(JwtAuthGuard)
  getTicketStatus(@CurrentUser() user: any, @Param('ticketId') ticketId: string) {
    return this.lotteryService.getTicketStatus(user.id, ticketId)
  }

  @Post('upgrade-to-creator')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  upgradeToCreator(@CurrentUser() user: any, @Body() dto: UpgradeToCreatorDto) {
    return this.lotteryService.upgradeToCreator(user.id, dto)
  }

  // ── Creator ─────────────────────────────────────────────────────────────────

  @Get('creator/my-lotteries')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  getMyLotteries(@CurrentUser() user: any) {
    return this.lotteryService.getMyLotteries(user.id)
  }

  @Get('creator/:id/tickets')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  getLotteryTickets(@CurrentUser() user: any, @Param('id') lotteryId: string) {
    return this.lotteryService.getLotteryTickets(lotteryId, user.id)
  }

  @Post('creator/step1')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  @HttpCode(HttpStatus.CREATED)
  createStep1(@CurrentUser() user: any, @Body() dto: CreateLotteryStep1Dto) {
    return this.lotteryService.createStep1(user.id, dto)
  }

  @Patch('creator/:id/step2')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  createStep2(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: CreateLotteryConfigDto,
  ) {
    return this.lotteryService.createStep2(user.id, id, dto)
  }

  @Post('creator/:id/publish')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  @HttpCode(HttpStatus.OK)
  publish(@CurrentUser() user: any, @Param('id') id: string) {
    return this.lotteryService.publish(user.id, id)
  }

  @Post('creator/:id/cancel')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  @HttpCode(HttpStatus.OK)
  cancel(@CurrentUser() user: any, @Param('id') id: string) {
    return this.lotteryService.cancelLottery(user.id, id)
  }

  @Post('creator/:id/draw')
  @UseGuards(JwtAuthGuard, CreatorGuard)
  @HttpCode(HttpStatus.OK)
  creatorDraw(@Param('id') id: string) {
    return this.drawService.executeDraw(id)
  }

  // ── Admin ─────────────────────────────────────────────────────────────────
  // Force the provably-fair draw + on-chain payouts on ANY lottery (reuses the
  // exact same engine creators use). Admin-only AND requires the on-chain
  // `lotteries.lifecycle` capability at `allow` (or owner) — CapabilityGuard closes
  // the direct-API bypass for approval-level admins (their requests run under an
  // approver's session instead).
  @Post('admin/:id/draw')
  @UseGuards(JwtAuthGuard, AdminGuard, CapabilityGuard('lotteries.lifecycle'))
  @HttpCode(HttpStatus.OK)
  adminDraw(@Param('id') id: string) {
    return this.drawService.executeDraw(id)
  }

  // Cancel any draft / empty-active lottery (no funds stranded — see service).
  @Post('admin/:id/cancel')
  @UseGuards(JwtAuthGuard, AdminGuard, CapabilityGuard('lotteries.lifecycle'))
  @HttpCode(HttpStatus.OK)
  adminCancel(@Param('id') id: string) {
    return this.lotteryService.adminCancelLottery(id)
  }
}
