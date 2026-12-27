import assert from 'node:assert/strict';
import test from 'node:test';
import { CommentaryService } from '../src/ai/commentary.service';
import { DatabaseService } from '../src/database/database.service';
import { RealtimeService } from '../src/realtime/realtime.service';
import { RedisService } from '../src/redis/redis.service';
import { SimulatorService } from '../src/simulator/simulator.service';
import { SimulatorState } from '../src/simulator/simulator.types';

function initialState(): SimulatorState {
  return {
    innings: 1,
    over: 0,
    legalBall: 0,
    overStarted: false,
    battingTeamId: 't1',
    bowlingTeamId: 't2',
    strikerId: 't1p1',
    nonStrikerId: 't1p2',
    bowlerId: 't2p1',
    inningsRuns: 0,
    inningsWickets: 0,
    target: null,
    dismissedIds: [],
    nextBatterOrder: 3,
    overRuns: 0,
  };
}

test('illegal balls lock overs, byes count as legal, and wickets notify', async () => {
  for (const scenario of [
    {
      randomValue: 0.975,
      extra: 'noball',
      legalBall: 0,
      wicket: false,
      forced: undefined,
    },
    {
      randomValue: 0.985,
      extra: 'bye',
      legalBall: 1,
      wicket: false,
      forced: undefined,
    },
    {
      randomValue: 0.1,
      extra: null,
      legalBall: 1,
      wicket: true,
      forced: { action: 'wicket' },
    },
  ] as const) {
    const state = initialState();
    let savedState: SimulatorState | undefined;
    const database = {
      transaction: async <T>(operation: (client: never) => Promise<T>) =>
        operation({
          query: async (sql: string, values: unknown[] = []) => {
            if (sql.includes('FROM cricket_match')) {
              return {
                rows: [{
                  id: 'demo',
                  team1_id: 't1',
                  team2_id: 't2',
                  current_cycle: 1,
                  simulator_state: state,
                }],
              };
            }
            if (sql.includes('FROM player')) {
              return {
                rows: [
                  { id: 't1p1', name: 'Batter', team_id: 't1', batting_order: 1 },
                  { id: 't1p2', name: 'Partner', team_id: 't1', batting_order: 2 },
                  { id: 't2p1', name: 'Bowler', team_id: 't2', batting_order: 1 },
                ],
              };
            }
            if (sql.includes('COALESCE(MAX(seq)')) return { rows: [{ seq: '1' }] };
            if (sql.startsWith('UPDATE cricket_match')) {
              savedState = JSON.parse(String(values[1])) as SimulatorState;
              return { rowCount: 1 };
            }
            return { rowCount: 1, rows: [] };
          },
        } as never),
    };
    const emitted: unknown[] = [];
    const notified: unknown[] = [];
    const realtime = { emit: async (_matchId: string, event: unknown) => { emitted.push(event); } };
    const commentary = { enqueue: () => undefined };
    const notifications = {
      notifyWicket: (matchId: string, ball: unknown) => {
        notified.push({ matchId, ball });
        return Promise.resolve();
      },
    };
    const service = new SimulatorService(
      database as never as DatabaseService,
      {} as RedisService,
      realtime as never as RealtimeService,
      commentary as never as CommentaryService,
      notifications as never,
    );
    const originalRandom = Math.random;
    let result: Awaited<ReturnType<SimulatorService['deliver']>>;
    try {
      Math.random = () => scenario.randomValue;
      result = await service.deliver('demo', scenario.forced);
    } finally {
      Math.random = originalRandom;
    }

    assert.equal(result.ball.extra?.type ?? null, scenario.extra);
    assert.equal(result.ball.legalBall, scenario.legalBall);
    assert.equal(savedState?.overStarted, true);
    assert.equal(savedState?.legalBall, scenario.legalBall);
    assert.equal(savedState?.inningsRuns, scenario.wicket ? 0 : 1);
    assert.equal(Boolean(result.ball.wicket), scenario.wicket);
    assert.equal(notified.length, scenario.wicket ? 1 : 0);
    assert.equal(emitted.length, 1);
  }
});
