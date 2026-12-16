import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { ALLOW_INCLUDE_DELETED_KEY } from '@common/decorators/allow-include-deleted.decorator';
import type { AuthenticatedRequest } from '@common/interfaces/authenticated-request.interface';

const AUDIT_READ_PERMISSION = 'audit:READ';

/**
 * Architecturally enforces FR-014: the `includeDeleted` query parameter is
 * stripped unless the route is decorated with `@AllowIncludeDeleted()` AND the
 * caller holds the `audit:read` permission (platform admins bypass RBAC).
 */
@Injectable()
export class IncludeDeletedInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const allowedByDecorator = this.reflector.getAllAndOverride<boolean>(
      ALLOW_INCLUDE_DELETED_KEY,
      [context.getHandler(), context.getClass()],
    );

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const hasAuditPermission =
      request.user?.isPlatformAdmin === true ||
      request.effectivePermissions?.has(AUDIT_READ_PERMISSION) === true;

    if (!(allowedByDecorator === true && hasAuditPermission)) {
      const query = request.query as Record<string, unknown> | undefined;
      if (query && 'includeDeleted' in query) {
        const sanitized = { ...query };
        delete sanitized.includeDeleted;
        // In Express 5 `req.query` is a re-parsing getter that returns a NEW
        // object on every access, so mutating it has no effect. Shadow it with
        // an own data property so downstream pipes/handlers read the stripped
        // query (FR-014).
        Object.defineProperty(request, 'query', {
          value: sanitized,
          configurable: true,
          enumerable: true,
          writable: true,
        });
      }
    }

    return next.handle();
  }
}
