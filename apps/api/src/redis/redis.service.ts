import {
  Injectable,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnApplicationShutdown {
  private readonly client: Redis;
  private readonly subscriber: Redis;
  private connecting?: Promise<void>;

  constructor() {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error('REDIS_URL must be configured');
    }
    this.client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.subscriber = this.client.duplicate({
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
  }

  async consumeWindow(key: string, limit: number, milliseconds: number): Promise<number> {
    await this.connect();
    try {
      const count = await this.client.eval(
        `local clock = redis.call('TIME')
         local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
         redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[2]))
         redis.call('ZADD', KEYS[1], now, ARGV[1])
         local count = redis.call('ZCARD', KEYS[1])
         redis.call('PEXPIRE', KEYS[1], ARGV[2])
         return count`,
        1,
        key,
        randomUUID(),
        milliseconds,
      );
      return Number(count);
    } catch {
      throw new ServiceUnavailableException('Rate limiter is unavailable');
    }
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.connect();
    try {
      await this.client.publish(channel, message);
    } catch {
      throw new ServiceUnavailableException('Event broker is unavailable');
    }
  }

  async acquireLock(key: string, token: string, milliseconds: number): Promise<boolean> {
    await this.connect();
    try {
      return (
        (await this.client.set(key, token, 'PX', milliseconds, 'NX')) === 'OK'
      );
    } catch {
      throw new ServiceUnavailableException('Distributed lock is unavailable');
    }
  }

  async releaseLock(key: string, token: string): Promise<void> {
    if (this.client.status !== 'ready') return;
    await this.client.eval(
      `if redis.call('GET', KEYS[1]) == ARGV[1]
       then return redis.call('DEL', KEYS[1]) else return 0 end`,
      1,
      key,
      token,
    );
  }

  async subscribe(
    channel: string,
    handler: (message: string) => void,
  ): Promise<void> {
    await this.connect();
    this.subscriber.on('message', (receivedChannel, message) => {
      if (receivedChannel === channel) handler(message);
    });
    await this.subscriber.subscribe(channel);
  }

  async unsubscribe(channel: string): Promise<void> {
    if (this.subscriber.status === 'ready') {
      await this.subscriber.unsubscribe(channel);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([
      this.client.status === 'ready'
        ? this.client.quit()
        : Promise.resolve(this.client.disconnect()),
      this.subscriber.status === 'ready'
        ? this.subscriber.quit()
        : Promise.resolve(this.subscriber.disconnect()),
    ]);
  }

  private async connect(): Promise<void> {
    if (this.client.status === 'ready' && this.subscriber.status === 'ready') {
      return;
    }
    if (!this.connecting) {
      this.connecting = Promise.all([
        this.client.status === 'wait' ? this.client.connect() : Promise.resolve(),
        this.subscriber.status === 'wait'
          ? this.subscriber.connect()
          : Promise.resolve(),
      ])
        .then(() => undefined)
        .catch((error: unknown) => {
          this.connecting = undefined;
          throw new ServiceUnavailableException('Redis is unavailable', {
            cause: error,
          });
        });
    }
    await this.connecting;
  }
}
