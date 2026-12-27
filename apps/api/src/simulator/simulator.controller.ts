import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../auth/auth.decorator';
import { JwtAuthGuard, RolesGuard } from '../auth/auth.guard';
import { SimulateDto } from './simulate.dto';
import { SimulatorService } from './simulator.service';
import { dtoValidationPipe } from '../common/dto-validation.pipe';

@Controller('matches')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class SimulatorController {
  constructor(
    @Inject(SimulatorService) private readonly simulator: SimulatorService,
  ) {}

  @Post(':id/simulate')
  @HttpCode(200)
  simulate(
    @Param('id') matchId: string,
    @Body(dtoValidationPipe(SimulateDto)) body?: SimulateDto,
  ) {
    if (!body) return this.simulator.deliver(matchId);
    if (body.action === 'runs') {
      if (
        typeof body.runs !== 'number' ||
        !Number.isInteger(body.runs) ||
        body.runs < 0 ||
        body.runs > 3
      ) {
        throw new BadRequestException('runs must be an integer from 0 to 3');
      }
      return this.simulator.deliver(matchId, {
        action: 'runs',
        runs: body.runs as 0 | 1 | 2 | 3,
      });
    }
    if (body.action === 'wicket' || body.action === 'four' || body.action === 'six') {
      return this.simulator.deliver(matchId, { action: body.action });
    }
    if (body.action === undefined) return this.simulator.deliver(matchId);
    throw new BadRequestException('Unsupported simulation action');
  }
}
