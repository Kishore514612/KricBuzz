import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnApplicationShutdown,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PoolClient, QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';
import { CommentaryService } from '../ai/commentary.service';
import { BallDto, PlayerDto } from '../matches/ball.types';
import { RealtimeService } from '../realtime/realtime.service';
import { RedisService } from '../redis/redis.service';
import { PushNotificationService } from '../notifications/push-notification.service';
import {
  InningsSummaryMessage,
  InningsSummaryService,
} from '../ai/innings-summary.service';
import { ForcedDelivery, SimulatorState } from './simulator.types';

interface MatchRow extends QueryResultRow {
  id: string;
  team1_id: string;
  team2_id: string;
  current_cycle: number;
  simulator_state: SimulatorState;
}

interface PlayerRow extends QueryResultRow {
  id: string;
  name: string;
  team_id: string;
  batting_order: number;
}

interface DeliveryOutcome {
  runsBat: number;
  extraType: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  extraRuns: number;
  wicketKind: 'bowled' | 'caught' | 'lbw' | 'runout' | null;
}

@Injectable()
export class SimulatorService implements OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RedisService) private readonly redis: RedisService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(CommentaryService) private readonly commentary: CommentaryService,
    @Inject(PushNotificationService)
    private readonly notifications: PushNotificationService,
    @Inject(InningsSummaryService)
    private readonly inningsSummary: InningsSummaryService,
  ) {}

  start(): void {
    if (this.timer) return;
    this.running = true;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), 2000);
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
  }

  async deliver(
    matchId: string,
    forced?: ForcedDelivery,
  ): Promise<{ ball: BallDto }> {
    const result = await this.database.transaction(async (client) => {
      const matchResult = await client.query<MatchRow>(
        `SELECT id, team1_id, team2_id, current_cycle, simulator_state
         FROM cricket_match WHERE id = $1 FOR UPDATE`,
        [matchId],
      );
      const match = matchResult.rows[0];
      if (!match) throw new NotFoundException('Unknown match');

      const state = match.simulator_state;
      if (state.over >= 20) {
        throw new BadRequestException('Match state has no deliverable over');
      }
      const roster = await this.players(client, state.battingTeamId, state.bowlingTeamId);
      const battingPlayers = roster.filter((player) => player.teamId === state.battingTeamId);
      const bowlingPlayers = roster.filter((player) => player.teamId === state.bowlingTeamId);
      const striker = this.requirePlayer(battingPlayers, state.strikerId);
      const nonStriker = this.requirePlayer(battingPlayers, state.nonStrikerId);
      const bowler = this.requirePlayer(bowlingPlayers, state.bowlerId);
      const outcome = this.outcome(forced);
      const legal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
      const legalBall = state.legalBall + (legal ? 1 : 0);
      const wicketPlayerId = outcome.wicketKind
        ? outcome.wicketKind === 'runout' && Math.random() < 0.5
          ? nonStriker.id
          : striker.id
        : null;
      const wicketPlayer = wicketPlayerId
        ? this.requirePlayer(battingPlayers, wicketPlayerId)
        : null;
      const createdAt = new Date();
      const seqResult = await client.query<{ seq: string }>(
        'SELECT (COALESCE(MAX(seq), 0) + 1)::text AS seq FROM ball WHERE match_id = $1',
        [matchId],
      );
      const seq = Number(seqResult.rows[0].seq);
      const ball: BallDto = {
        type: 'ball',
        matchId,
        seq,
        cycle: match.current_cycle,
        innings: state.innings,
        over: state.over,
        legalBall,
        batter: striker,
        nonStriker,
        bowler,
        runsBat: outcome.runsBat,
        extra: outcome.extraType
          ? { type: outcome.extraType, runs: outcome.extraRuns }
          : null,
        wicket: outcome.wicketKind && wicketPlayer
          ? { kind: outcome.wicketKind, out: wicketPlayer }
          : null,
        createdAt: createdAt.toISOString(),
      };

      await client.query(
        `INSERT INTO ball
         (id, match_id, seq, cycle, innings, over, legal_ball, batter_id,
          non_striker_id, bowler_id, runs_bat, extra_type, extra_runs,
          wicket_kind, wicket_player_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          randomUUID(), matchId, seq, match.current_cycle, state.innings,
          state.over, legalBall, striker.id, nonStriker.id, bowler.id,
          outcome.runsBat, outcome.extraType, outcome.extraRuns,
          outcome.wicketKind, wicketPlayerId, createdAt,
        ],
      );

      const totalRuns = outcome.runsBat + outcome.extraRuns;
      state.inningsRuns += totalRuns;
      state.overRuns += totalRuns;
      state.overStarted = true;
      state.legalBall = legalBall;

      if (outcome.wicketKind && wicketPlayerId) {
        state.inningsWickets += 1;
        state.dismissedIds.push(wicketPlayerId);
        const nextBatter = battingPlayers.find(
          (player) => player.battingOrder === state.nextBatterOrder,
        );
        state.nextBatterOrder += 1;
        if (nextBatter) {
          if (wicketPlayerId === state.strikerId) state.strikerId = nextBatter.id;
          else state.nonStrikerId = nextBatter.id;
        }
      }
      const runsForStrikeRotation =
        outcome.runsBat +
        (outcome.extraType === 'bye' || outcome.extraType === 'legbye'
          ? outcome.extraRuns
          : 0);
      if (!outcome.wicketKind && runsForStrikeRotation % 2 === 1) {
        [state.strikerId, state.nonStrikerId] = [state.nonStrikerId, state.strikerId];
      }

      const overComplete = state.legalBall === 6;
      let overResult:
        | {
            type: 'over_result';
            cycle: number;
            innings: number;
            over: number;
            runs: number;
            bucket: '0-5' | '6-10' | '11+';
          }
        | undefined;
      if (overComplete) {
        overResult = await this.scoreOver(
          client,
          matchId,
          match.current_cycle,
          state.innings,
          state.over,
        );
        [state.strikerId, state.nonStrikerId] = [state.nonStrikerId, state.strikerId];
        state.over += 1;
        state.legalBall = 0;
        state.overStarted = false;
        state.overRuns = 0;
        if (state.over < 20) {
          state.bowlerId = bowlingPlayers[state.over % bowlingPlayers.length].id;
        }
      }

      const chaseWon = state.innings === 2 && state.target !== null &&
        state.inningsRuns >= state.target;
      const inningsEnded =
        state.inningsWickets >= 10 || state.over >= 20 || chaseWon;
      let summary: InningsSummaryMessage | undefined;

      if (inningsEnded) {
        if (!overResult && state.overStarted) {
          overResult = await this.scoreOver(
            client,
            matchId,
            match.current_cycle,
            state.innings,
            state.over,
          );
        }
        const firstUnbowledOver = overComplete ? state.over : state.over + 1;
        await client.query(
          `UPDATE prediction SET points = 0, scored_at = $5
           WHERE match_id = $1 AND cycle = $2 AND innings = $3
             AND over >= $4 AND points IS NULL`,
          [matchId, match.current_cycle, state.innings, firstUnbowledOver, createdAt],
        );
        summary = {
          type: 'summary',
          cycle: match.current_cycle,
          innings: state.innings,
          text: `${this.teamName(state.battingTeamId)} made ${state.inningsRuns} runs for ${state.inningsWickets} wickets.`,
          highlights: [
            `${state.inningsRuns} runs scored`,
            `${state.inningsWickets} wickets lost`,
            `${Math.floor(state.inningsRuns / Math.max(1, state.over * 6 + state.legalBall) * 100) / 100} runs per over`,
          ],
        };
        if (state.innings === 1) {
          const nextBattingId = state.bowlingTeamId;
          const nextBowlingId = state.battingTeamId;
          const nextRoster = roster.filter((player) => player.teamId === nextBattingId);
          const nextBowlers = roster.filter((player) => player.teamId === nextBowlingId);
          Object.assign(state, {
            innings: 2,
            over: 0,
            legalBall: 0,
            overStarted: false,
            battingTeamId: nextBattingId,
            bowlingTeamId: nextBowlingId,
            strikerId: nextRoster[0].id,
            nonStrikerId: nextRoster[1].id,
            bowlerId: nextBowlers[0].id,
            target: state.inningsRuns + 1,
            dismissedIds: [],
            nextBatterOrder: 3,
            overRuns: 0,
            inningsRuns: 0,
            inningsWickets: 0,
          } satisfies SimulatorState);
        } else {
          Object.assign(state, {
            innings: 1,
            over: 0,
            legalBall: 0,
            overStarted: false,
            battingTeamId: match.team1_id,
            bowlingTeamId: match.team2_id,
            strikerId: 't1p1',
            nonStrikerId: 't1p2',
            bowlerId: 't2p1',
            target: null,
            dismissedIds: [],
            nextBatterOrder: 3,
            overRuns: 0,
            inningsRuns: 0,
            inningsWickets: 0,
          } satisfies SimulatorState);
          match.current_cycle += 1;
        }
      }

      await client.query(
        `UPDATE cricket_match SET simulator_state = $2::jsonb,
         current_cycle = $3, status = 'live' WHERE id = $1`,
        [matchId, JSON.stringify(state), match.current_cycle],
      );
      return { ball, overResult, summary };
    });

    await this.realtime.emit(matchId, result.ball);
    if (result.ball.wicket) {
      void this.notifications
        .notifyWicket(matchId, result.ball)
        .catch((error: unknown) => {
          console.error(
            'Failed to process wicket notification',
            error instanceof Error ? error.message : String(error),
          );
        });
    }
    this.commentary.enqueue(result.ball);
    if (result.overResult) await this.realtime.emit(matchId, result.overResult);
    if (result.summary) {
      void this.inningsSummary
        .create(matchId, result.summary)
        .then((summary) => this.realtime.emit(matchId, summary))
        .catch((error: unknown) => {
          console.error(
            'Failed to generate or broadcast innings summary',
            error instanceof Error ? error.message : String(error),
          );
        });
    }
    return { ball: result.ball };
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    const token = randomUUID();
    const key = 'krikbuzz:simulator:demo';
    try {
      const lock = await this.redis.acquireLock(key, token, 5000);
      if (lock) {
        const interval = await this.database.query<{ elapsed_ms: number | null }>(
          `SELECT EXTRACT(EPOCH FROM clock_timestamp() - MAX(created_at)) * 1000
             AS elapsed_ms
           FROM ball WHERE match_id = 'demo'`,
        );
        const elapsed = interval.rows[0].elapsed_ms;
        if (elapsed === null || elapsed >= 2000) await this.deliver('demo');
      }
    } catch (error) {
      console.error('Simulator tick failed', error);
    } finally {
      await this.redis.releaseLock(key, token).catch((error: unknown) => {
        console.error('Simulator lock release failed', error);
      });
    }
  }

  private outcome(forced?: ForcedDelivery): DeliveryOutcome {
    if (forced?.action === 'wicket') {
      return { runsBat: 0, extraType: null, extraRuns: 0, wicketKind: this.randomWicket() };
    }
    if (forced?.action === 'four') {
      return { runsBat: 4, extraType: null, extraRuns: 0, wicketKind: null };
    }
    if (forced?.action === 'six') {
      return { runsBat: 6, extraType: null, extraRuns: 0, wicketKind: null };
    }
    if (forced?.action === 'runs') {
      return { runsBat: forced.runs, extraType: null, extraRuns: 0, wicketKind: null };
    }

    const value = Math.random() * 100;
    if (value < 33) return { runsBat: 0, extraType: null, extraRuns: 0, wicketKind: null };
    if (value < 67) return { runsBat: 1, extraType: null, extraRuns: 0, wicketKind: null };
    if (value < 72.5) return { runsBat: 2, extraType: null, extraRuns: 0, wicketKind: null };
    if (value < 76) return { runsBat: 3, extraType: null, extraRuns: 0, wicketKind: null };
    if (value < 86) return { runsBat: 4, extraType: null, extraRuns: 0, wicketKind: null };
    if (value < 91) return { runsBat: 6, extraType: null, extraRuns: 0, wicketKind: null };
    if (value < 95) return { runsBat: 0, extraType: null, extraRuns: 0, wicketKind: this.randomWicket() };
    if (value < 97) return { runsBat: 0, extraType: 'wide', extraRuns: 1, wicketKind: null };
    if (value < 98) return { runsBat: 0, extraType: 'noball', extraRuns: 1, wicketKind: null };
    if (value < 99) return { runsBat: 0, extraType: 'bye', extraRuns: 1, wicketKind: null };
    return { runsBat: 0, extraType: 'legbye', extraRuns: 1, wicketKind: null };
  }

  private randomWicket(): 'bowled' | 'caught' | 'lbw' | 'runout' {
    const kinds = ['bowled', 'caught', 'lbw', 'runout'] as const;
    return kinds[Math.floor(Math.random() * kinds.length)];
  }

  private async players(
    client: PoolClient,
    battingTeamId: string,
    bowlingTeamId: string,
  ): Promise<(PlayerDto & { battingOrder: number })[]> {
    const result = await client.query<PlayerRow>(
      `SELECT id, name, team_id, batting_order
       FROM player WHERE team_id = ANY($1::text[])
       ORDER BY team_id, batting_order`,
      [[battingTeamId, bowlingTeamId]],
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      teamId: row.team_id,
      battingOrder: row.batting_order,
    }));
  }

  private requirePlayer(players: PlayerDto[], id: string): PlayerDto {
    const player = players.find((candidate) => candidate.id === id);
    if (!player) throw new Error(`Simulator player ${id} is missing from the roster`);
    return player;
  }

  private async scoreOver(
    client: PoolClient,
    matchId: string,
    cycle: number,
    innings: number,
    over: number,
  ): Promise<{
    type: 'over_result';
    cycle: number;
    innings: number;
    over: number;
    runs: number;
    bucket: '0-5' | '6-10' | '11+';
  }> {
    const prior = await client.query<{ runs: string }>(
      `SELECT COALESCE(SUM(runs_bat + extra_runs), 0)::text AS runs
       FROM ball WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4`,
      [matchId, cycle, innings, over],
    );
    const runs = Number(prior.rows[0].runs);
    const bucket: '0-5' | '6-10' | '11+' =
      runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
    await client.query(
      `UPDATE prediction SET
         points = CASE
           WHEN bucket::text = $5 THEN 10
           WHEN (bucket = '0-5' AND $5 = '6-10')
             OR (bucket = '6-10' AND $5 IN ('0-5', '11+'))
             OR (bucket = '11+' AND $5 = '6-10') THEN 3
           ELSE 0
         END,
         scored_at = date_trunc('milliseconds', clock_timestamp())
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4
         AND points IS NULL`,
      [matchId, cycle, innings, over, bucket],
    );
    return { type: 'over_result', cycle, innings, over, runs, bucket };
  }

  private teamName(teamId: string): string {
    if (teamId === 't1') return 'Chennai Super Kings';
    if (teamId === 't2') return 'Royal Challengers Bengaluru';
    return teamId;
  }
}
