import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { BallDto } from '../matches/ball.types';
import { RealtimeService } from '../realtime/realtime.service';
import { LlmService } from './llm.service';

@Injectable()
export class CommentaryService {
  private readonly batch: BallDto[] = [];
  private flushing = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  enqueue(ball: BallDto): void {
    void this.persistTemplate(ball).catch((error: unknown) => {
      console.error('Unable to persist template commentary', error);
    });
    if (!this.realtime.hasViewers(ball.matchId)) return;
    this.batch.push(ball);
    if (this.batch.length >= 10) void this.flush();
  }

  private async flush(): Promise<void> {
    if (this.flushing || this.batch.length < 10) return;
    this.flushing = true;
    const items = this.batch.splice(0, 10);
    try {
      const roster = await this.database.query<{ name: string }>(
        'SELECT name FROM player',
      );
      const knownPlayers = new Set(
        roster.rows.map((player) => player.name.toLowerCase()),
      );
      const lines = await this.llm.commentOnBalls(items);
      for (let index = 0; index < items.length; index += 1) {
        const ball = items[index];
        const line = this.isValidLine(ball, lines[index], knownPlayers)
          ? lines[index]
          : this.template(ball);
        await this.storeAndEmit(ball, line);
      }
    } catch (error) {
      console.warn('Commentary batch failed; templates remain in use.', error);
      for (const ball of items) {
        await this.storeAndEmit(ball, this.template(ball)).catch(
          (storageError: unknown) => {
            console.error('Unable to emit fallback commentary', storageError);
          },
        );
      }
    } finally {
      this.flushing = false;
      if (this.batch.length >= 10) void this.flush();
    }
  }

  private async persistTemplate(ball: BallDto): Promise<void> {
    const line = this.template(ball);
    await this.database.query(
      `UPDATE ball SET commentary = $3
       WHERE match_id = $1 AND seq = $2 AND commentary IS NULL`,
      [ball.matchId, ball.seq, line],
    );
  }

  private async storeAndEmit(ball: BallDto, text: string): Promise<void> {
    await this.database.query(
      'UPDATE ball SET commentary = $3 WHERE match_id = $1 AND seq = $2',
      [ball.matchId, ball.seq, text],
    );
    await this.realtime.emit(ball.matchId, {
      type: 'commentary',
      ballSeq: ball.seq,
      text,
    });
  }

  private template(ball: BallDto): string {
    if (ball.wicket) {
      return `${ball.wicket.out.name} is out ${ball.wicket.kind}.`;
    }
    if (ball.extra?.type === 'wide') return 'Wide, one extra run.';
    if (ball.extra?.type === 'noball') return 'No-ball, one extra run.';
    if (ball.extra?.type === 'bye') return 'One bye, and the delivery counts.';
    if (ball.extra?.type === 'legbye') return 'One leg bye, and the delivery counts.';
    return `${ball.batter.name} scored ${ball.runsBat} off the bat.`;
  }

  private isValidLine(
    ball: BallDto,
    text: string,
    knownPlayers: ReadonlySet<string>,
  ): boolean {
    const players = [ball.batter, ball.nonStriker, ball.bowler, ball.wicket?.out]
      .filter((player): player is NonNullable<typeof player> => player !== null && player !== undefined);
    const participants = new Set(players.map((player) => player.id));
    const numbers = new Set([
      ball.seq,
      ball.cycle,
      ball.innings,
      ball.over,
      ball.legalBall,
      ball.runsBat,
      ...(ball.extra ? [ball.extra.runs] : []),
    ]);
    const digits = text.match(/\d+/g) ?? [];
    if (digits.some((value) => !numbers.has(Number(value)))) return false;

    const words: Record<string, number> = {
      zero: 0, one: 1, two: 2, three: 3, four: 4,
      five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    };
    for (const [word, value] of Object.entries(words)) {
      if (new RegExp(`\\b${word}\\b`, 'i').test(text) && !numbers.has(value)) {
        return false;
      }
    }

    for (const name of knownPlayers) {
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(`\\b${escapedName}\\b`, 'i').test(text)) continue;
      const isParticipant = players.some(
        (player) =>
          participants.has(player.id) &&
          player.name.toLowerCase() === name,
      );
      if (!isParticipant) return false;
    }
    return true;
  }
}
