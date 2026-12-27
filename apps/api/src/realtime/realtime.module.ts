import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MatchesService } from '../matches/matches.service';
import { RedisModule } from '../redis/redis.module';
import { RealtimeService } from './realtime.service';

@Module({
  imports: [DatabaseModule, RedisModule],
  providers: [MatchesService, RealtimeService],
  exports: [RealtimeService],
})
export class RealtimeModule {}
