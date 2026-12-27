import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { QueryResultRow } from 'pg';
import webPush = require('web-push');
import { DatabaseService } from '../database/database.service';
import { BallDto } from '../matches/ball.types';
import { BrowserPushSubscriptionDto } from './notifications.dto';

interface SubscriptionRow extends QueryResultRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

@Injectable()
export class PushNotificationService {
  private readonly logger = new Logger(PushNotificationService.name);
  private readonly vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
  private readonly configured = Boolean(
    process.env.VAPID_PUBLIC_KEY &&
      this.vapidPrivateKey &&
      process.env.VAPID_SUBJECT,
  );

  get publicKey(): string | null {
    return this.configured ? process.env.VAPID_PUBLIC_KEY! : null;
  }

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {
    if (this.configured) {
      webPush.setVapidDetails(
        process.env.VAPID_SUBJECT!,
        process.env.VAPID_PUBLIC_KEY!,
        this.vapidPrivateKey!,
      );
    } else if (this.publicKey || this.vapidPrivateKey || process.env.VAPID_SUBJECT) {
      this.logger.warn('Push notifications disabled: VAPID configuration is incomplete');
    }
  }

  async subscribe(
    matchId: string,
    subscription: BrowserPushSubscriptionDto,
  ): Promise<{ subscribed: true }> {
    if (!this.configured) {
      throw new ServiceUnavailableException({
        code: 'PUSH_NOT_CONFIGURED',
        message: 'Wicket notifications are not configured.',
      });
    }
    const match = await this.database.query<{ id: string }>(
      'SELECT id FROM cricket_match WHERE id = $1',
      [matchId],
    );
    if (!match.rowCount) throw new NotFoundException('Unknown match');

    await this.database.query(
      `INSERT INTO push_subscription (id, match_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE SET
         match_id = EXCLUDED.match_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth`,
      [
        randomUUID(),
        matchId,
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
      ],
    );
    return { subscribed: true };
  }

  async unsubscribe(
    subscription: BrowserPushSubscriptionDto,
  ): Promise<{ unsubscribed: true }> {
    await this.database.query(
      `DELETE FROM push_subscription
       WHERE endpoint = $1 AND p256dh = $2 AND auth = $3`,
      [
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
      ],
    );
    return { unsubscribed: true };
  }

  async notifyWicket(matchId: string, ball: BallDto): Promise<void> {
    if (!this.configured || !ball.wicket) return;
    const subscriptions = await this.database.query<SubscriptionRow>(
      `SELECT endpoint, p256dh, auth
       FROM push_subscription WHERE match_id = $1`,
      [matchId],
    );
    const payload = JSON.stringify({
      title: 'Wicket!',
      body: `${ball.wicket.out.name} is out (${ball.wicket.kind}).`,
      tag: `krikbuzz-${matchId}-${ball.seq}`,
      url: '/',
    });

    await Promise.all(
      subscriptions.rows.map(async (subscription) => {
        try {
          await webPush.sendNotification(
            {
              endpoint: subscription.endpoint,
              keys: { p256dh: subscription.p256dh, auth: subscription.auth },
            },
            payload,
          );
        } catch (error) {
          const statusCode =
            typeof error === 'object' &&
            error !== null &&
            'statusCode' in error &&
            typeof error.statusCode === 'number'
              ? error.statusCode
              : undefined;
          if (statusCode === 404 || statusCode === 410) {
            await this.database.query(
              'DELETE FROM push_subscription WHERE endpoint = $1',
              [subscription.endpoint],
            );
          } else {
            this.logger.error(
              `Wicket push delivery failed (HTTP ${statusCode ?? 'unknown'}).`,
            );
          }
        }
      }),
    );
  }
}
