export interface SimulatorState {
  innings: 1 | 2;
  over: number;
  legalBall: number;
  overStarted: boolean;
  battingTeamId: string;
  bowlingTeamId: string;
  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;
  inningsRuns: number;
  inningsWickets: number;
  target: number | null;
  dismissedIds: string[];
  nextBatterOrder: number;
  overRuns: number;
}

export type ForcedDelivery =
  | { action: 'wicket' }
  | { action: 'four' }
  | { action: 'six' }
  | { action: 'runs'; runs: 0 | 1 | 2 | 3 };
