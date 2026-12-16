import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@infrastructure/prisma/prisma.service';
import { TenantContextService } from '@common/context/tenant-context';
import { DataTableRequestDto } from '@common/dto/datatable-request.dto';
import { DataTableResponseDto } from '@common/dto/datatable-response.dto';
import { runInTenantTx } from '@infrastructure/prisma/extensions/tenant-scoped.extension';
import { RepositoryConfig, SortItem } from './repository-config.interface';
import {
  buildPageMeta,
  clampPage,
  clampPageSize,
  DEFAULT_MAX_PAGE_SIZE,
} from './pagination.util';

/**
 * Minimal structural interface for a Prisma model delegate used by the
 * repository. Concrete repositories cast their Prisma delegate to this.
 */
export interface PrismaDelegate {
  findMany(args: Record<string, unknown>): Promise<unknown[]>;
  count(args: Record<string, unknown>): Promise<number>;
}

const MAX_SORT_COLUMNS = 3;
const FILTER_OPERATORS = ['equals', 'contains', 'gte', 'lte', 'in'] as const;
type FilterOperator = (typeof FILTER_OPERATORS)[number];
type FilterValue = string | number | boolean;

/**
 * Generic tenant-scoped repository providing standardized pagination,
 * multi-column sorting, global search, column filters and response metadata.
 *
 * Tenant isolation and ownership scoping are enforced by the tenant-scoped
 * Prisma extension (see infrastructure/prisma/extensions) — this class never
 * filters by tenant/owner itself.
 */
export abstract class TenantScopedRepository<TEntity> {
  protected abstract readonly config: RepositoryConfig;
  protected abstract get delegate(): PrismaDelegate;

  constructor(
    protected readonly prisma: PrismaService,
    protected readonly tenantContext?: TenantContextService,
  ) {}

  /** Main paginated list method (FR-001..FR-005, FR-013). */
  async findAll(
    dto: DataTableRequestDto,
  ): Promise<DataTableResponseDto<TEntity>> {
    const { page, pageSize } = this.normalizePagination(dto);
    const where = this.buildWhere(dto);
    const orderBy = this.buildOrderBy(dto);
    const includeDeleted = dto.includeDeleted === true;

    const findManyArgs: Record<string, unknown> = {
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      ...(this.config.includes ? { include: this.config.includes } : {}),
      includeDeleted,
    };
    const countArgs: Record<string, unknown> = { where, includeDeleted };

    const [data, total] = await this.runScoped(
      async (delegate): Promise<[unknown[], number]> => {
        const data = await delegate.findMany(findManyArgs);
        const total = await delegate.count(countArgs);
        return [data, total];
      },
    );

    return this.formatResponse(data as TEntity[], total, page, pageSize);
  }

  /**
   * Runs the read against the delegate. When the concrete repository declares
   * its Prisma `model` and a `TenantContextService` is available, both
   * `findMany` and `count` execute sequentially inside a single tenant
   * transaction so the rows and the total reflect the same snapshot (avoids a
   * mismatch under READ COMMITTED). Sequential awaits are used because the
   * transaction holds a single connection, so concurrent queries would
   * serialize anyway. Otherwise it falls back to the plain delegate.
   */
  private runScoped<R>(
    fn: (delegate: PrismaDelegate) => Promise<R>,
  ): Promise<R> {
    const model = this.config.model;
    if (!model || !this.tenantContext) {
      return fn(this.delegate);
    }
    return runInTenantTx(
      this.prisma,
      {
        tenantId: this.tenantContext.getTenantId(),
        isPlatformAdmin: this.tenantContext.getIsPlatformAdmin(),
      },
      (tx) => fn((tx as Record<string, PrismaDelegate>)[model]),
    );
  }

  /**
   * Combines global search and column filters with AND logic (FR-005, FR-011).
   * Extended per user story; the foundational implementation returns an empty
   * clause when there is nothing to filter.
   */
  protected buildWhere(dto: DataTableRequestDto): Record<string, unknown> {
    const conditions: Record<string, unknown>[] = [];
    if (dto.searchTerm) {
      conditions.push(this.buildSearchCondition(dto.searchTerm));
    }
    if (dto.filters) {
      conditions.push(this.buildFilterConditions(dto.filters));
    }
    if (conditions.length === 0) return {};
    if (conditions.length === 1) return conditions[0];
    return { AND: conditions };
  }

  /**
   * OR of case-insensitive partial matches across searchable fields (FR-005).
   *
   * NOTE (perf): this emits `ILIKE '%term%'`, which cannot use a plain B-tree
   * index. Searchable columns must be backed by a `pg_trgm` GIN index to avoid
   * sequential scans on large tables (NFR-001/NFR-002); see docs/tenancy.md.
   */
  protected buildSearchCondition(searchTerm: string): Record<string, unknown> {
    const fields = this.config.searchableFields;
    if (fields.length === 0) return {};
    return {
      OR: fields.map((field) => ({
        [field]: { contains: searchTerm, mode: 'insensitive' },
      })),
    };
  }

  /** Parses and validates the `filters` JSON against filterableFields (FR-011). */
  protected buildFilterConditions(
    filtersJson: string,
  ): Record<string, unknown> {
    const parsed: unknown = this.parseJson(
      filtersJson,
      'Invalid filters format: must be a valid JSON object',
    );
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new BadRequestException(
        'Invalid filters format: must be a valid JSON object',
      );
    }

    const where: Record<string, unknown> = {};
    for (const [field, condition] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      this.validateFieldAllowed(field, this.config.filterableFields, 'filter');
      where[field] = this.mapFilterCondition(field, condition);
    }
    return where;
  }

  /** Builds the Prisma `orderBy` array from sort params (FR-003, FR-012). */
  protected buildOrderBy(dto: DataTableRequestDto): Record<string, unknown>[] {
    return this.parseSort(dto).map((item) => ({ [item.field]: item.order }));
  }

  /** Caps/normalizes page + pageSize (FR-008). */
  protected normalizePagination(dto: DataTableRequestDto): {
    page: number;
    pageSize: number;
  } {
    const page = clampPage(dto.page);
    const cap = this.config.maxPageSize ?? DEFAULT_MAX_PAGE_SIZE;
    const pageSize = clampPageSize(dto.pageSize, cap);
    return { page, pageSize };
  }

  /** Computes pagination metadata (FR-004). */
  protected formatResponse(
    data: TEntity[],
    total: number,
    page: number,
    pageSize: number,
  ): DataTableResponseDto<TEntity> {
    return { data, meta: buildPageMeta(total, page, pageSize) };
  }

  /** Throws BadRequestException when a field is not in the allowed list. */
  protected validateFieldAllowed(
    field: string,
    allowedFields: readonly string[],
    fieldType: string,
  ): void {
    if (!allowedFields.includes(field)) {
      throw new BadRequestException(
        `Invalid ${fieldType} field '${field}'. Allowed: [${allowedFields.join(
          ', ',
        )}]`,
      );
    }
  }

  private parseSort(dto: DataTableRequestDto): SortItem[] {
    const sortable = this.config.sortableFields;

    if (dto.sort) {
      const parsed = this.parseJson(
        dto.sort,
        'Invalid sort format: must be a valid JSON array',
      );
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new BadRequestException(
          'Invalid sort format: must be a non-empty JSON array',
        );
      }

      const seen = new Set<string>();
      const items: SortItem[] = [];
      for (const raw of parsed) {
        const item = raw as Partial<SortItem> | null;
        if (
          !item ||
          typeof item.field !== 'string' ||
          (item.order !== 'asc' && item.order !== 'desc')
        ) {
          throw new BadRequestException(
            'Invalid sort item: expected { field: string, order: "asc" | "desc" }',
          );
        }
        this.validateFieldAllowed(item.field, sortable, 'sort');
        if (seen.has(item.field)) continue;
        seen.add(item.field);
        items.push({ field: item.field, order: item.order });
      }

      // Limit the number of *distinct* sort columns (FR-012). Deduplicate
      // first so repeated fields do not count against the cap.
      if (items.length > MAX_SORT_COLUMNS) {
        throw new BadRequestException(
          `Maximum ${MAX_SORT_COLUMNS} sort columns allowed`,
        );
      }
      return items;
    }

    if (dto.sortField) {
      this.validateFieldAllowed(dto.sortField, sortable, 'sort');
      return [
        {
          field: dto.sortField,
          order: dto.sortOrder === 'asc' ? 'asc' : 'desc',
        },
      ];
    }

    return [{ ...this.config.defaultSort }];
  }

  private mapFilterCondition(field: string, condition: unknown): unknown {
    if (
      condition === null ||
      typeof condition !== 'object' ||
      Array.isArray(condition)
    ) {
      throw new BadRequestException(
        `Invalid filter condition for field '${field}'`,
      );
    }

    const result: Record<string, unknown> = {};
    for (const [op, value] of Object.entries(
      condition as Record<string, unknown>,
    )) {
      if (!FILTER_OPERATORS.includes(op as FilterOperator)) {
        throw new BadRequestException(
          `Unsupported filter operator '${op}' for field '${field}'. Allowed: [${FILTER_OPERATORS.join(
            ', ',
          )}]`,
        );
      }
      this.validateFilterValue(field, op as FilterOperator, value);
      result[op] = this.normalizeFilterValue(
        field,
        op as FilterOperator,
        value,
      );
      if (op === 'contains') {
        result.mode = 'insensitive';
      }
    }
    return result;
  }

  /**
   * Validates the shape of a filter value so malformed input is rejected with a
   * 400 instead of surfacing as a Prisma error (500) at query time (FR-011).
   */
  private validateFilterValue(
    field: string,
    op: FilterOperator,
    value: unknown,
  ): void {
    const fail = (expected: string): never => {
      throw new BadRequestException(
        `Invalid value for filter '${field}.${op}': expected ${expected}`,
      );
    };
    switch (op) {
      case 'contains':
        if (typeof value !== 'string') fail('a string');
        break;
      case 'in':
        if (!Array.isArray(value) || !value.every((v) => this.isScalar(v))) {
          fail('an array of scalars');
        }
        break;
      default:
        if (!this.isScalar(value)) fail('a string, number or boolean');
    }
  }

  /**
   * Expands date-only strings (`YYYY-MM-DD`, as shown in the quickstart contract)
   * to full ISO-8601 timestamps for DateTime fields (`gte` start of day, `lte`
   * end of day) so Prisma accepts them. Non-DateTime fields and full timestamps
   * pass through unchanged.
   */
  private normalizeFilterValue(
    field: string,
    op: FilterOperator,
    value: unknown,
  ): unknown {
    if ((op !== 'gte' && op !== 'lte') || typeof value !== 'string') {
      return value;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const model = this.config.model;
    if (!model) return value;
    const fieldDef = Prisma.dmmf.datamodel.models
      .find((m) => m.name === model)
      ?.fields.find((f) => f.name === field);
    if (fieldDef?.type !== 'DateTime') return value;
    const suffix = op === 'lte' ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
    return `${value}${suffix}`;
  }

  private isScalar(value: unknown): value is FilterValue {
    return (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    );
  }

  private parseJson(json: string, errorMessage: string): unknown {
    try {
      return JSON.parse(json);
    } catch {
      throw new BadRequestException(errorMessage);
    }
  }
}
