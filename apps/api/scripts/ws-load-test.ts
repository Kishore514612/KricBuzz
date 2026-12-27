import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { RawData, WebSocket } from 'ws';

const suppliedUrl = process.argv[2];
const durationSeconds = Number(process.argv[3] ?? 60);
if (!suppliedUrl) {
  throw new Error(
    'Usage: npm run test:ws-load -w @krikbuzz/api -- <ws-or-http-url> [duration-seconds]',
  );
}
if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 3600) {
  throw new Error('Duration must be a whole number between 1 and 3600 seconds.');
}

const url = new URL(suppliedUrl);
if (url.protocol === 'http:') url.protocol = 'ws:';
if (url.protocol === 'https:') url.protocol = 'wss:';
if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
  throw new Error('URL must use ws://, wss://, http://, or https://.');
}
url.pathname = '/ws';
if (!url.searchParams.has('matchId')) url.searchParams.set('matchId', 'demo');
url.searchParams.delete('since');

const clientCount = 50;
const clients: WebSocket[] = [];
const pending = new Map<
  number,
  { receivedAt: Map<number, number>; timer: ReturnType<typeof setTimeout> }
>();
let completedBalls = 0;
let replaySeq: number | undefined;
let rejectOnFailure!: (error: Error) => void;
let resolveReady!: () => void;
const failed = new Promise<never>((_, reject) => {
  rejectOnFailure = reject;
});
const allClientsReady = new Promise<void>((resolve) => {
  resolveReady = resolve;
});
const readyClients = new Set<number>();

function observePrimaryClient(socket: WebSocket, clientIndex: number): void {
  socket.on('message', (data: RawData) => {
    let message: unknown;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    if (
      'type' in message &&
      message.type === 'chat_history' &&
      !readyClients.has(clientIndex)
    ) {
      readyClients.add(clientIndex);
      if (readyClients.size === clientCount) resolveReady();
      return;
    }
    if (readyClients.size !== clientCount) return;
    if (
      !('type' in message) ||
      message.type !== 'ball' ||
      !('seq' in message) ||
      typeof message.seq !== 'number'
    ) {
      return;
    }
    const seq = message.seq;
    let received = pending.get(seq);
    if (!received) {
      const timer = setTimeout(() => {
        rejectOnFailure(
          new Error(`Ball seq ${seq} did not reach all ${clientCount} clients within 1 second.`),
        );
      }, 1000);
      received = { receivedAt: new Map(), timer };
      pending.set(seq, received);
    }
    received.receivedAt.set(clientIndex, Date.now());
    if (received.receivedAt.size === clientCount) {
      clearTimeout(received.timer);
      pending.delete(seq);
      const times = [...received.receivedAt.values()];
      assert.ok(Math.max(...times) - Math.min(...times) <= 1000);
      completedBalls += 1;
      replaySeq ??= seq;
    }
  });
  socket.on('error', (error) => rejectOnFailure(error));
}

function connect(target: URL, clientIndex?: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target);
    clients.push(socket);
    if (clientIndex !== undefined) observePrimaryClient(socket, clientIndex);
    const timeout = setTimeout(() => {
      socket.terminate();
      reject(new Error('Timed out connecting to the WebSocket server.'));
    }, 10_000);
    socket.once('open', () => {
      clearTimeout(timeout);
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

function waitForBall(socket: WebSocket, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Timed out waiting for the replayed ball.'));
    }, timeoutMs);
    const onMessage = (data: RawData) => {
      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'ball' &&
        'seq' in message &&
        typeof message.seq === 'number'
      ) {
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message.seq);
      }
    };
    socket.on('message', onMessage);
  });
}

async function main(): Promise<void> {
  try {
    await Promise.all(
      Array.from({ length: clientCount }, (_, index) => connect(url, index)),
    );

    await Promise.race([
      allClientsReady,
      sleep(10_000).then(() => {
        throw new Error('Not all clients finished WebSocket initialization.');
      }),
      failed,
    ]);
    await Promise.race([sleep(durationSeconds * 1000), failed]);
    await Promise.race([sleep(1050), failed]);
    assert.ok(completedBalls > 0, `No ball reached all ${clientCount} clients during the test.`);
    assert.equal(pending.size, 0, 'At least one ball missed the 1-second delivery limit.');
    assert.ok(replaySeq !== undefined, 'No ball was selected for replay verification.');

    const replayUrl = new URL(url);
    replayUrl.searchParams.set('since', String(replaySeq - 1));
    const replaySocket = await connect(replayUrl);
    const replayedSeq = await waitForBall(replaySocket, 5000);
    assert.equal(replayedSeq, replaySeq);

    console.log(
      `${clientCount} clients received ${completedBalls} balls within 1 second; replay from since=${replaySeq - 1} returned seq=${replayedSeq}.`,
    );
  } finally {
    for (const entry of pending.values()) clearTimeout(entry.timer);
    for (const socket of clients) {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.terminate();
      }
    }
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
