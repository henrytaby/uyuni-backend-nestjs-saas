import { Inject, Injectable, NestMiddleware } from '@nestjs/common';
import { requestContextStorage } from '../interceptors/request-context.interceptor';
import {
  TENANT_CONTEXT_SOURCE,
  type TenantContextSource,
} from './tenant-context-source';
import type { TenantContext } from './tenant-context';
import type { Request, Response, NextFunction } from 'express';

@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(
    @Inject(TENANT_CONTEXT_SOURCE)
    private readonly source: TenantContextSource,
  ) {}

  use(
    req: Request & { id?: string },
    _res: Response,
    next: NextFunction,
  ): void {
    const ctx = this.source(req);

    // Expose the context lazily. Middleware runs before the global
    // JwtAuthGuard, so `req.user` (and therefore the tenant source) is not
    // populated yet at this point. Reading the values on demand — after the
    // guard has attached `req.user` — keeps tenant/platform-admin context
    // correct for guards, interceptors and handlers.
    const store: TenantContext = {
      requestId: req.id ?? '',
      get tenantId() {
        return ctx.tenantId;
      },
      get userId() {
        return ctx.userId;
      },
      get isPlatformAdmin() {
        return ctx.isPlatformAdmin;
      },
    };

    requestContextStorage.run(store, () => next());
  }
}
