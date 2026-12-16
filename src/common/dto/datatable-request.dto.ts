import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { BooleanQueryParam } from '@common/decorators/boolean-query-param.decorator';

export type SortOrder = 'asc' | 'desc';

/**
 * Standardized DataTable request DTO accepted by every list endpoint.
 *
 * NOTE: `pageSize` intentionally does NOT carry `@Max(100)`. The cap is
 * enforced in the repository (`TenantScopedRepository.normalizePagination`)
 * per FR-008, so a request above the cap returns capped data instead of a
 * 400 validation error.
 */
export class DataTableRequestDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, description: 'Page number' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    default: 25,
    minimum: 1,
    description: 'Items per page (capped in the repository, FR-008)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number = 25;

  @ApiPropertyOptional({ description: 'Single sort field name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sortField?: string;

  @ApiPropertyOptional({
    enum: ['asc', 'desc'],
    default: 'desc',
    description: 'Single sort direction',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: SortOrder = 'desc';

  @ApiPropertyOptional({
    description: 'JSON array of { field, order } for multi-column sort (max 3)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  sort?: string;

  @ApiPropertyOptional({
    description: 'Global search term across searchable fields',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  searchTerm?: string;

  @ApiPropertyOptional({
    description: 'JSON object of column filters { field: { operator: value } }',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  filters?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Include soft-deleted records (requires the audit:read permission; enforced by IncludeDeletedInterceptor)',
  })
  @BooleanQueryParam()
  includeDeleted?: boolean = false;
}
