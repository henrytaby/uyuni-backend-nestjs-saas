import { InjectionToken } from '@nestjs/common';

/**
 * Injection token carrying the set of Prisma model names that are
 * tenant-scoped (carry a `tenant_id` column + RLS policy).
 *
 * New domain modules register their tenant-scoped models here instead of
 * editing a hardcoded set inside the extension (Open/Closed Principle).
 * The default seed is `['TenantUser']` — future tenant-scoped entities
 * (CRM, Sales, Inventory, ...) append their model name via a provider
 * override when their module lands.
 */
export const TENANT_SCOPED_MODELS: InjectionToken<ReadonlySet<string>> =
  'TENANT_SCOPED_MODELS';

/**
 * Default tenant-scoped models for spec 002 (TenantUser only).
 *
 * Note: `AccessLog` and `ChangeRecord` are tenant-scoped logically, but they allow
 * NULL `tenantId` (for unauthenticated/public requests). Therefore, they are NOT
 * added to TENANT_SCOPED_MODELS (which enforces strict non-null tenancy via RLS).
 * Instead, the AccessLogInterceptor and cdcExtension set `tenantId` from context
 * when available, and their respective services manually filter by `tenantId`.
 */
export const DEFAULT_TENANT_SCOPED_MODELS: ReadonlySet<string> = new Set([
  'TenantUser',
]);

/**
 * Models that carry a `tenant_id` column that is intentionally NULLABLE (they
 * allow null tenancy for unauthenticated/public requests, e.g. audit records
 * and global roles). The tenant-scoped extension fails closed for any other
 * model that has a `tenant_id` column but is not registered in
 * `TENANT_SCOPED_MODELS`, so these must be explicitly exempted.
 */
export const NULLABLE_TENANT_MODELS: ReadonlySet<string> = new Set([
  'Role',
  'AccessLog',
  'ChangeRecord',
]);
