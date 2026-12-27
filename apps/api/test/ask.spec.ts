import assert from 'node:assert/strict';
import test from 'node:test';
import { AskService } from '../src/ask/ask.service';
import { LlmService } from '../src/ai/llm.service';
import { DatabaseService } from '../src/database/database.service';

test('current-score questions return batting side, players at crease, and score', async () => {
  const database = {
    query: async (sql: string) => {
      if (sql.includes('FROM cricket_match WHERE id = $1')) {
        return { rows: [{ current_cycle: 1, innings: 1 }] };
      }
      return {
        rows: [{
          batting_team: 'Chennai Super Kings',
          striker: 'Sanju Samson',
          non_striker: 'Ayush Mhatre',
          runs: '42',
          wickets: '1',
          legal_balls: '15',
        }],
      };
    },
  };
  const llm = { classifyQuestion: async () => 'current_score' };
  const service = new AskService(
    database as never as DatabaseService,
    llm as never as LlmService,
  );

  const result = await service.answer('demo', "Who's batting, and what's the score?");
  assert.deepEqual(result, {
    answer: 'The Chennai Super Kings are batting at 42/1 after 2.3 overs; Sanju Samson and Ayush Mhatre are at the crease.',
  });
});

test('match progress answers with first-innings metrics and no target', async () => {
  const database = {
    query: async (sql: string) =>
      sql.includes('FROM cricket_match WHERE id = $1')
        ? { rows: [{ current_cycle: 1, innings: 1 }] }
        : {
            rows: [{
              innings: 1,
              target: null,
              batting_team: 'Chennai Super Kings',
              runs: '42',
              wickets: '1',
              legal_balls: '15',
            }],
          },
  };
  const llm = { classifyQuestion: async () => 'match_progress' };
  const service = new AskService(
    database as never as DatabaseService,
    llm as never as LlmService,
  );

  const result = await service.answer('demo', 'Is the match close or one-sided?');
  assert.equal(
    result.answer,
    'First innings: Chennai Super Kings are 42/1 after 2.3 overs, with a run rate of 16.80. There is no target yet.',
  );
});

test('match progress answers with chase target, remaining balls, wickets, and required rate', async () => {
  const database = {
    query: async (sql: string) =>
      sql.includes('FROM cricket_match WHERE id = $1')
        ? { rows: [{ current_cycle: 1, innings: 2 }] }
        : {
            rows: [{
              innings: 2,
              target: 100,
              batting_team: 'Royal Challengers Bengaluru',
              runs: '64',
              wickets: '3',
              legal_balls: '89',
            }],
          },
  };
  const llm = { classifyQuestion: async () => 'match_progress' };
  const service = new AskService(
    database as never as DatabaseService,
    llm as never as LlmService,
  );

  const result = await service.answer('demo', 'Is the match close or one-sided?');
  assert.equal(
    result.answer,
    'Second innings: Royal Challengers Bengaluru need 36 runs from 31 balls with 7 wickets in hand (target 100); required run rate is 6.97.',
  );
});

test('standouts reports only the top scorer and credited wicket-taking bowler', async () => {
  const database = {
    query: async (sql: string) => {
      if (sql.includes('FROM cricket_match WHERE id = $1')) {
        return { rows: [{ current_cycle: 1, innings: 2 }] };
      }
      if (sql.includes('batter_id')) {
        return { rows: [{ name: 'Sanju Samson', runs: '47', balls_faced: '32' }] };
      }
      return {
        rows: [{ name: 'Bhuvneshwar Kumar', wickets: '2', conceded: '19', legal_balls: '18' }],
      };
    },
  };
  const llm = { classifyQuestion: async () => 'standouts' };
  const service = new AskService(
    database as never as DatabaseService,
    llm as never as LlmService,
  );

  const result = await service.answer('demo', "Who's playing well today?");
  assert.equal(
    result.answer,
    'Top scorer: Sanju Samson with 47 runs off 32 balls. Best bowler: Bhuvneshwar Kumar with 2 wickets and 19 runs conceded.',
  );
});

test('an unsupported question about who hit the last six gets the exact fallback', async () => {
  const llm = new LlmService();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('Unexpected LLM request');
  };
  const database = {
    query: async () => ({ rows: [{ current_cycle: 1, innings: 1 }] }),
  };

  try {
    const service = new AskService(database as never as DatabaseService, llm);
    const result = await service.answer('demo', 'Who scored the last six?');
    assert.deepEqual(result, {
      answer: "I can't answer that from the match data.",
    });
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('aggregate boundary questions still map to the supported boundaries query', () => {
  assert.equal(
    new LlmService().keywordQuery('How many sixes were hit?'),
    'boundaries',
  );
});

test('combined batting-and-score phrasing maps to current_score in fallback mode', () => {
  assert.equal(
    new LlmService().keywordQuery("Who's batting, and what's the score?"),
    'current_score',
  );
});

test('match-progress, wickets, and standouts phrasings map to their approved queries', () => {
  const llm = new LlmService();
  assert.equal(llm.keywordQuery('Is the match one-sided or close?'), 'match_progress');
  assert.equal(llm.keywordQuery('How many wickets have fallen?'), 'wickets');
  assert.equal(llm.keywordQuery("Who's playing well today?"), 'standouts');
});
