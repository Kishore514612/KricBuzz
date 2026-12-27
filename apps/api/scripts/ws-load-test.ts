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
  {
    receivedAt: Map<number, number>;
    firstAt: number;
    expired: boolean;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const perClientLatency = Array.from({ length: clientCount }, () => ({
  count: 0,
  sumMs: 0,
  maxMs: Number.NEGATIVE_INFINITY,
  minMs: Number.POSITIVE_INFINITY,
}));
let completedBalls = 0;
let missedBallCount = 0;
let slowestDeliveryMs = 0;
let longestBallGapMs = 0;
let replaySeq: number | undefined;
let rejectOnFailure!: (error: Error) => void;
let resolveReady!: () => void;
let clockOffsetMs = 0;
let clockOffsetUncertaintyMs = 0;
let bestClockProbeRttMs = Number.POSITIVE_INFINITY;
let clockCalibrated = false;
const failed = new Promise<never>((_, reject) => {
  rejectOnFailure = reject;
});
const allClientsReady = new Promise<void>((resolve) => {
  resolveReady = resolve;
});
const readyClients = new Set<number>();
const lastSeqByClient = new Map<number, number>();
const lastBallAtByClient = new Map<number, number>();
const missedSequences = new Map<number, Set<number>>();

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
      typeof message.seq !== 'number' ||
      !('createdAt' in message) ||
      typeof message.createdAt !== 'string'
    ) {
      return;
    }
    const seq = message.seq;
    const previousSeq = lastSeqByClient.get(clientIndex);
    if (previousSeq !== undefined && seq <= previousSeq) return;
    if (previousSeq !== undefined && seq > previousSeq + 1) {
      for (let missing = previousSeq + 1; missing < seq; missing += 1) {
        const clientsMissing = missedSequences.get(missing) ?? new Set<number>();
        clientsMissing.add(clientIndex);
        missedSequences.set(missing, clientsMissing);
      }
    }
    lastSeqByClient.set(clientIndex, Math.max(previousSeq ?? seq, seq));
    const receivedWallTime = Date.now();
    const receivedMonotonicTime = performance.now();
    const previousBallAt = lastBallAtByClient.get(clientIndex);
    if (previousBallAt !== undefined) {
      const gapMs = receivedMonotonicTime - previousBallAt;
      longestBallGapMs = Math.max(longestBallGapMs, gapMs);
      if (gapMs > 3000) {
        rejectOnFailure(
          new Error(
            `Client ${clientIndex + 1} observed a ${gapMs.toFixed(1)} ms gap between consecutive balls (maximum 3000 ms).`,
          ),
        );
      }
    }
    lastBallAtByClient.set(clientIndex, receivedMonotonicTime);
    const createdAt = Date.parse(message.createdAt);
    if (!Number.isFinite(createdAt)) {
      rejectOnFailure(new Error(`Ball seq ${seq} has an invalid createdAt timestamp.`));
      return;
    }
    const adjustedLatencyMs = receivedWallTime - createdAt + clockOffsetMs;
    const clientLatency = perClientLatency[clientIndex];
    clientLatency.count += 1;
    clientLatency.sumMs += adjustedLatencyMs;
    clientLatency.minMs = Math.min(clientLatency.minMs, adjustedLatencyMs);
    clientLatency.maxMs = Math.max(clientLatency.maxMs, adjustedLatencyMs);
    let received = pending.get(seq);
    if (!received) {
      const timer = setTimeout(() => {
        const incomplete = pending.get(seq);
        if (incomplete && !incomplete.expired) {
          incomplete.expired = true;
          missedBallCount += 1;
        }
      }, 1000);
      received = {
        receivedAt: new Map(),
        firstAt: receivedMonotonicTime,
        expired: false,
        timer,
      };
      pending.set(seq, received);
    }
    received.receivedAt.set(clientIndex, receivedMonotonicTime);
    if (received.receivedAt.size === clientCount) {
      clearTimeout(received.timer);
      pending.delete(seq);
      const times = [...received.receivedAt.values()];
      const deliveryTimeMs = Math.max(...times) - received.firstAt;
      slowestDeliveryMs = Math.max(slowestDeliveryMs, deliveryTimeMs);
      if (deliveryTimeMs <= 1000 && !received.expired) completedBalls += 1;
      else if (!received.expired) missedBallCount += 1;
      clearTimeout(received.timer);
      pending.delete(seq);
      replaySeq ??= seq;
    }
  });
  socket.on('error', (error) => rejectOnFailure(error));
}

function connect(target: URL, clientIndex?: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const requestStartedAt = Date.now();
    const socket = new WebSocket(target);
    clients.push(socket);
    if (clientIndex !== undefined) observePrimaryClient(socket, clientIndex);
    socket.once('upgrade', (response) => {
      if (clientIndex === undefined) return;
      const requestEndedAt = Date.now();
      const responseDate = response.headers.date;
      const serverDateMs = responseDate ? Date.parse(responseDate) : Number.NaN;
      const roundTripMs = requestEndedAt - requestStartedAt;
      if (
        Number.isFinite(serverDateMs) &&
        roundTripMs < bestClockProbeRttMs
      ) {
        bestClockProbeRttMs = roundTripMs;
        clockOffsetMs =
          serverDateMs + 500 - (requestStartedAt + requestEndedAt) / 2;
        clockOffsetUncertaintyMs = 500 + roundTripMs / 2;
        clockCalibrated = true;
      }
    });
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
    if (!clockCalibrated) {
      throw new Error('WebSocket handshake did not provide a usable Date header.');
    }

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
    assert.ok(replaySeq !== undefined, 'No ball was selected for replay verification.');

    const replayUrl = new URL(url);
    replayUrl.searchParams.set('since', String(replaySeq - 1));
    const replaySocket = await connect(replayUrl);
    const replayedSeq = await waitForBall(replaySocket, 5000);
    assert.equal(replayedSeq, replaySeq);

    console.log(
      `${clientCount} clients: ${completedBalls} balls reached everyone within 1 second; slowest first-to-last arrival ${slowestDeliveryMs.toFixed(1)} ms; longest per-client ball gap ${longestBallGapMs.toFixed(1)} ms (limit 3000 ms); ${missedBallCount} balls missed the 1-second window; ${missedSequences.size} sequence numbers were missed by ${[...missedSequences.values()].reduce((total, clientsMissing) => total + clientsMissing.size, 0)} client-deliveries. Replay since=${replaySeq - 1} returned seq=${replayedSeq}.`,
    );
    console.log(
      `createdAt-to-receipt latency uses an HTTP Date-header clock-offset estimate of ${clockOffsetMs.toFixed(0)} ms (+/- ${clockOffsetUncertaintyMs.toFixed(0)} ms from header precision and RTT); CDN/proxy-to-app clock difference is not independently known.`,
    );
    console.log('Per-client adjusted createdAt-to-receipt latency:');
    for (const [clientIndex, stats] of perClientLatency.entries()) {
      if (stats.count === 0) {
        console.log(`  client ${clientIndex + 1}: no balls received`);
      } else {
        console.log(
          `  client ${clientIndex + 1}: avg ${(stats.sumMs / stats.count).toFixed(1)} ms, min ${stats.minMs.toFixed(1)} ms, max ${stats.maxMs.toFixed(1)} ms (${stats.count} balls)`,
        );
      }
    }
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
