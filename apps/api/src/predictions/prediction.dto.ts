import { IsIn, IsInt, Max, Min } from 'class-validator';

export class PredictionDto {
  @IsInt()
  @IsIn([1, 2])
  innings!: number;

  @IsInt()
  @Min(0)
  @Max(19)
  over!: number;

  @IsIn(['0-5', '6-10', '11+'])
  bucket!: '0-5' | '6-10' | '11+';
}
