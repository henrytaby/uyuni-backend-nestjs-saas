import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantContextService } from '../context/tenant-context';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { PrismaService } from '@infrastructure/prisma/prisma.service';

interface CacheEntry {
  isValid: boolean;
  expiresAt: number;
}

@Injectable()
export class TenantGuard implements CanActivate {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly CACHE_TTL_MS = 60000;

  constructor(
    private readonly reflector: Reflector,
    private readonly tenantContextService: TenantContextService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const bypassTenant = this.reflector.getAllAndOverride<boolean>(
      'bypassTenant',
      [context.getHandler(), context.getClass()],
    );

    if (bypassTenant) {
      return true;
    }

    const tenantId = this.tenantContextService.getTenantId();
    const userId = this.tenantContextService.getUserId();
    const isPlatformAdmin = this.tenantContextService.getIsPlatformAdmin();

    if (!tenantId) {
      throw new UnauthorizedException('Tenant context is required');
    }

    if (isPlatformAdmin) {
      return true;
    }

    if (!userId) {
      throw new ForbiddenException(
        'User context is required for tenant access',
      );
    }

    const cacheKey = `${tenantId}:${userId}`;
    const now = Date.now();
    const cached = this.cache.get(cacheKey);

    if (cached && cached.expiresAt > now) {
      if (!cached.isValid) {
        throw new ForbiddenException('User is not a member of this tenant');
      }
      return true;
    }

    const membership = await this.prisma.tenantUser.findFirst({
      where: {
        userId,
        tenantId,
        isActive: true,
      },
    });

    const isValid = !!membership;
    this.cache.set(cacheKey, {
      isValid,
      expiresAt: now + this.CACHE_TTL_MS,
    });

    // Simple cache eviction to prevent unbounded growth
    if (this.cache.size > 10000) {
      for (const [key, value] of this.cache.entries()) {
        if (value.expiresAt <= now) {
          this.cache.delete(key);
        }
      }
    }

    if (!isValid) {
      throw new ForbiddenException('User is not a member of this tenant');
    }

    return true;
  }
}
