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
      endInnings: false,
    },
    {
      randomValue: 0.985,
      extra: 'bye',
      legalBall: 1,
      wicket: false,
      forced: undefined,
      endInnings: false,
    },
    {
      randomValue: 0.1,
      extra: null,
      legalBall: 1,
      wicket: true,
      forced: { action: 'wicket' },
      endInnings: false,
    },
    {
      randomValue: 0.1,
      extra: null,
      legalBall: 1,
      wicket: true,
      forced: { action: 'wicket' },
      endInnings: true,
    },
  ] as const) {
    const state = initialState();
    if (scenario.endInnings) state.inningsWickets = 9;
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
                  { id: 't2p2', name: 'Bowling Partner', team_id: 't2', batting_order: 2 },
                ],
              };
            }
            if (sql.includes('COALESCE(MAX(seq)')) return { rows: [{ seq: '1' }] };
            if (sql.includes('COALESCE(SUM(runs_bat + extra_runs)')) {
              return { rows: [{ runs: '0' }] };
            }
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
    let resolveSummary!: (summary: {
      type: 'summary';
      cycle: number;
      innings: number;
      text: string;
      highlights: [string, string, string];
    }) => void;
    let completeSummaryEmission!: () => void;
    const summaryEmitted = new Promise<void>((resolve) => {
      completeSummaryEmission = resolve;
    });
    const realtime = { emit: async (_matchId: string, event: unknown) => { emitted.push(event); } };
    const commentary = { enqueue: () => undefined };
    const notifications = {
      notifyWicket: (matchId: string, ball: unknown) => {
        notified.push({ matchId, ball });
        return Promise.resolve();
      },
    };
    const summaryService = {
      create: () =>
        new Promise<{
          type: 'summary';
          cycle: number;
          innings: number;
          text: string;
          highlights: [string, string, string];
        }>((resolve) => {
          resolveSummary = resolve;
        }),
    };
    realtime.emit = async (_matchId: string, event: unknown) => {
      emitted.push(event);
      if (
        typeof event === 'object' &&
        event !== null &&
        'type' in event &&
        event.type === 'summary'
      ) {
        completeSummaryEmission();
      }
    };
    const service = new SimulatorService(
      database as never as DatabaseService,
      {} as RedisService,
      realtime as never as RealtimeService,
      commentary as never as CommentaryService,
      notifications as never,
      summaryService as never,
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
    assert.equal(savedState?.overStarted, !scenario.endInnings);
    assert.equal(savedState?.legalBall, scenario.endInnings ? 0 : scenario.legalBall);
    assert.equal(
      savedState?.inningsRuns,
      scenario.endInnings || scenario.wicket ? 0 : 1,
    );
    assert.equal(Boolean(result.ball.wicket), scenario.wicket);
    assert.equal(notified.length, scenario.wicket ? 1 : 0);
    assert.equal(emitted.length, scenario.endInnings ? 2 : 1);
    if (scenario.endInnings) {
      resolveSummary({
        type: 'summary',
        cycle: 1,
        innings: 1,
        text: 'Chennai Super Kings closed the innings.',
        highlights: ['Score: 0/10.', 'No batter scored runs.', 'No boundaries.'],
      });
      await summaryEmitted;
      assert.equal(emitted.length, 3);
      assert.equal((emitted[2] as { type: string }).type, 'summary');
    }
  }
});

test('simulator polls every 500 ms but delivers no faster than the 2-second minimum', async () => {
  const elapsedValues = [1500, 1999, 2000, 3000];
  const database = {
    query: async () => ({
      rows: [{ elapsed_ms: elapsedValues.shift() ?? null }],
    }),
  };
  let finishTick!: () => void;
  const redis = {
    acquireLock: async () => true,
    releaseLock: async () => finishTick(),
  };
  let intervalMs: number | undefined;
  let intervalCallback: (() => void) | undefined;
  let deliveries = 0;
  const previousSetInterval = Object.getOwnPropertyDescriptor(globalThis, 'setInterval');
  Object.defineProperty(globalThis, 'setInterval', {
    configurable: true,
    value: (callback: () => void, milliseconds: number) => {
      intervalCallback = callback;
      intervalMs = milliseconds;
      return 1;
    },
  });

  const service = new SimulatorService(
    database as never as DatabaseService,
    redis as never as RedisService,
    {} as RealtimeService,
    {} as CommentaryService,
    {} as never,
    {} as never,
  );
  service.deliver = async () => {
    deliveries += 1;
    return { ball: {} as never };
  };

  const runTick = async (trigger: () => void) => {
    const finished = new Promise<void>((resolve) => {
      finishTick = resolve;
    });
    trigger();
    await finished;
  };

  try {
    await runTick(() => service.start());
    assert.equal(intervalMs, 500);
    assert.equal(deliveries, 0);

    await runTick(() => intervalCallback?.());
    assert.equal(deliveries, 0);
    await runTick(() => intervalCallback?.());
    assert.equal(deliveries, 1);
    await runTick(() => intervalCallback?.());
    assert.equal(deliveries, 2);
  } finally {
    await service.onApplicationShutdown();
    if (previousSetInterval) {
      Object.defineProperty(globalThis, 'setInterval', previousSetInterval);
    }
  }
});
