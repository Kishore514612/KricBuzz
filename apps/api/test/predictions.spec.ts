import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException } from '@nestjs/common';
import { PredictionsService } from '../src/predictions/predictions.service';
import { SimulatorState } from '../src/simulator/simulator.types';

const state: SimulatorState = {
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

test('an over already marked started cannot receive another prediction', async () => {
  let insertCount = 0;
  const database = {
    transaction: async <T>(operation: (client: never) => Promise<T>) =>
      operation({
        query: async (sql: string) => {
          if (sql.includes('FROM cricket_match')) {
            return { rows: [{ id: 'demo', current_cycle: 1, simulator_state: state }] };
          }
          insertCount += 1;
          return {
            rowCount: 1,
            rows: [{
              id: 'prediction-1',
              match_id: 'demo',
              cycle: 1,
              innings: 1,
              over: 1,
              bucket: '0-5',
              points: null,
              created_at: new Date('2026-12-27T00:00:00.000Z'),
            }],
          };
        },
      } as never),
  };
  const service = new PredictionsService(database as never);

  await service.save('demo', 'fan-1', { innings: 1, over: 0, bucket: '0-5' });
  assert.equal(insertCount, 1);

  state.overStarted = true;
  await assert.rejects(
    service.save('demo', 'fan-1', { innings: 1, over: 0, bucket: '0-5' }),
    ConflictException,
  );
  const next = await service.save('demo', 'fan-1', { innings: 1, over: 1, bucket: '0-5' });
  assert.equal(next.prediction.over, 1);
  assert.equal(insertCount, 2);
});

test('the last over opens the following innings and next cycle first-over windows', async () => {
  async function predict(
    simulatorState: SimulatorState,
    cycle: number,
    innings: number,
    over: number,
  ) {
    let insertedValues: unknown[] = [];
    const database = {
      transaction: async <T>(operation: (client: never) => Promise<T>) =>
        operation({
          query: async (sql: string, values: unknown[] = []) => {
            if (sql.includes('FROM cricket_match')) {
              return {
                rows: [{ id: 'demo', current_cycle: cycle, simulator_state: simulatorState }],
              };
            }
            insertedValues = values;
            return {
              rowCount: 1,
              rows: [{
                id: 'prediction-1',
                match_id: 'demo',
                cycle: values[3],
                innings: values[4],
                over: values[5],
                bucket: values[6],
                points: null,
                created_at: new Date('2026-12-27T00:00:00.000Z'),
              }],
            };
          },
        } as never),
    };
    const service = new PredictionsService(database as never);
    const result = await service.save('demo', 'fan-1', {
      innings,
      over,
      bucket: '0-5',
    });
    return { result, insertedValues };
  }

  const firstToSecond = await predict(
    { ...state, innings: 1, over: 19, legalBall: 1, overStarted: true },
    4,
    2,
    0,
  );
  assert.equal(firstToSecond.result.prediction.cycle, 4);
  assert.equal(firstToSecond.insertedValues[3], 4);

  const secondToNextCycle = await predict(
    { ...state, innings: 2, over: 19, legalBall: 1, overStarted: true },
    4,
    1,
    0,
  );
  assert.equal(secondToNextCycle.result.prediction.cycle, 5);
  assert.equal(secondToNextCycle.insertedValues[3], 5);
});

test('early innings endings leave the new innings opening over available', async () => {
  async function predictAfterEnding(
    simulatorState: SimulatorState,
    cycle: number,
    innings: number,
  ) {
    const database = {
      transaction: async <T>(operation: (client: never) => Promise<T>) =>
        operation({
          query: async (sql: string) => {
            if (sql.includes('FROM cricket_match')) {
              return { rows: [{ id: 'demo', current_cycle: cycle, simulator_state: simulatorState }] };
            }
            return {
              rowCount: 1,
              rows: [{
                id: 'prediction-1',
                match_id: 'demo',
                cycle,
                innings,
                over: 0,
                bucket: '0-5',
                points: null,
                created_at: new Date('2026-12-27T00:00:00.000Z'),
              }],
            };
          },
        } as never),
    };
    return new PredictionsService(database as never).save(
      'demo',
      'fan-1',
      { innings, over: 0, bucket: '0-5' },
    );
  }

  const secondInnings = await predictAfterEnding(
    { ...state, innings: 2, over: 0, overStarted: false },
    3,
    2,
  );
  assert.equal(secondInnings.prediction.cycle, 3);
  assert.equal(secondInnings.prediction.innings, 2);

  const nextCycle = await predictAfterEnding(
    { ...state, innings: 1, over: 0, overStarted: false },
    4,
    1,
  );
  assert.equal(nextCycle.prediction.cycle, 4);
  assert.equal(nextCycle.prediction.innings, 1);
});
