import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { QueryResultRow } from 'pg';
import { AskQuery, LlmService } from '../ai/llm.service';
import { DatabaseService } from '../database/database.service';

const NO_ANSWER = "I can't answer that from the match data.";

interface MatchCycleRow extends QueryResultRow {
  current_cycle: number;
  innings: number;
}

@Injectable()
export class AskService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(LlmService) private readonly llm: LlmService,
  ) {}

  async answer(matchId: string, question: string): Promise<{ answer: string }> {
    const matchResult = await this.database.query<MatchCycleRow>(
      `SELECT current_cycle, (simulator_state->>'innings')::integer AS innings
       FROM cricket_match WHERE id = $1`,
      [matchId],
    );
    const match = matchResult.rows[0];
    if (!match) throw new NotFoundException('Unknown match');
    const query = await this.llm.classifyQuestion(question);
    if (!query) return { answer: NO_ANSWER };
    return { answer: await this.runQuery(matchId, match.current_cycle, match.innings, query) };
  }

  private async runQuery(
    matchId: string,
    cycle: number,
    currentInnings: number,
    query: AskQuery,
  ): Promise<string> {
    if (query === 'current_score') {
      const result = await this.database.query<{
        batting_team: string;
        striker: string;
        non_striker: string;
        runs: string;
        wickets: string;
        legal_balls: string;
      }>(
        `WITH current_state AS (
           SELECT m.id, m.current_cycle,
                  (m.simulator_state->>'innings')::integer AS innings,
                  m.simulator_state->>'battingTeamId' AS batting_team_id,
                  m.simulator_state->>'strikerId' AS striker_id,
                  m.simulator_state->>'nonStrikerId' AS non_striker_id
           FROM cricket_match m
           WHERE m.id = $1
         )
         SELECT t.name AS batting_team, striker.name AS striker,
                non_striker.name AS non_striker,
                COALESCE(SUM(b.runs_bat + b.extra_runs), 0)::text AS runs,
                COUNT(b.wicket_kind)::text AS wickets,
                COUNT(b.seq) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide'
                                      AND b.extra_type IS DISTINCT FROM 'noball')::text AS legal_balls
         FROM current_state s
         JOIN team t ON t.id = s.batting_team_id
         JOIN player striker ON striker.id = s.striker_id
         JOIN player non_striker ON non_striker.id = s.non_striker_id
         LEFT JOIN ball b ON b.match_id = s.id
                         AND b.cycle = s.current_cycle
                         AND b.innings = s.innings
         GROUP BY t.name, striker.name, non_striker.name`,
        [matchId],
      );
      const row = result.rows[0];
      const legalBalls = Number(row.legal_balls);
      const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
      return `The ${row.batting_team} are batting at ${row.runs}/${row.wickets} after ${overs} overs; ${row.striker} and ${row.non_striker} are at the crease.`;
    }

    if (query === 'run_rate') {
      const result = await this.database.query<{
        runs: string;
        wickets: string;
        legal_balls: string;
      }>(
        `SELECT COALESCE(SUM(runs_bat + extra_runs), 0)::text AS runs,
                COUNT(wicket_kind)::text AS wickets,
                COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide'
                                  AND extra_type IS DISTINCT FROM 'noball')::text AS legal_balls
         FROM ball WHERE match_id = $1 AND cycle = $2 AND innings = $3`,
        [matchId, cycle, currentInnings],
      );
      const runs = Number(result.rows[0].runs);
      const wickets = Number(result.rows[0].wickets);
      const legalBalls = Number(result.rows[0].legal_balls);
      const rate = legalBalls === 0 ? 0 : (runs * 6) / legalBalls;
      return `The run rate is ${rate.toFixed(2)}.`;
    }

    if (query === 'match_progress') {
      const result = await this.database.query<{
        innings: number;
        target: number | null;
        batting_team: string;
        runs: string;
        wickets: string;
        legal_balls: string;
      }>(
        `WITH current_state AS (
           SELECT m.id, m.current_cycle,
                  (m.simulator_state->>'innings')::integer AS innings,
                  (m.simulator_state->>'target')::integer AS target,
                  m.simulator_state->>'battingTeamId' AS batting_team_id
           FROM cricket_match m
           WHERE m.id = $1
         )
         SELECT s.innings, s.target, t.name AS batting_team,
                COALESCE(SUM(b.runs_bat + b.extra_runs), 0)::text AS runs,
                COUNT(b.wicket_kind)::text AS wickets,
                COUNT(b.seq) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide'
                                      AND b.extra_type IS DISTINCT FROM 'noball')::text AS legal_balls
         FROM current_state s
         JOIN team t ON t.id = s.batting_team_id
         LEFT JOIN ball b ON b.match_id = s.id
                         AND b.cycle = s.current_cycle
                         AND b.innings = s.innings
         GROUP BY s.innings, s.target, t.name`,
        [matchId],
      );
      const row = result.rows[0];
      const runs = Number(row.runs);
      const wickets = Number(row.wickets);
      const legalBalls = Number(row.legal_balls);
      const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

      if (row.innings === 1 || row.target === null) {
        const runRate = legalBalls === 0 ? 0 : (runs * 6) / legalBalls;
        return `First innings: ${row.batting_team} are ${runs}/${wickets} after ${overs} overs, with a run rate of ${runRate.toFixed(2)}. There is no target yet.`;
      }

      const runsNeeded = Math.max(row.target - runs, 0);
      const ballsRemaining = Math.max(120 - legalBalls, 0);
      const wicketsInHand = Math.max(10 - wickets, 0);
      const requiredRunRate =
        ballsRemaining === 0 ? null : (runsNeeded * 6) / ballsRemaining;
      const rateText = requiredRunRate === null
        ? 'required run rate is unavailable'
        : `required run rate is ${requiredRunRate.toFixed(2)}`;
      return `Second innings: ${row.batting_team} need ${runsNeeded} runs from ${ballsRemaining} balls with ${wicketsInHand} wickets in hand (target ${row.target}); ${rateText}.`;
    }

    if (query === 'standouts') {
      const [topScorer, bestBowler] = await Promise.all([
        this.topScorer(matchId, cycle),
        this.bestBowler(matchId, cycle),
      ]);
      const highlights: string[] = [];
      if (topScorer && Number(topScorer.runs) > 0) {
        highlights.push(
          `Top scorer: ${topScorer.name} with ${topScorer.runs} runs off ${topScorer.balls_faced} balls.`,
        );
      }
      if (bestBowler && Number(bestBowler.wickets) > 0) {
        highlights.push(
          `Best bowler: ${bestBowler.name} with ${bestBowler.wickets} wickets and ${bestBowler.conceded} runs conceded.`,
        );
      }
      return highlights.length
        ? highlights.join(' ')
        : "There isn't enough batting or bowling data to identify standouts yet.";
    }

    if (query === 'top_scorer') {
      const row = await this.topScorer(matchId, cycle);
      return row
        ? `Top scorer is ${row.name} with ${row.runs} runs off ${row.balls_faced} balls.`
        : NO_ANSWER;
    }

    if (query === 'best_bowler') {
      const row = await this.bestBowler(matchId, cycle);
      return row
        ? `Best bowler is ${row.name} with ${row.wickets} wickets and ${row.conceded} runs conceded.`
        : NO_ANSWER;
    }

    if (query === 'last_over') {
      const result = await this.database.query<{
        innings: number;
        over: number;
        runs: string;
      }>(
        `SELECT innings, over, SUM(runs_bat + extra_runs)::text AS runs
         FROM ball
         WHERE match_id = $1 AND cycle = $2
         GROUP BY innings, over
         HAVING COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide'
                                  AND extra_type IS DISTINCT FROM 'noball') = 6
         ORDER BY innings DESC, over DESC LIMIT 1`,
        [matchId, cycle],
      );
      const row = result.rows[0];
      if (!row) return NO_ANSWER;
      const runs = Number(row.runs);
      const bucket = runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
      return `The most recently completed over was over ${row.over + 1} of innings ${row.innings}: ${runs} runs (${bucket}).`;
    }

    if (query === 'wickets') {
      const result = await this.database.query<{ wickets: string }>(
        `SELECT COUNT(wicket_kind)::text AS wickets
         FROM ball WHERE match_id = $1 AND cycle = $2`,
        [matchId, cycle],
      );
      return `There have been ${result.rows[0].wickets} wickets this cycle.`;
    }

    const result = await this.database.query<{
      fours: string;
      sixes: string;
    }>(
      `SELECT COUNT(*) FILTER (WHERE runs_bat = 4)::text AS fours,
              COUNT(*) FILTER (WHERE runs_bat = 6)::text AS sixes
       FROM ball WHERE match_id = $1 AND cycle = $2`,
      [matchId, cycle],
    );
    return `This cycle has ${result.rows[0].fours} fours and ${result.rows[0].sixes} sixes off the bat.`;
  }

  private async topScorer(matchId: string, cycle: number) {
    const result = await this.database.query<{
      name: string;
      runs: string;
      balls_faced: string;
    }>(
      `SELECT p.name, SUM(b.runs_bat)::text AS runs,
              COUNT(*) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide')::text AS balls_faced
       FROM ball b JOIN player p ON p.id = b.batter_id
       WHERE b.match_id = $1 AND b.cycle = $2
       GROUP BY p.id, p.name
       ORDER BY SUM(b.runs_bat) DESC, balls_faced ASC, p.id ASC
       LIMIT 1`,
      [matchId, cycle],
    );
    const row = result.rows[0];
    return row && Number(row.runs) > 0 ? row : null;
  }

  private async bestBowler(matchId: string, cycle: number) {
    const result = await this.database.query<{
      name: string;
      wickets: string;
      conceded: string;
      legal_balls: string;
    }>(
      `SELECT p.id, p.name,
              COUNT(*) FILTER (WHERE b.wicket_kind IS NOT NULL
                                AND b.wicket_kind <> 'runout')::text AS wickets,
              SUM(b.runs_bat + CASE WHEN b.extra_type IN ('wide', 'noball')
                                    THEN b.extra_runs ELSE 0 END)::text AS conceded,
              COUNT(*) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide'
                                AND b.extra_type IS DISTINCT FROM 'noball')::text AS legal_balls
       FROM ball b JOIN player p ON p.id = b.bowler_id
       WHERE b.match_id = $1 AND b.cycle = $2
       GROUP BY p.id, p.name
       ORDER BY COUNT(*) FILTER (WHERE b.wicket_kind IS NOT NULL
                                 AND b.wicket_kind <> 'runout') DESC,
                SUM(b.runs_bat + CASE WHEN b.extra_type IN ('wide', 'noball')
                                      THEN b.extra_runs ELSE 0 END) ASC,
                COUNT(*) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide'
                                  AND b.extra_type IS DISTINCT FROM 'noball') ASC,
                p.id ASC
       LIMIT 1`,
      [matchId, cycle],
    );
    return result.rows[0] ?? null;
  }
}
