import {
  IsString, IsOptional, IsInt, IsArray,
  IsUUID, Min, Max, IsDateString, MinLength, MaxLength,
  ValidateNested, IsNumber,
} from 'class-validator'
import { Type } from 'class-transformer'

// ── Winner config ─────────────────────────────────────────────────────────────

export class WinnerConfigDto {
  @IsNumber()
  @Min(1)
  place: number

  @IsNumber()
  @Min(0)
  @Max(100)
  percent: number
}

// ── Step 1: Basic info ────────────────────────────────────────────────────────

export class CreateLotteryStep1Dto {
  @IsString() @MinLength(3) @MaxLength(200)
  title: string

  @IsOptional() @IsString() @MaxLength(2000)
  description?: string

  @IsOptional() @IsString()
  cover_image?: string

  @IsOptional() @IsUUID()
  category_id?: string

  @IsOptional() @IsArray() @IsString({ each: true })
  tags?: string[]
}

// ── Step 2: Config (time-based only) ─────────────────────────────────────────

export class CreateLotteryConfigDto {
  @IsInt() @Min(1)
  ticket_price: number

  @IsOptional() @IsInt() @Min(1)
  max_tickets?: number

  @IsInt() @Min(1) @Max(50)
  winner_count: number

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WinnerConfigDto)
  winners_config: WinnerConfigDto[]

  @IsDateString()
  ends_at: string
}

// ── Buy ticket ────────────────────────────────────────────────────────────────

export class BuyTicketDto {
  @IsOptional() @IsString()
  referral_code?: string
}

// ── Creator upgrade ───────────────────────────────────────────────────────────

export class UpgradeToCreatorDto {
  @IsOptional() @IsString()
  social_platform?: string

  @IsOptional() @IsString()
  social_handle?: string

  @IsOptional() @IsInt() @Min(0)
  social_followers?: number
}
