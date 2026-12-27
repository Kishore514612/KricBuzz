import { Inject, Injectable, Logger } from '@nestjs/common';
import { QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';
import { LlmService, InningsSummaryFacts } from './llm.service';

export interface InningsSummaryMessage {
  type: 'summary';
  cycle: number;
  innings: number;
  text: string;
  highlights: [string, string, string];
}

interface InningsBallRow extends QueryResultRow {
  batting_team: string;
  batter_id: string;
  batter_name: string;
  runs_bat: number;
  extra_runs: number;
  extra_type: string | null;
  wicket_kind: string | null;
}

interface BatterStats {
  id: string;
  name: string;
  runs: number;
  ballsFaced: number;
}

@Injectable()
export class InningsSummaryService {
  private readonly logger = new Logger(InningsSummaryService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(LlmService) private readonly llm: LlmService,
  ) {}

  async create(
    matchId: string,
    fallback: InningsSummaryMessage,
  ): Promise<InningsSummaryMessage> {
    let rows: InningsBallRow[];
    try {
      const stored = await this.database.query<InningsBallRow>(
        `SELECT team.name AS batting_team, batter.id AS batter_id,
                batter.name AS batter_name, ball.runs_bat, ball.extra_runs,
                ball.extra_type, ball.wicket_kind
         FROM ball
         JOIN player batter ON batter.id = ball.batter_id
         JOIN team ON team.id = batter.team_id
         WHERE ball.match_id = $1 AND ball.cycle = $2 AND ball.innings = $3
         ORDER BY ball.seq`,
        [matchId, fallback.cycle, fallback.innings],
      );
      rows = stored.rows;
    } catch (error) {
      this.logger.error(
        'Unable to load stored innings data; using the simulator template.',
        error instanceof Error ? error.message : String(error),
      );
      return fallback;
    }
    if (!rows.length) return fallback;

    const facts = this.buildFacts(rows);
    const summaryFallback = this.template(fallback, facts);
    try {
      const text = await this.llm.summarizeInnings(facts);
      return { ...summaryFallback, text };
    } catch (error) {
      this.logger.warn(
        `AI innings summary unavailable; using stored-data template (${error instanceof Error ? error.message : String(error)}).`,
      );
      return summaryFallback;
    }
  }

  private buildFacts(rows: InningsBallRow[]): InningsSummaryFacts {
    const batterStats = new Map<string, BatterStats>();
    let runs = 0;
    let wickets = 0;
    let legalBalls = 0;
    let fours = 0;
    let sixes = 0;

    for (const row of rows) {
      runs += row.runs_bat + row.extra_runs;
      if (row.wicket_kind) wickets += 1;
      if (row.extra_type !== 'wide' && row.extra_type !== 'noball') legalBalls += 1;
      if (row.runs_bat === 4) fours += 1;
      if (row.runs_bat === 6) sixes += 1;

      const batter = batterStats.get(row.batter_id) ?? {
        id: row.batter_id,
        name: row.batter_name,
        runs: 0,
        ballsFaced: 0,
      };
      batter.runs += row.runs_bat;
      if (row.extra_type !== 'wide') batter.ballsFaced += 1;
      batterStats.set(row.batter_id, batter);
    }

    const topScorer = [...batterStats.values()]
      .filter((batter) => batter.runs > 0)
      .sort(
        (left, right) =>
          right.runs - left.runs ||
          left.ballsFaced - right.ballsFaced ||
          left.id.localeCompare(right.id),
      )[0];
    const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
    return {
      battingTeam: rows[0].batting_team,
      runs,
      wickets,
      legalBalls,
      overs,
      runRate: ((runs * 6) / Math.max(1, legalBalls)).toFixed(2),
      topScorer: topScorer
        ? {
            name: topScorer.name,
            runs: topScorer.runs,
            ballsFaced: topScorer.ballsFaced,
          }
        : null,
      fours,
      sixes,
    };
  }

  private template(
    fallback: InningsSummaryMessage,
    facts: InningsSummaryFacts,
  ): InningsSummaryMessage {
    return {
      ...fallback,
      text: `${facts.battingTeam} finished on ${facts.runs}/${facts.wickets} after ${facts.overs} overs.`,
      highlights: [
        `Score: ${facts.runs}/${facts.wickets} after ${facts.overs} overs.`,
        facts.topScorer
          ? `Top scorer: ${facts.topScorer.name} (${facts.topScorer.runs} runs from ${facts.topScorer.ballsFaced} balls).`
          : 'No batter scored runs off the bat.',
        `${facts.fours} ${facts.fours === 1 ? 'four' : 'fours'} and ${facts.sixes} ${facts.sixes === 1 ? 'six' : 'sixes'} were hit.`,
      ],
    };
  }
}
