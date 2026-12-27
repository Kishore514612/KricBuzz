import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto, SignupDto } from './auth.dto';
import { dtoValidationPipe } from '../common/dto-validation.pipe';

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('signup')
  @HttpCode(200)
  signup(@Body(dtoValidationPipe(SignupDto)) body: SignupDto) {
    if (!body) throw new BadRequestException('Request body is required');
    return this.auth.signup(body);
  }

  @Post('login')
  @HttpCode(200)
  login(@Body(dtoValidationPipe(LoginDto)) body: LoginDto) {
    if (!body) throw new BadRequestException('Request body is required');
    return this.auth.login(body);
  }
}
