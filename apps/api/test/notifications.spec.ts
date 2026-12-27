import assert from 'node:assert/strict';
import { test } from 'node:test';
import webPush = require('web-push');
import { DatabaseService } from '../src/database/database.service';
import { PushNotificationService } from '../src/notifications/push-notification.service';

test('stores a push subscription for an existing match', async () => {
  const keys = webPush.generateVAPIDKeys();
  const previous = {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT,
  };
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:test@example.com';

  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const database = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return sql.startsWith('SELECT')
        ? { rowCount: 1, rows: [{ id: 'demo' }] }
        : { rowCount: 1, rows: [] };
    },
  };

  try {
    const service = new PushNotificationService(database as never as DatabaseService);
    assert.deepEqual(
      await service.subscribe('demo', {
        endpoint: 'https://push.example.test/subscription',
        keys: { p256dh: 'p256dh', auth: 'auth' },
      }),
      { subscribed: true },
    );
    assert.equal(calls.length, 2);
    assert.match(calls[1].sql, /ON CONFLICT \(endpoint\) DO UPDATE/);
    assert.deepEqual(calls[1].values?.slice(1), [
      'demo',
      'https://push.example.test/subscription',
      'p256dh',
      'auth',
    ]);
  } finally {
    if (previous.publicKey === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = previous.publicKey;
    if (previous.privateKey === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = previous.privateKey;
    if (previous.subject === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = previous.subject;
  }
});
