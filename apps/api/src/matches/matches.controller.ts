import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  Query,
} from '@nestjs/common';
import { MatchesService } from './matches.service';

@Controller('matches')
export class MatchesController {
  constructor(
    @Inject(MatchesService) private readonly matchesService: MatchesService,
  ) {}

  @Get()
  listMatches() {
    return this.matchesService.list();
  }

  @Get(':id/balls')
  getBalls(@Param('id') id: string, @Query('since') since?: string) {
    const cursor = since ?? '0';
    if (!/^\d+$/.test(cursor)) {
      throw new BadRequestException('since must be a non-negative integer');
    }

    const parsed = Number(cursor);
    if (!Number.isSafeInteger(parsed)) {
      throw new BadRequestException('since must be a non-negative integer');
    }

    return this.matchesService.getBalls(id, parsed);
  }

  @Get(':id/balls/current')
  getCurrentInnings(@Param('id') id: string) {
    return this.matchesService.getCurrentInnings(id);
  }
}

