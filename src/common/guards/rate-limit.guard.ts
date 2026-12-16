import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  canActivate(context: ExecutionContext): Promise<boolean> {
    const disabled = process.env.RATE_LIMIT_DISABLED;
    if (disabled === '1' || disabled === 'true') {
      return Promise.resolve(true);
    }
    return super.canActivate(context);
  }
}
