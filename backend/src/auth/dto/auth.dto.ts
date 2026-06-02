import {
  IsEmail,
  IsString,
  MinLength,
  MaxLength,
  Matches,
  IsOptional,
} from 'class-validator';

export class RegisterDto {
  @IsEmail({}, { message: 'ایمیل معتبر وارد کنید' })
  email: string;

  @IsString()
  @MinLength(8, { message: 'رمز عبور حداقل ۸ کاراکتر باشد' })
  @MaxLength(64, { message: 'رمز عبور حداکثر ۶۴ کاراکتر باشد' })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])/, {
    message: 'رمز عبور باید شامل حرف بزرگ، کوچک، عدد و کاراکتر خاص باشد',
  })
  password: string;

  @IsString()
  @MinLength(3, { message: 'نام کاربری حداقل ۳ کاراکتر' })
  @MaxLength(30, { message: 'نام کاربری حداکثر ۳۰ کاراکتر' })
  @Matches(/^[a-zA-Z0-9_]+$/, {
    message: 'نام کاربری فقط حروف، عدد و _ مجاز است',
  })
  username: string;

  @IsOptional()
  @IsString()
  referral_code?: string;
}

export class LoginDto {
  @IsEmail({}, { message: 'ایمیل معتبر وارد کنید' })
  email: string;

  @IsString()
  @MinLength(1)
  password: string;
}

export class RefreshTokenDto {
  @IsString()
  refresh_token: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  email: string;
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])/, {
    message: 'رمز عبور باید شامل حرف بزرگ، کوچک، عدد و کاراکتر خاص باشد',
  })
  password: string;
}
