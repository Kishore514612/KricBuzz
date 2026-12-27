import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AuthenticatedUser } from '../auth/auth.guard';
import { RedisService } from './redis.service';

const RATE_LIMIT_KEY = 'rate-limit';
export const RateLimit = (count: number, windowMs: number) =>
  SetMetadata(RATE_LIMIT_KEY, { count, windowMs });

interface RateLimitPolicy {
  count: number;
  windowMs: number;
}

type UserRequest = Request & { user?: AuthenticatedUser };

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RedisService) private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policy = this.reflector.getAllAndOverride<RateLimitPolicy>(
      RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!policy) return true;
    const request = context.switchToHttp().getRequest<UserRequest>();
    if (!request.user) throw new UnauthorizedException('Bearer token required');
    const count = await this.redis.consumeWindow(
      `rate:${request.user.id}:${request.route?.path ?? request.path}`,
      policy.count,
      policy.windowMs,
    );
    if (count > policy.count) {
      throw new HttpException('Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
