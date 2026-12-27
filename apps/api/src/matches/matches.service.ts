import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';

interface MatchRow extends QueryResultRow {
  id: string;
  teams: { id: string; name: string }[];
  status: string;
  current_cycle: number;
}

interface BallRow extends QueryResultRow {
  id: string;
  match_id: string;
  seq: string;
  cycle: number;
  innings: number;
  over: number;
  legal_ball: number;
  batter: { id: string; name: string; teamId: string };
  non_striker: { id: string; name: string; teamId: string };
  bowler: { id: string; name: string; teamId: string };
  runs_bat: number;
  extra_type: string | null;
  extra_runs: number;
  wicket_kind: string | null;
  wicket_player: { id: string; name: string; teamId: string } | null;
  commentary: string | null;
  created_at: Date;
}

@Injectable()
export class MatchesService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async list(): Promise<{ matches: unknown[] }> {
    const result = await this.database.query<MatchRow>(
      `SELECT m.id, m.status, m.current_cycle,
              jsonb_build_array(
                jsonb_build_object('id', t1.id, 'name', t1.name),
                jsonb_build_object('id', t2.id, 'name', t2.name)
              ) AS teams
       FROM cricket_match m
       JOIN team t1 ON t1.id = m.team1_id
       JOIN team t2 ON t2.id = m.team2_id
       ORDER BY m.created_at, m.id`,
    );
    return {
      matches: result.rows.map((row) => ({
        id: row.id,
        teams: row.teams,
        status: row.status,
        currentCycle: row.current_cycle,
      })),
    };
  }

  async getBalls(matchId: string, since: number): Promise<{ balls: unknown[] }> {
    const match = await this.database.query(
      'SELECT 1 FROM cricket_match WHERE id = $1',
      [matchId],
    );
    if (!match.rowCount) {
      throw new NotFoundException('Unknown match');
    }

    const result = await this.database.query<BallRow>(
      `SELECT b.id, b.match_id, b.seq, b.cycle, b.innings, b.over, b.legal_ball,
              b.runs_bat, b.extra_type, b.extra_runs, b.wicket_kind,
              b.commentary, b.created_at,
              jsonb_build_object('id', batter.id, 'name', batter.name, 'teamId', batter.team_id) AS batter,
              jsonb_build_object('id', non_striker.id, 'name', non_striker.name, 'teamId', non_striker.team_id) AS non_striker,
              jsonb_build_object('id', bowler.id, 'name', bowler.name, 'teamId', bowler.team_id) AS bowler,
              CASE WHEN dismissed.id IS NULL THEN NULL ELSE
                jsonb_build_object('id', dismissed.id, 'name', dismissed.name, 'teamId', dismissed.team_id)
              END AS wicket_player
       FROM ball b
       JOIN player batter ON batter.id = b.batter_id
       JOIN player non_striker ON non_striker.id = b.non_striker_id
       JOIN player bowler ON bowler.id = b.bowler_id
       LEFT JOIN player dismissed ON dismissed.id = b.wicket_player_id
       WHERE b.match_id = $1 AND b.seq > $2
       ORDER BY b.seq ASC`,
      [matchId, since],
    );
    return {
      balls: result.rows.map((row) => ({
        type: 'ball',
        matchId: row.match_id,
        seq: Number(row.seq),
        cycle: row.cycle,
        innings: row.innings,
        over: row.over,
        legalBall: row.legal_ball,
        batter: row.batter,
        nonStriker: row.non_striker,
        bowler: row.bowler,
        runsBat: row.runs_bat,
        extra: row.extra_type
          ? { type: row.extra_type, runs: row.extra_runs }
          : null,
        wicket: row.wicket_kind
          ? { kind: row.wicket_kind, out: row.wicket_player }
          : null,
        createdAt: row.created_at.toISOString(),
      })),
    };
  }
}

