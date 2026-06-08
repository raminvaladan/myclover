import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator'

export class GenerateWalletDto {
  @IsIn(['platform_fee', 'gas'])
  role: 'platform_fee' | 'gas'

  @IsOptional()
  @IsString()
  label?: string
}

export class SetActiveWalletDto {
  @IsUUID()
  id: string

  @IsIn(['platform_fee', 'gas'])
  role: 'platform_fee' | 'gas'
}

export class DeleteWalletDto {
  @IsUUID()
  id: string

  @IsIn(['platform_fee', 'gas'])
  role: 'platform_fee' | 'gas'
}

export class SweepDto {
  // optional manual amount; when omitted, sweeps (balance − reserve)
  @IsOptional()
  @IsNumber()
  @Min(0.000001)
  amountUsdt?: number
}

export class GasTopupDto {
  @IsString()
  @IsNotEmpty()
  toAddress: string

  @IsNumber()
  @Min(1)
  amountTrx: number
}
