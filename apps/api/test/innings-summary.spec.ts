import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseService } from '../src/database/database.service';
import {
  InningsSummaryFacts,
  LlmService,
} from '../src/ai/llm.service';
import {
  InningsSummaryMessage,
  InningsSummaryService,
} from '../src/ai/innings-summary.service';

const storedBalls = [
  {
    batting_team: 'Chennai Super Kings',
    batter_id: 't1p1',
    batter_name: 'Sanju Samson',
    runs_bat: 4,
    extra_runs: 0,
    extra_type: null,
    wicket_kind: null,
  },
  {
    batting_team: 'Chennai Super Kings',
    batter_id: 't1p1',
    batter_name: 'Sanju Samson',
    runs_bat: 1,
    extra_runs: 0,
    extra_type: null,
    wicket_kind: 'caught',
  },
  {
    batting_team: 'Chennai Super Kings',
    batter_id: 't1p2',
    batter_name: 'Ayush Mhatre',
    runs_bat: 0,
    extra_runs: 1,
    extra_type: 'wide',
    wicket_kind: null,
  },
];

const fallback: InningsSummaryMessage = {
  type: 'summary',
  cycle: 3,
  innings: 1,
  text: 'Template summary.',
  highlights: ['Template one.', 'Template two.', 'Template three.'],
};

test('generates an AI summary and three highlights from stored innings data', async () => {
  let queryValues: unknown[] | undefined;
  let llmFacts: InningsSummaryFacts | undefined;
  const database = {
    query: async (_sql: string, values?: unknown[]) => {
      queryValues = values;
      return { rows: storedBalls };
    },
  };
  const llm = {
    summarizeInnings: async (facts: InningsSummaryFacts) => {
      llmFacts = facts;
      return 'Chennai Super Kings reached 6/1 in 0.2 overs.';
    },
  };
  const service = new InningsSummaryService(
    database as never as DatabaseService,
    llm as never as LlmService,
  );

  const result = await service.create('demo', fallback);

  assert.deepEqual(queryValues, ['demo', 3, 1]);
  assert.deepEqual(llmFacts, {
    battingTeam: 'Chennai Super Kings',
    runs: 6,
    wickets: 1,
    legalBalls: 2,
    overs: '0.2',
    runRate: '18.00',
    topScorer: { name: 'Sanju Samson', runs: 5, ballsFaced: 2 },
    fours: 1,
    sixes: 0,
  });
  assert.deepEqual(result, {
    type: 'summary',
    cycle: 3,
    innings: 1,
    text: 'Chennai Super Kings reached 6/1 in 0.2 overs.',
    highlights: [
      'Score: 6/1 after 0.2 overs.',
      'Top scorer: Sanju Samson (5 runs from 2 balls).',
      '1 four and 0 sixes were hit.',
    ],
  });
});

test('uses the stored-data template when AI summary generation fails', async () => {
  const database = {
    query: async () => ({ rows: storedBalls }),
  };
  const llm = {
    summarizeInnings: async () => {
      throw new Error('Provider unavailable');
    },
  };
  const service = new InningsSummaryService(
    database as never as DatabaseService,
    llm as never as LlmService,
  );

  const result = await service.create('demo', fallback);

  assert.equal(
    result.text,
    'Chennai Super Kings finished on 6/1 after 0.2 overs.',
  );
  assert.equal(result.highlights.length, 3);
  assert.match(result.highlights[1], /Sanju Samson/);
});
