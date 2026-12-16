export interface SortItem {
  field: string;
  order: 'asc' | 'desc';
}

/**
 * Per-entity declarative configuration consumed by
 * `TenantScopedRepository`. List fields are flat scalar fields only
 * (nested relation fields are out of scope for v1).
 */
export interface RepositoryConfig {
  /** Fields used by global search (OR logic, case-insensitive contains). */
  searchableFields: readonly string[];
  /** Fields allowed in column filters. */
  filterableFields: readonly string[];
  /** Fields allowed in sort. */
  sortableFields: readonly string[];
  /** Default sort when none is provided. */
  defaultSort: SortItem;
  /** Per-entity override for the global max page size cap (default 100). */
  maxPageSize?: number;
  /**
   * Prisma model name (e.g. `TenantUser`). When set and a
   * `TenantContextService` is provided to the repository, `findMany` and
   * `count` run inside a single tenant transaction so the page rows and the
   * total share one snapshot.
   */
  model?: string;
  /** Prisma include object for eager-loading relations (FR-013). */
  includes?: Record<string, boolean | object>;
}
