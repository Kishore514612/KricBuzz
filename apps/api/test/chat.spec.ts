import assert from 'node:assert/strict';
import test from 'node:test';
import { UnprocessableEntityException } from '@nestjs/common';
import { ChatService } from '../src/chat/chat.service';

function createService() {
  let insertedText = '';
  let moderationCalls = 0;
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('SELECT 1 FROM cricket_match')) {
        return { rowCount: 1, rows: [{}] };
      }
      if (sql.includes('INSERT INTO chat_message')) {
        insertedText = String(values[3]);
        return {
          rowCount: 1,
          rows: [{
            id: 'chat-1',
            user_id: 'fan-1',
            name: 'Fan',
            text: insertedText,
            created_at: new Date('2026-12-27T00:00:00.000Z'),
          }],
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = new ChatService(
    database as never,
    { moderate: async () => { moderationCalls += 1; return true; } } as never,
    { emit: async () => undefined } as never,
  );
  return { service, getInsertedText: () => insertedText, getModerationCalls: () => moderationCalls };
}

test('local chat blocklist matches whole words without concatenating spaces', async () => {
  const { service, getInsertedText, getModerationCalls } = createService();
  const sent = await service.send('demo', 'fan-1', 'this hit was huge');
  assert.equal(sent.message.text, 'this hit was huge');
  assert.equal(getInsertedText(), 'this hit was huge');
  assert.equal(getModerationCalls(), 1);

  await assert.rejects(
    service.send('demo', 'fan-1', 'that was shit!'),
    UnprocessableEntityException,
  );
  assert.equal(getModerationCalls(), 1);
});
