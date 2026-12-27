import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthenticatedUser, JwtAuthGuard } from '../auth/auth.guard';
import { PredictionDto } from './prediction.dto';
import { PredictionsService } from './predictions.service';
import { dtoValidationPipe } from '../common/dto-validation.pipe';

@Controller('matches/:id')
export class PredictionsController {
  constructor(
    @Inject(PredictionsService) private readonly predictions: PredictionsService,
  ) {}

  @Post('predictions')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  savePrediction(
    @Param('id') matchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(dtoValidationPipe(PredictionDto)) body: PredictionDto,
  ) {
    if (!body) throw new BadRequestException('Request body is required');
    return this.predictions.save(matchId, user.id, body);
  }

  @Get('leaderboard')
  getLeaderboard(@Param('id') matchId: string) {
    return this.predictions.leaderboard(matchId);
  }
}
