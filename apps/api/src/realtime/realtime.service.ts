import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Server as HttpServer } from 'node:http';
import { TLSSocket } from 'node:tls';
import { WebSocket, WebSocketServer } from 'ws';
import { DatabaseService } from '../database/database.service';
import { BallDto } from '../matches/ball.types';
import { MatchesService } from '../matches/matches.service';
import { RedisService } from '../redis/redis.service';

interface ChatDto {
  type: 'chat';
  id: string;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

type SocketMessage =
  | BallDto
  | ChatDto
  | { type: 'commentary'; ballSeq: number; text: string }
  | { type: 'chat_history'; messages: Omit<ChatDto, 'type'>[] }
  | {
      type: 'over_result';
      cycle: number;
      innings: number;
      over: number;
      runs: number;
      bucket: '0-5' | '6-10' | '11+';
    }
  | {
      type: 'summary';
      cycle: number;
      innings: number;
      text: string;
      highlights: [string, string, string];
    }
  | { type: 'viewers'; count: number };

type ViewerPresenceMessage = { type: 'viewer_presence'; count: number };

interface SocketClient {
  matchId: string;
  socket: WebSocket;
  lastBallSeq: number;
  ballsReady: boolean;
  chatReady: boolean;
  bufferedBalls: BallDto[];
  bufferedChats: ChatDto[];
  alive: boolean;
}

interface ChatRow {
  id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

@Injectable()
export class RealtimeService {
  private readonly instanceId = randomUUID();
  private readonly events = new EventEmitter();
  private readonly clients = new Set<SocketClient>();
  private readonly viewerPresence = new Map<
    string,
    { matchId: string; count: number; updatedAt: number }
  >();
  private server?: WebSocketServer;
  private pingTimer?: NodeJS.Timeout;
  private viewerTimer?: NodeJS.Timeout;
  private redisSubscribed = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(MatchesService) private readonly matches: MatchesService,
    @Inject(RedisService) private readonly redis: RedisService,
  ) {}

  async attach(httpServer: HttpServer): Promise<void> {
    this.server = new WebSocketServer({ noServer: true });
    if (!this.redisSubscribed) {
      await this.redis.subscribe('krikbuzz:events', (message) => {
        try {
          const event = JSON.parse(message) as {
            origin: string;
            matchId: string;
            payload: SocketMessage | ViewerPresenceMessage;
          };
          if (event.origin !== this.instanceId) {
            if (event.payload.type === 'viewer_presence') {
              this.viewerPresence.set(`${event.origin}\0${event.matchId}`, {
                matchId: event.matchId,
                count: event.payload.count,
                updatedAt: Date.now(),
              });
              this.broadcastLocal(event.matchId, {
                type: 'viewers',
                count: this.getViewerCount(event.matchId),
              });
              return;
            }
            this.broadcastLocal(event.matchId, event.payload);
          }
        } catch (error) {
          console.error('Ignored invalid realtime event from Redis', error);
        }
      });
      this.redisSubscribed = true;
    }
    httpServer.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') return;
      if (
        process.env.NODE_ENV === 'production' &&
        !(request.socket instanceof TLSSocket && request.socket.encrypted) &&
        request.headers['x-forwarded-proto'] !== 'https'
      ) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      const matchId = url.searchParams.get('matchId');
      const sinceValue = url.searchParams.get('since');
      if (!matchId || (sinceValue !== null && !/^\d+$/.test(sinceValue))) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      const since = sinceValue === null ? undefined : Number(sinceValue);
      if (since !== undefined && !Number.isSafeInteger(since)) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      this.server?.handleUpgrade(request, socket, head, (webSocket) => {
        void this.initializeClient(webSocket, matchId, since).catch((error: unknown) => {
          console.error('WebSocket initialization failed', error);
          webSocket.close(1011, 'Unable to initialize live feed');
        });
      });
    });

    this.pingTimer = setInterval(() => this.pingClients(), 25_000);
    this.viewerTimer = setInterval(() => {
      void this.publishViewerHeartbeats();
    }, 5_000);
  }

  async emit(matchId: string, payload: SocketMessage): Promise<void> {
    this.broadcastLocal(matchId, payload);
    try {
      await this.redis.publish(
        'krikbuzz:events',
        JSON.stringify({ origin: this.instanceId, matchId, payload }),
      );
    } catch (error) {
      console.error('Realtime event could not be shared through Redis', error);
    }
  }

  hasViewers(matchId: string): boolean {
    return [...this.clients].some(
      (client) =>
        client.matchId === matchId &&
        client.socket.readyState === WebSocket.OPEN,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.viewerTimer) clearInterval(this.viewerTimer);
    const activeMatchIds = new Set(
      [...this.clients]
        .filter((client) => client.socket.readyState === WebSocket.OPEN)
        .map((client) => client.matchId),
    );
    await Promise.all([...activeMatchIds].map((matchId) => this.publishViewerPresence(matchId, 0)));
    for (const client of this.clients) client.socket.close(1001, 'Server shutting down');
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }

  private async initializeClient(
    socket: WebSocket,
    matchId: string,
    requestedSince?: number,
  ): Promise<void> {
    const matchExists = await this.database.query(
      'SELECT 1 FROM cricket_match WHERE id = $1',
      [matchId],
    );
    if (!matchExists.rowCount) {
      socket.close(1008, 'Unknown match');
      return;
    }
    const client: SocketClient = {
      matchId,
      socket,
      lastBallSeq: requestedSince ?? 0,
      ballsReady: false,
      chatReady: false,
      bufferedBalls: [],
      bufferedChats: [],
      alive: true,
    };
    this.clients.add(client);
    void this.publishViewerPresence(matchId, this.localViewerCount(matchId));
    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('close', () => this.removeClient(client));
    socket.on('error', (error) => {
      console.error('WebSocket connection error', error);
      this.removeClient(client);
    });

    let lastSeq = requestedSince;
    if (lastSeq === undefined) {
      const latest = await this.database.query<{ seq: string }>(
        'SELECT COALESCE(MAX(seq), 0)::text AS seq FROM ball WHERE match_id = $1',
        [matchId],
      );
      lastSeq = Number(latest.rows[0].seq);
    }
    client.lastBallSeq = lastSeq;
    const replay = await this.matches.getBalls(matchId, lastSeq);
    for (const ball of replay.balls) this.sendBall(client, ball);
    client.ballsReady = true;
    client.bufferedBalls
      .sort((left, right) => left.seq - right.seq)
      .forEach((ball) => this.sendBall(client, ball));
    client.bufferedBalls = [];

    const history = await this.database.query<ChatRow>(
      `SELECT c.id, c.user_id, u.name, c.text, c.created_at
       FROM chat_message c JOIN app_user u ON u.id = c.user_id
       WHERE c.match_id = $1
       ORDER BY c.created_at DESC, c.id DESC LIMIT 50`,
      [matchId],
    );
    const messages = history.rows.reverse().map((row) => ({
      id: row.id,
      user: { id: row.user_id, name: row.name },
      text: row.text,
      createdAt: row.created_at.toISOString(),
    }));
    const historicalIds = new Set(messages.map((message) => message.id));
    this.send(client, { type: 'chat_history', messages });
    client.chatReady = true;
    for (const chat of client.bufferedChats) {
      if (!historicalIds.has(chat.id)) this.send(client, chat);
    }
    client.bufferedChats = [];
  }

  private broadcastLocal(matchId: string, payload: SocketMessage): void {
    const serialized = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.matchId !== matchId || client.socket.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (payload.type === 'ball' && !client.ballsReady) {
        client.bufferedBalls.push(payload);
      } else if (payload.type === 'chat' && !client.chatReady) {
        client.bufferedChats.push(payload);
      } else if (payload.type === 'ball') {
        if (payload.seq > client.lastBallSeq) {
          client.lastBallSeq = payload.seq;
          this.sendSerialized(client, serialized);
        }
      } else {
        this.sendSerialized(client, serialized);
      }
    }
  }

  private sendBall(client: SocketClient, ball: BallDto): void {
    if (ball.seq <= client.lastBallSeq) return;
    client.lastBallSeq = ball.seq;
    this.send(client, ball);
  }

  private send(client: SocketClient, payload: SocketMessage): void {
    this.sendSerialized(client, JSON.stringify(payload));
  }

  private sendSerialized(client: SocketClient, serialized: string): void {
    if (client.socket.readyState !== WebSocket.OPEN) return;
    if (client.socket.bufferedAmount > 1_000_000) {
      client.socket.close(1013, 'Client is too slow');
      this.clients.delete(client);
      return;
    }
    client.socket.send(serialized);
  }

  private pingClients(): void {
    for (const client of this.clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      if (!client.alive || client.socket.bufferedAmount > 1_000_000) {
        client.socket.terminate();
        this.clients.delete(client);
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }

  private localViewerCount(matchId: string): number {
    return [...this.clients].filter(
      (client) =>
        client.matchId === matchId &&
        client.socket.readyState === WebSocket.OPEN,
    ).length;
  }

  private getViewerCount(matchId: string): number {
    const now = Date.now();
    let count = 0;
    for (const [key, presence] of this.viewerPresence) {
      if (now - presence.updatedAt > 15_000) {
        this.viewerPresence.delete(key);
      } else if (presence.matchId === matchId) {
        count += presence.count;
      }
    }
    return count;
  }

  private removeClient(client: SocketClient): void {
    if (!this.clients.delete(client)) return;
    void this.publishViewerPresence(
      client.matchId,
      this.localViewerCount(client.matchId),
    );
  }

  private async publishViewerHeartbeats(): Promise<void> {
    const matchIds = new Set(
      [...this.clients]
        .filter((client) => client.socket.readyState === WebSocket.OPEN)
        .map((client) => client.matchId),
    );
    await Promise.all(
      [...matchIds].map((matchId) =>
        this.publishViewerPresence(matchId, this.localViewerCount(matchId)),
      ),
    );
  }

  private async publishViewerPresence(matchId: string, count: number): Promise<void> {
    const key = `${this.instanceId}\0${matchId}`;
    this.viewerPresence.set(key, { matchId, count, updatedAt: Date.now() });
    this.broadcastLocal(matchId, {
      type: 'viewers',
      count: this.getViewerCount(matchId),
    });
    try {
      await this.redis.publish(
        'krikbuzz:events',
        JSON.stringify({
          origin: this.instanceId,
          matchId,
          payload: { type: 'viewer_presence', count },
        }),
      );
    } catch (error) {
      console.error(
        'Viewer count could not be shared through Redis',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
