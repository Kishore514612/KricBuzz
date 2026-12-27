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
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthenticatedUser, JwtAuthGuard } from '../auth/auth.guard';
import { RateLimit, RateLimitGuard } from '../redis/rate-limit.guard';
import { ChatDto } from './chat.dto';
import { ChatService } from './chat.service';
import { dtoValidationPipe } from '../common/dto-validation.pipe';

@Controller('matches/:id/chat')
@UseGuards(JwtAuthGuard, RateLimitGuard)
@RateLimit(5, 10_000)
export class ChatController {
  constructor(@Inject(ChatService) private readonly chat: ChatService) {}

  @Post()
  @HttpCode(200)
  send(
    @Param('id') matchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(dtoValidationPipe(ChatDto)) body: ChatDto,
  ) {
    if (!body) throw new BadRequestException('Request body is required');
    return this.chat.send(matchId, user.id, body.text);
  }
}
