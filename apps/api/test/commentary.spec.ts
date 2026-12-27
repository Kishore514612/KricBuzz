import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommentaryService } from '../src/ai/commentary.service';
import { DatabaseService } from '../src/database/database.service';
import { BallDto } from '../src/matches/ball.types';
import { RealtimeService } from '../src/realtime/realtime.service';

test('commentary validates player mentions against the player table', async () => {
  let rosterQueries = 0;
  const emitted: string[] = [];
  let complete!: () => void;
  const allCommentaryEmitted = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const database = {
    query: async (sql: string) => {
      if (sql === 'SELECT name FROM player') {
        rosterQueries += 1;
        return { rows: [{ name: 'Virat Kohli' }] };
      }
      return { rows: [], rowCount: 1 };
    },
  };
  const llm = {
    commentOnBalls: async (balls: BallDto[]) =>
      balls.map(() => 'Virat Kohli scored 1 run.'),
  };
  const realtime = {
    hasViewers: () => true,
    emit: async (_matchId: string, event: unknown) => {
      const message = event as { type: string; text?: string };
      if (message.type === 'commentary' && message.text) {
        emitted.push(message.text);
        if (emitted.length === 10) complete();
      }
    },
  };
  const commentary = new CommentaryService(
    database as never as DatabaseService,
    llm as never,
    realtime as never as RealtimeService,
  );

  for (let index = 0; index < 10; index += 1) {
    commentary.enqueue({
      type: 'ball',
      matchId: 'demo',
      seq: index + 1,
      cycle: 1,
      innings: 1,
      over: Math.floor(index / 6),
      legalBall: (index % 6) + 1,
      batter: { id: 't1p1', name: 'Sanju Samson', teamId: 't1' },
      nonStriker: { id: 't1p2', name: 'Ayush Mhatre', teamId: 't1' },
      bowler: { id: 't2p9', name: 'Bhuvneshwar Kumar', teamId: 't2' },
      runsBat: 1,
      extra: null,
      wicket: null,
      createdAt: new Date(0).toISOString(),
    });
  }

  await allCommentaryEmitted;
  assert.equal(rosterQueries, 1);
  assert.deepEqual(
    emitted,
    Array.from({ length: 10 }, () => 'Sanju Samson scored 1 off the bat.'),
  );
});
