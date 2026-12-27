import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';
import { SimulatorState } from '../simulator/simulator.types';

interface MatchStateRow extends QueryResultRow {
  id: string;
  current_cycle: number;
  simulator_state: SimulatorState;
}

interface PredictionRow extends QueryResultRow {
  id: string;
  match_id: string;
  cycle: number;
  innings: number;
  over: number;
  bucket: string;
  points: number | null;
  created_at: Date;
}

@Injectable()
export class PredictionsService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async save(
    matchId: string,
    userId: string,
    input: { innings: number; over: number; bucket: '0-5' | '6-10' | '11+' },
  ) {
    return this.database.transaction(async (client) => {
      const matchResult = await client.query<MatchStateRow>(
        `SELECT id, current_cycle, simulator_state
         FROM cricket_match WHERE id = $1 FOR UPDATE`,
        [matchId],
      );
      const match = matchResult.rows[0];
      if (!match) throw new NotFoundException('Unknown match');
      const state = match.simulator_state;
      const targetOver = state.overStarted ? state.over + 1 : state.over;
      let predictionCycle = match.current_cycle;
      let allowed =
        input.innings === state.innings &&
        input.over === targetOver &&
        targetOver <= 19;
      if (
        !allowed &&
        state.over === 19 &&
        input.over === 0 &&
        input.innings === (state.innings === 1 ? 2 : 1)
      ) {
        allowed = true;
        if (state.innings === 2) predictionCycle += 1;
      }
      if (!allowed) {
        throw new ConflictException('Prediction window is closed or does not match the next over');
      }
      const result = await client.query<PredictionRow>(
        `INSERT INTO prediction
         (id, user_id, match_id, cycle, innings, over, bucket)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id, match_id, cycle, innings, over) DO NOTHING
         RETURNING id, match_id, cycle, innings, over, bucket, points, created_at`,
        [
          randomUUID(), userId, matchId, predictionCycle,
          input.innings, input.over, input.bucket,
        ],
      );
      if (!result.rowCount) {
        throw new ConflictException('A prediction already exists for this over');
      }
      const prediction = result.rows[0];
      return {
        prediction: {
          id: prediction.id,
          matchId: prediction.match_id,
          cycle: prediction.cycle,
          innings: prediction.innings,
          over: prediction.over,
          bucket: prediction.bucket,
          points: prediction.points,
          createdAt: prediction.created_at.toISOString(),
        },
      };
    });
  }

  async leaderboard(matchId: string) {
    const exists = await this.database.query(
      'SELECT 1 FROM cricket_match WHERE id = $1',
      [matchId],
    );
    if (!exists.rowCount) throw new NotFoundException('Unknown match');
    const result = await this.database.query<{
      id: string;
      name: string;
      points: string;
    }>(
      `SELECT u.id, u.name, COALESCE(SUM(p.points), 0)::text AS points,
              COALESCE(MAX(p.scored_at) FILTER (WHERE p.points > 0), u.created_at) AS reached_at
       FROM app_user u
       LEFT JOIN prediction p ON p.user_id = u.id AND p.match_id = $1
       WHERE u.role = 'fan'
       GROUP BY u.id, u.name, u.created_at
       ORDER BY COALESCE(SUM(p.points), 0) DESC, reached_at ASC, u.id ASC`,
      [matchId],
    );
    return {
      leaderboard: result.rows.map((row, index) => ({
        rank: index + 1,
        userId: row.id,
        name: row.name,
        points: Number(row.points),
      })),
    };
  }
}
