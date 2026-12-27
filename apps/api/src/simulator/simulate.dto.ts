import { IsIn, IsInt, Max, Min, ValidateIf } from 'class-validator';
import { ForcedDelivery } from './simulator.types';

export class SimulateDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['wicket', 'four', 'six', 'runs'])
  action?: ForcedDelivery['action'];

  @ValidateIf((_object, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(3)
  runs?: number;
}
