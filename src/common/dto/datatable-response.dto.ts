import { ApiProperty } from '@nestjs/swagger';

export class DataTableMetaDto {
  @ApiProperty({ description: 'Total matching records' })
  total!: number;

  @ApiProperty({ description: 'Current page number' })
  page!: number;

  @ApiProperty({ description: 'Items per page' })
  pageSize!: number;

  @ApiProperty({ description: 'Total number of pages' })
  totalPages!: number;

  @ApiProperty({ description: 'Whether a next page exists' })
  hasNextPage!: boolean;

  @ApiProperty({ description: 'Whether a previous page exists' })
  hasPreviousPage!: boolean;
}

export class DataTableResponseDto<T> {
  @ApiProperty({ isArray: true, description: 'Array of entity records' })
  data!: T[];

  @ApiProperty({
    type: () => DataTableMetaDto,
    description: 'Pagination metadata',
  })
  meta!: DataTableMetaDto;
}
