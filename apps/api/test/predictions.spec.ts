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
