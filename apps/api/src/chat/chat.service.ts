import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { QueryResultRow } from 'pg';
import { LlmService } from '../ai/llm.service';
import { DatabaseService } from '../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';

interface ChatRow extends QueryResultRow {
  id: string;
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

const DEFAULT_BLOCKLIST = [
  'fuck',
  'shit',
  'bitch',
  'asshole',
  'madarchod',
  'bhenchod',
  'chutiya',
  'gaand',
];

@Injectable()
export class ChatService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  async send(matchId: string, userId: string, rawText: string) {
    const text = rawText.trim();
    const length = Array.from(text).length;
    if (length < 1 || length > 300) {
      throw new UnprocessableEntityException('Message must be 1 to 300 characters');
    }
    const matchExists = await this.database.query(
      'SELECT 1 FROM cricket_match WHERE id = $1',
      [matchId],
    );
    if (!matchExists.rowCount) throw new NotFoundException('Unknown match');
    if (this.isBlocked(text)) {
      throw new UnprocessableEntityException('Message was rejected by moderation');
    }
    let allowed: boolean;
    try {
      allowed = await this.llm.moderate(text);
    } catch {
      throw new ServiceUnavailableException({
        code: 'MODERATION_UNAVAILABLE',
        message: 'Moderation is temporarily unavailable',
      });
    }
    if (!allowed) {
      throw new UnprocessableEntityException('Message was rejected by moderation');
    }

    const result = await this.database.query<ChatRow>(
      `INSERT INTO chat_message (id, match_id, user_id, text)
       SELECT $1, m.id, u.id, $4
       FROM cricket_match m CROSS JOIN app_user u
       WHERE m.id = $2 AND u.id = $3
       RETURNING chat_message.id, chat_message.match_id, chat_message.user_id,
                 (SELECT name FROM app_user WHERE id = chat_message.user_id) AS name,
                 chat_message.text, chat_message.created_at`,
      [randomUUID(), matchId, userId, text],
    );
    if (!result.rowCount) {
      const match = await this.database.query(
        'SELECT 1 FROM cricket_match WHERE id = $1',
        [matchId],
      );
      if (!match.rowCount) throw new NotFoundException('Unknown match');
      throw new NotFoundException('User does not exist');
    }
    const row = result.rows[0];
    const message = {
      id: row.id,
      user: { id: row.user_id, name: row.name },
      text: row.text,
      createdAt: row.created_at.toISOString(),
    };
    await this.realtime.emit(matchId, { type: 'chat', ...message });
    return { message };
  }

  private isBlocked(text: string): boolean {
    const normalizeWords = (value: string) =>
      value
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    const words = normalizeWords(text);
    const configured = process.env.LOCAL_BLOCKLIST
      ?.split(',')
      .map((term) => normalizeWords(term))
      .filter((term) => term.length > 0);
    const terms = configured?.length ? configured : DEFAULT_BLOCKLIST.map(normalizeWords);
    return terms.some((term) => {
      if (!term.length) return false;
      return words.some((_, start) =>
        term.every((word, offset) => words[start + offset] === word),
      );
    });
  }
}
