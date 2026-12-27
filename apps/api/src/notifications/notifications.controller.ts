import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { dtoValidationPipe } from '../common/dto-validation.pipe';
import {
  SubscribePushDto,
  UnsubscribePushDto,
} from './notifications.dto';
import { PushNotificationService } from './push-notification.service';

@Controller('notifications')
export class NotificationsController {
  constructor(
    @Inject(PushNotificationService)
    private readonly notifications: PushNotificationService,
  ) {}

  @Get('public-key')
  publicKey() {
    return { publicKey: this.notifications.publicKey };
  }

  @Post('subscribe')
  @HttpCode(200)
  subscribe(@Body(dtoValidationPipe(SubscribePushDto)) body: SubscribePushDto) {
    return this.notifications.subscribe(body.matchId, body.subscription);
  }

  @Delete('subscribe')
  @HttpCode(200)
  unsubscribe(
    @Body(dtoValidationPipe(UnsubscribePushDto)) body: UnsubscribePushDto,
  ) {
    return this.notifications.unsubscribe(body.subscription);
  }
}
