import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PrismaService } from '@infrastructure/prisma/prisma.service';
import { TenantContextService } from '../context/tenant-context';

/**
 * Captures one access log row per request. Implemented as middleware (instead
 * of an interceptor) so requests rejected by guards (e.g. 401/403) are logged
 * too: interceptors only run after the guard pipeline succeeds.
 */
@Injectable()
export class AccessLogMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AccessLogMiddleware.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContextService: TenantContextService,
  ) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const accessLogEnabled = process.env.ACCESS_LOG_ENABLED;
    if (accessLogEnabled === '0' || accessLogEnabled === 'false') {
      next();
      return;
    }

    const startMs = Date.now();
    const method = req.method;
    const route = req.originalUrl || req.url;
    const ip = req.ip || 'unknown';
    const userAgent = req.headers['user-agent'] || null;

    res.on('finish', () => {
      const durationMs = Date.now() - startMs;
      const statusCode = res.statusCode;

      const tenantId = this.tenantContextService.getTenantId();
      const userId = this.tenantContextService.getUserId();
      const requestId = this.tenantContextService.getRequestId();

      this.prisma.accessLog
        .create({
          data: {
            method,
            route,
            statusCode,
            ip,
            userAgent,
            requestId,
            durationMs,
            ...(userId ? { user: { connect: { id: userId } } } : {}),
            ...(tenantId ? { tenant: { connect: { id: tenantId } } } : {}),
          },
        })
        .catch((error) => {
          this.logger.error(
            `CRITICAL: Failed to write access log for request ${requestId}`,
            error instanceof Error ? error.stack : String(error),
          );
        });
    });

    next();
  }
}
