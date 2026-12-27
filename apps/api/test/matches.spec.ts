import assert from 'node:assert/strict';
import test from 'node:test';
import { MatchesService } from '../src/matches/matches.service';

const ballRow = {
  id: 'ball-1',
  match_id: 'demo',
  seq: '8',
  cycle: 2,
  innings: 1,
  over: 0,
  legal_ball: 1,
  batter: { id: 't1p1', name: 'Batter', teamId: 't1' },
  non_striker: { id: 't1p2', name: 'Partner', teamId: 't1' },
  bowler: { id: 't2p1', name: 'Bowler', teamId: 't2' },
  runs_bat: 1,
  extra_type: null,
  extra_runs: 0,
  wicket_kind: null,
  wicket_player: null,
  commentary: 'Batter nudges one into the leg side.',
  created_at: new Date('2026-12-27T00:00:00.000Z'),
};

test('ball history includes stored commentary', async () => {
  const queries: { sql: string; values: unknown[] }[] = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      queries.push({ sql, values });
      if (sql.includes('SELECT 1 FROM cricket_match')) {
        return { rowCount: 1, rows: [{}] };
      }
      return { rowCount: 1, rows: [ballRow] };
    },
  };
  const service = new MatchesService(database as never);

  const response = await service.getBalls('demo', 7);

  assert.equal(queries[1].values[1], 7);
  assert.equal(response.balls[0].commentary, ballRow.commentary);
});

test('current innings history returns only the active innings and latest sequence', async () => {
  const queries: { sql: string; values: unknown[] }[] = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      queries.push({ sql, values });
      if (sql.includes('simulator_state')) {
        return {
          rowCount: 1,
          rows: [{ current_cycle: 2, current_innings: 1, latest_seq: '8', target: null }],
        };
      }
      return { rowCount: 1, rows: [ballRow] };
    },
  };
  const service = new MatchesService(database as never);

  const response = await service.getCurrentInnings('demo');

  assert.deepEqual(queries[1].values, ['demo', 2, 1]);
  assert.equal(response.latestSeq, 8);
  assert.equal(response.balls[0].commentary, ballRow.commentary);
});
