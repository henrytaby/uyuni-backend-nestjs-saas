import { SetMetadata } from '@nestjs/common';

export const ALLOW_INCLUDE_DELETED_KEY = 'allow_include_deleted';

/**
 * Marks a route as allowed to receive the `includeDeleted` query parameter.
 * The `IncludeDeletedInterceptor` strips the parameter unless this decorator
 * is present AND the caller holds the `audit:read` permission (FR-014).
 *
 * Reserved FR-014 opt-in contract: currently no route is decorated (existing
 * `audit:READ` list endpoints use cursor pagination and do not consume
 * `includeDeleted`). Apply this to future `audit:READ` DataTable routes that
 * explicitly accept the parameter.
 */
export const AllowIncludeDeleted = () =>
  SetMetadata(ALLOW_INCLUDE_DELETED_KEY, true);
