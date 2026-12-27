import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { CommentaryService } from './commentary.service';
import { LlmService } from './llm.service';

@Module({
  imports: [DatabaseModule, RealtimeModule],
  providers: [LlmService, CommentaryService],
  exports: [LlmService, CommentaryService],
})
export class AiModule {}
