export interface PlayerDto {
  id: string;
  name: string;
  teamId: string;
}

export interface BallDto {
  type: 'ball';
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  legalBall: number;
  batter: PlayerDto;
  nonStriker: PlayerDto;
  bowler: PlayerDto;
  runsBat: number;
  extra: { type: string; runs: number } | null;
  wicket: { kind: string; out: PlayerDto } | null;
  commentary?: string | null;
  createdAt: string;
}
