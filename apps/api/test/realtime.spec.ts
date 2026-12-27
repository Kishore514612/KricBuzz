import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, Server } from 'node:http';
import test from 'node:test';
import { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { DatabaseService } from '../src/database/database.service';
import { MatchesService } from '../src/matches/matches.service';
import { RealtimeService } from '../src/realtime/realtime.service';
import { RedisService } from '../src/redis/redis.service';

const ball = (seq: number) => ({
  type: 'ball' as const,
  matchId: 'demo',
  seq,
  cycle: 1,
  innings: 1,
  over: 0,
  legalBall: seq,
  batter: { id: 't1p1', name: 'Batter', teamId: 't1' },
  nonStriker: { id: 't1p2', name: 'Partner', teamId: 't1' },
  bowler: { id: 't2p1', name: 'Bowler', teamId: 't2' },
  runsBat: 0,
  extra: null,
  wicket: null,
  createdAt: new Date('2026-12-27T00:00:00.000Z').toISOString(),
});

test('WebSocket buffers events while replay and chat history load', { timeout: 5000 }, async () => {
  let beginReplay!: () => void;
  let releaseReplay!: () => void;
  const replayStarted = new Promise<void>((resolve) => { beginReplay = resolve; });
  const replayGate = new Promise<void>((resolve) => { releaseReplay = resolve; });
  const database = {
    query: async (sql: string) => {
      if (sql.includes('FROM cricket_match')) return { rowCount: 1, rows: [{}] };
      if (sql.includes('FROM chat_message')) {
        return {
          rows: [
            {
              id: 'chat-2',
              user_id: 'fan-2',
              name: 'Fan 2',
              text: 'second',
              created_at: new Date('2026-12-27T00:00:01.000Z'),
            },
            {
              id: 'chat-1',
              user_id: 'fan-1',
              name: 'Fan',
              text: 'first',
              created_at: new Date('2026-12-27T00:00:00.000Z'),
            },
          ],
        };
      }
      throw new Error(`Unexpected database query: ${sql}`);
    },
  };
  const matches = {
    getBalls: async () => {
      beginReplay();
      await replayGate;
      return { balls: [ball(1), ball(2)] };
    },
  };
  const redis = {
    subscribe: async () => undefined,
    publish: async () => undefined,
  };
  const realtime = new RealtimeService(
    database as never as DatabaseService,
    matches as never as MatchesService,
    redis as never as RedisService,
  );
  const server: Server = createServer();
  let socket: WebSocket | undefined;
  try {
    await realtime.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const received: Record<string, unknown>[] = [];
    let resolveMessages!: () => void;
    let rejectMessages!: (error: Error) => void;
    const allMessages = new Promise<void>((resolve, reject) => {
      resolveMessages = resolve;
      rejectMessages = reject;
    });
    socket.on('message', (data) => {
      received.push(JSON.parse(String(data)) as Record<string, unknown>);
      if (received.filter((message) => message.type !== 'viewers').length === 5) {
        resolveMessages();
      }
    });
    socket.on('error', rejectMessages);
    await once(socket, 'open');
    await replayStarted;

    await realtime.emit('demo', ball(3));
    await realtime.emit('demo', {
      type: 'chat',
      id: 'chat-1',
      user: { id: 'fan-1', name: 'Fan' },
      text: 'first',
      createdAt: '2026-12-27T00:00:00.000Z',
    });
    await realtime.emit('demo', {
      type: 'chat',
      id: 'chat-3',
      user: { id: 'fan-3', name: 'Fan 3' },
      text: 'live',
      createdAt: '2026-12-27T00:00:01.000Z',
    });
    releaseReplay();
    await allMessages;

    const replayMessages = received.filter((message) => message.type !== 'viewers');
    assert.deepEqual(
      replayMessages.map((message) => message.type),
      ['ball', 'ball', 'ball', 'chat_history', 'chat'],
    );
    assert.deepEqual(
      replayMessages.slice(0, 3).map((message) => message.seq),
      [1, 2, 3],
    );
    assert.deepEqual(
      (replayMessages[3].messages as { id: string }[]).map((message) => message.id),
      ['chat-1', 'chat-2'],
    );
    assert.equal(replayMessages[4].id, 'chat-3');
  } finally {
    releaseReplay();
    if (socket?.readyState === WebSocket.OPEN) {
      socket.close();
      await once(socket, 'close');
    }
    await realtime.onApplicationShutdown();
    if (server.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

test('viewer count updates on open sockets periodically as a separate seq-free message', { timeout: 10000 }, async () => {
  const database = {
    query: async (sql: string) => {
      if (sql.includes('FROM cricket_match')) return { rowCount: 1, rows: [{}] };
      if (sql.includes('FROM chat_message')) return { rowCount: 0, rows: [] };
      throw new Error(`Unexpected database query: ${sql}`);
    },
  };
  const matches = { getBalls: async () => ({ balls: [] }) };
  const redis = {
    subscribe: async () => undefined,
    publish: async () => undefined,
  };
  const realtime = new RealtimeService(
    database as never as DatabaseService,
    matches as never as MatchesService,
    redis as never as RedisService,
  );
  const server: Server = createServer();
  let first: WebSocket | undefined;
  let second: WebSocket | undefined;
  const waitForViewerCount = (socket: WebSocket, count: number, timeoutMs = 3000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.off('message', onMessage);
        reject(new Error(`Did not receive viewer count ${count}`));
      }, timeoutMs);
      const onMessage = (data: Buffer) => {
        const message = JSON.parse(String(data)) as Record<string, unknown>;
        if (message.type !== 'viewers' || message.count !== count) return;
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message);
      };
      socket.on('message', onMessage);
    });

  try {
    await realtime.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    first = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const firstOne = waitForViewerCount(first, 1);
    await once(first, 'open');
    const one = await firstOne;
    assert.equal('seq' in one, false);

    const firstTwo = waitForViewerCount(first, 2);
    second = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const secondTwo = waitForViewerCount(second, 2);
    await once(second, 'open');
    const [existingCount, joiningCount] = await Promise.all([firstTwo, secondTwo]);
    assert.equal('seq' in existingCount, false);
    assert.equal('seq' in joiningCount, false);

    const backToOne = waitForViewerCount(first, 1);
    second.close();
    await once(second, 'close');
    const oneAgain = await backToOne;
    assert.equal('seq' in oneAgain, false);

    const periodicOne = await waitForViewerCount(first, 1, 6500);
    assert.equal('seq' in periodicOne, false);
  } finally {
    for (const socket of [first, second]) {
      if (socket?.readyState === WebSocket.OPEN) socket.close();
    }
    await realtime.onApplicationShutdown();
    if (server.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});
