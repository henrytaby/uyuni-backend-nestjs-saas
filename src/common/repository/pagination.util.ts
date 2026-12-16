/**
 * Shared pagination constants and helpers used by both the generic
 * `TenantScopedRepository` and the legacy list services.
 *
 * The page-size cap is applied (clamped) instead of rejected so that a request
 * above the cap returns capped data rather than a 400 (FR-008). Centralizing
 * this here prevents the cap from being silently bypassed by a caller that does
 * not go through the repository (e.g. the `/tenancy/*` services).
 */
import type { DataTableMetaDto } from '@common/dto/datatable-response.dto';

export const DEFAULT_PAGE_SIZE = 25;
export const DEFAULT_MAX_PAGE_SIZE = 100;

/**
 * Computes the pagination metadata shared by the generic repository and the
 * migrated `/tenancy/*` list endpoints (FR-004).
 */
export function buildPageMeta(
  total: number,
  page: number,
  pageSize: number,
): DataTableMetaDto {
  const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;
  return {
    total,
    page,
    pageSize,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

/**
 * Clamps a requested page size into `[1, max]`, falling back to
 * `DEFAULT_PAGE_SIZE` when the value is undefined.
 */
export function clampPageSize(
  pageSize: number | undefined,
  max: number = DEFAULT_MAX_PAGE_SIZE,
): number {
  const requested = pageSize ?? DEFAULT_PAGE_SIZE;
  const safeMax =
    Number.isFinite(max) && max >= 1 ? max : DEFAULT_MAX_PAGE_SIZE;
  return Math.max(1, Math.min(requested, safeMax));
}

/**
 * Normalizes a requested page number into `>= 1`.
 */
export function clampPage(page: number | undefined): number {
  return typeof page === 'number' && Number.isInteger(page) && page >= 1
    ? page
    : 1;
}
