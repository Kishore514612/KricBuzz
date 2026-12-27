import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  ConflictException,
  INestApplication,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from '../src/auth/auth.service';
import { AppModule } from '../src/app.module';
import { AskService } from '../src/ask/ask.service';
import { ChatService } from '../src/chat/chat.service';
import { ApiExceptionFilter } from '../src/common/api-exception.filter';
import { DatabaseService } from '../src/database/database.service';
import { PredictionsService } from '../src/predictions/predictions.service';
import { RedisService } from '../src/redis/redis.service';
import { SimulatorService } from '../src/simulator/simulator.service';

let app: INestApplication;
let baseUrl: string;
let testingModule: TestingModule;
let requestCount = 1;
let fanToken: string;
let adminToken: string;

before(async () => {
  process.env.JWT_SECRET = 'test-only-secret-that-is-long-enough';
  process.env.REDIS_URL = 'redis://127.0.0.1:6379';
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('simulator_state')) {
        return {
          rows: [{
            current_cycle: 1,
            current_innings: 1,
            latest_seq: '0',
            target: null,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM cricket_match WHERE id = $1')) {
        const exists = values[0] === 'demo';
        return { rows: exists ? [{ '?column?': 1 }] : [], rowCount: exists ? 1 : 0 };
      }
      if (sql.includes('FROM ball b')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM cricket_match m')) {
        return {
          rows: [{
            id: 'demo',
            status: 'live',
            current_cycle: 1,
            teams: [
              { id: 't1', name: 'Chennai Super Kings' },
              { id: 't2', name: 'Royal Challengers Bengaluru' },
            ],
          }],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected database query in contract test: ${sql}`);
    },
  };
  const testingModuleBuilder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DatabaseService)
    .useValue(database)
    .overrideProvider(AuthService)
    .useValue({
      signup: async (input: { email: string; name: string }) => {
        if (input.email === 'existing@example.test') throw new ConflictException();
        return {
          token: 'signed-token',
          user: { id: 'new-user', email: input.email, name: input.name, role: 'fan' },
        };
      },
      login: async (input: { email: string }) => {
        if (input.email !== 'fan@example.test') throw new UnauthorizedException('Invalid email or password');
        return {
          token: 'signed-token',
          user: { id: 'fan-id', email: 'fan@example.test', name: 'Fan', role: 'fan' },
        };
      },
    })
    .overrideProvider(PredictionsService)
    .useValue({
      save: async (matchId: string, _userId: string, input: { innings: number; over: number; bucket: string }) => {
        if (matchId !== 'demo') throw new NotFoundException('Unknown match');
        if (input.over === 19) throw new ConflictException('Prediction window is closed');
        return {
          prediction: {
            id: 'prediction-1', matchId: 'demo', cycle: 1, ...input, points: null,
            createdAt: '2026-12-27T00:00:00.000Z',
          },
        };
      },
      leaderboard: async (matchId: string) => {
        if (matchId !== 'demo') throw new NotFoundException('Unknown match');
        return { leaderboard: [{ rank: 1, userId: 'fan-id', name: 'Fan', points: 13 }] };
      },
    })
    .overrideProvider(ChatService)
    .useValue({
      send: async (matchId: string, _userId: string, text: string) => {
        if (matchId !== 'demo') throw new NotFoundException('Unknown match');
        if (text === 'abuse') throw new UnprocessableEntityException('Message rejected');
        if (text === 'moderation down') {
          throw new ServiceUnavailableException({
            code: 'MODERATION_UNAVAILABLE',
            message: 'Moderation is temporarily unavailable',
          });
        }
        return {
          message: {
            id: 'chat-1',
            user: { id: 'fan-id', name: 'Fan' },
            text,
            createdAt: '2026-12-27T00:00:00.000Z',
          },
        };
      },
    })
    .overrideProvider(AskService)
    .useValue({
      answer: async (matchId: string) => {
        if (matchId !== 'demo') throw new NotFoundException('Unknown match');
        return { answer: 'Top scorer is A with 7 runs.' };
      },
    })
    .overrideProvider(SimulatorService)
    .useValue({
      deliver: async (matchId: string, action?: { action: string }) => {
        if (matchId !== 'demo') throw new NotFoundException('Unknown match');
        return { ball: { ...ballFixture, runsBat: action?.action === 'four' ? 4 : 0 } };
      },
    })
    .overrideProvider(RedisService)
    .useValue({
      consumeWindow: async () => requestCount,
      onApplicationShutdown: async () => undefined,
    });
  testingModule = await testingModuleBuilder.compile();
  app = testingModule.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
  const jwt = testingModule.get(JwtService);
  fanToken = jwt.sign({ id: 'fan-id', role: 'fan', name: 'Fan' });
  adminToken = jwt.sign({ id: 'admin-id', role: 'admin', name: 'Admin' });
});

after(async () => {
  await app.close();
});

const ballFixture = {
  type: 'ball',
  matchId: 'demo',
  seq: 1,
  cycle: 1,
  innings: 1,
  over: 0,
  legalBall: 1,
  batter: { id: 't1p1', name: 'Sanju Samson', teamId: 't1' },
  nonStriker: { id: 't1p2', name: 'Ayush Mhatre', teamId: 't1' },
  bowler: { id: 't2p1', name: 'Virat Kohli', teamId: 't2' },
  runsBat: 0,
  extra: null,
  wicket: null,
  createdAt: '2026-12-27T00:00:00.000Z',
};

test('health returns the public status contract', async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('match list exposes the demo match', async () => {
  const response = await fetch(`${baseUrl}/api/matches`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    matches: [
      {
        id: 'demo',
        teams: [
          { id: 't1', name: 'Chennai Super Kings' },
          { id: 't2', name: 'Royal Challengers Bengaluru' },
        ],
        status: 'live',
        currentCycle: 1,
      },
    ],
  });
});

test('balls defaults since to zero and returns an empty feed', async () => {
  const response = await fetch(`${baseUrl}/api/matches/demo/balls`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { balls: [] });
});

test('current-innings feed starts at the active innings without replaying match history', async () => {
  const response = await fetch(`${baseUrl}/api/matches/demo/balls/current`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    cycle: 1,
    innings: 1,
    latestSeq: 0,
    target: null,
    balls: [],
  });

  const beyondLatest = await fetch(`${baseUrl}/api/matches/demo/balls?since=999`);
  assert.equal(beyondLatest.status, 200);
  assert.deepEqual(await beyondLatest.json(), { balls: [] });

  const leadingZero = await fetch(`${baseUrl}/api/matches/demo/balls?since=01`);
  assert.equal(leadingZero.status, 200);
  assert.deepEqual(await leadingZero.json(), { balls: [] });
});

test('balls rejects a non-integer since with the standard error shape', async () => {
  const response = await fetch(`${baseUrl}/api/matches/demo/balls?since=1.5`);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: {
      code: 'VALIDATION_ERROR',
      message: 'since must be a non-negative integer',
    },
  });
});

test('balls returns not found for an unknown match', async () => {
  const response = await fetch(`${baseUrl}/api/matches/unknown/balls`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: {
      code: 'NOT_FOUND',
      message: 'Unknown match',
    },
  });
});

  test('auth signup and login return token and user with HTTP 200', async () => {
    const signup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'fan@example.test',
        name: 'Fan',
        password: 'valid-password',
      }),
    });
    assert.equal(signup.status, 200);
    assert.deepEqual(await signup.json(), {
      token: 'signed-token',
      user: { id: 'new-user', email: 'fan@example.test', name: 'Fan', role: 'fan' },
    });

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fan@example.test', password: 'valid-password' }),
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json() as { user: { id: string } }).user.id, 'fan-id');
  });

  test('auth reports validation, duplicate-account, and bad-credential errors', async () => {
    const invalid = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: 'short' }),
    });
    assert.equal(invalid.status, 400);

    const duplicate = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'existing@example.test',
        name: 'Fan',
        password: 'valid-password',
      }),
    });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json() as { error: { code: string } }).error.code, 'CONFLICT');

    const badCredentials = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'unknown@example.test', password: 'valid-password' }),
    });
    assert.equal(badCredentials.status, 401);
  });

  test('simulate requires a token and rejects a fan role', async () => {
    const missing = await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: 'POST' });
    assert.equal(missing.status, 401);
    assert.equal((await missing.json() as { error: { code: string } }).error.code, 'UNAUTHORIZED');

    const forbidden = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    assert.equal(forbidden.status, 403);
    assert.equal((await forbidden.json() as { error: { code: string } }).error.code, 'FORBIDDEN');
  });

  test('admin can force a simulated ball and invalid action returns 400', async () => {
    const random = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(random.status, 200);

    const forced = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'four', ignored: true }),
    });
    assert.equal(forced.status, 200);
    assert.equal((await forced.json() as { ball: typeof ballFixture }).ball.runsBat, 4);

    const invalid = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'timeout' }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json() as { error: { code: string } }).error.code, 'VALIDATION_ERROR');

    const invalidRuns = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'runs', runs: 4 }),
    });
    assert.equal(invalidRuns.status, 400);

    const missingRuns = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'runs' }),
    });
    assert.equal(missingRuns.status, 400);

      const unknownMatch = await fetch(`${baseUrl}/api/matches/not-real/simulate`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      assert.equal(unknownMatch.status, 404);
  });

  test('predictions and leaderboard follow the response contracts', async () => {
    const prediction = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' }),
    });
    assert.equal(prediction.status, 200);
    assert.equal((await prediction.json() as { prediction: { points: number | null } }).prediction.points, null);

    const leaderboard = await fetch(`${baseUrl}/api/matches/demo/leaderboard`);
    assert.equal(leaderboard.status, 200);
    assert.deepEqual(await leaderboard.json(), {
      leaderboard: [{ rank: 1, userId: 'fan-id', name: 'Fan', points: 13 }],
    });

    const unauthorized = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' }),
    });
    assert.equal(unauthorized.status, 401);

    const closedWindow = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 19, bucket: '0-5' }),
    });
    assert.equal(closedWindow.status, 409);

    const unknownPredictionMatch = await fetch(`${baseUrl}/api/matches/not-real/predictions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' }),
    });
    assert.equal(unknownPredictionMatch.status, 404);

    const unknownLeaderboard = await fetch(`${baseUrl}/api/matches/not-real/leaderboard`);
    assert.equal(unknownLeaderboard.status, 404);
  });

  test('chat and ask endpoints enforce auth and expose their success contracts', async () => {
    const unauthorized = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(unauthorized.status, 401);

    const chat = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(chat.status, 200);
    assert.equal((await chat.json() as { message: { text: string } }).message.text, 'hello');

    const unknownChatMatch = await fetch(`${baseUrl}/api/matches/not-real/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(unknownChatMatch.status, 404);

    const askUnauthorized = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(askUnauthorized.status, 401);

    const ask = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(ask.status, 200);
    assert.equal((await ask.json() as { answer: string }).answer, 'Top scorer is A with 7 runs.');

    const unknownAskMatch = await fetch(`${baseUrl}/api/matches/not-real/ask`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(unknownAskMatch.status, 404);
  });

  test('chat rate limit returns the standard 429 response', async () => {
    requestCount = 6;
    const response = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    requestCount = 1;
    assert.equal(response.status, 429);
    assert.equal((await response.json() as { error: { code: string } }).error.code, 'RATE_LIMITED');
  });

  test('chat moderation uses the specified 422 and 503 error codes', async () => {
    for (const [text, status, code] of [
      ['abuse', 422, 'ABUSIVE_MESSAGE'],
      ['moderation down', 503, 'MODERATION_UNAVAILABLE'],
    ] as const) {
      const response = await fetch(`${baseUrl}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      assert.equal(response.status, status);
      assert.equal((await response.json() as { error: { code: string } }).error.code, code);
    }
  });

test('Ask rate limit returns the standard 429 response', async () => {
  requestCount = 6;
  const response = await fetch(`${baseUrl}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { authorization: `Bearer ${fanToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  requestCount = 1;
  assert.equal(response.status, 429);
  assert.equal((await response.json() as { error: { code: string } }).error.code, 'RATE_LIMITED');
});
