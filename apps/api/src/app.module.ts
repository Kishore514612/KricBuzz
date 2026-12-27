import { Module } from '@nestjs/common';
import { AiModule } from './ai/ai.module';
import { AskController } from './ask/ask.controller';
import { AskService } from './ask/ask.service';
import { AuthModule } from './auth/auth.module';
import { ChatController } from './chat/chat.controller';
import { ChatService } from './chat/chat.service';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { MatchesController } from './matches/matches.controller';
import { MatchesService } from './matches/matches.service';
import { RedisModule } from './redis/redis.module';
import { RealtimeModule } from './realtime/realtime.module';
import { SimulatorController } from './simulator/simulator.controller';
import { SimulatorService } from './simulator/simulator.service';
import { PredictionsController } from './predictions/predictions.controller';
import { PredictionsService } from './predictions/predictions.service';
import { NotificationsController } from './notifications/notifications.controller';
import { PushNotificationService } from './notifications/push-notification.service';
import { InningsSummaryService } from './ai/innings-summary.service';

@Module({
  imports: [AiModule, DatabaseModule, AuthModule, RedisModule, RealtimeModule],
  controllers: [
    HealthController,
    MatchesController,
    SimulatorController,
    PredictionsController,
    AskController,
    ChatController,
    NotificationsController,
  ],
  providers: [
    MatchesService,
    SimulatorService,
    PredictionsService,
    AskService,
    ChatService,
    PushNotificationService,
    InningsSummaryService,
  ],
})
export class AppModule {}

