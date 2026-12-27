import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { RateLimit, RateLimitGuard } from '../redis/rate-limit.guard';
import { AskDto } from './ask.dto';
import { AskService } from './ask.service';
import { dtoValidationPipe } from '../common/dto-validation.pipe';

@Controller('matches/:id/ask')
@UseGuards(JwtAuthGuard, RateLimitGuard)
@RateLimit(5, 60_000)
export class AskController {
  constructor(@Inject(AskService) private readonly ask: AskService) {}

  @Post()
  @HttpCode(200)
  answer(
    @Param('id') matchId: string,
    @Body(dtoValidationPipe(AskDto)) body: AskDto,
  ) {
    if (!body) throw new BadRequestException('Request body is required');
    return this.ask.answer(matchId, body.question);
  }
}
