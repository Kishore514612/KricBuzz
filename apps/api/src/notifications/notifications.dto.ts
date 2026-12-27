import { Type } from 'class-transformer';
import {
  IsDefined,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class PushSubscriptionKeysDto {
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  p256dh!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(512)
  auth!: string;
}

export class BrowserPushSubscriptionDto {
  @IsUrl({ require_protocol: true })
  @MaxLength(2048)
  endpoint!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => PushSubscriptionKeysDto)
  keys!: PushSubscriptionKeysDto;
}

export class SubscribePushDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  matchId!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => BrowserPushSubscriptionDto)
  subscription!: BrowserPushSubscriptionDto;
}

export class UnsubscribePushDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => BrowserPushSubscriptionDto)
  subscription!: BrowserPushSubscriptionDto;
}
