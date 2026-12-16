import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '@infrastructure/prisma/prisma.service';
import {
  DataTableRequestDto,
  PrismaDelegate,
  RepositoryConfig,
  TenantScopedRepository,
} from '@common/repository';

interface Item {
  id: string;
  name: string;
  status: string;
  createdAt: Date;
}

class FakeDelegate implements PrismaDelegate {
  findManyArgs: Record<string, unknown> = {};
  countArgs: Record<string, unknown> = {};

  constructor(
    private readonly rows: Item[],
    private readonly total = rows.length,
  ) {}

  findMany(args: Record<string, unknown>): Promise<unknown[]> {
    this.findManyArgs = args;
    return Promise.resolve(this.rows);
  }

  count(args: Record<string, unknown>): Promise<number> {
    this.countArgs = args;
    return Promise.resolve(this.total);
  }
}

class TestRepository extends TenantScopedRepository<Item> {
  protected readonly config: RepositoryConfig = {
    searchableFields: ['name'],
    filterableFields: ['status', 'createdAt'],
    sortableFields: ['id', 'name', 'status', 'createdAt'],
    defaultSort: { field: 'createdAt', order: 'desc' },
  };

  readonly delegate_;
  constructor(rows: Item[], total?: number) {
    super({} as PrismaService);
    this.delegate_ = new FakeDelegate(rows, total);
  }

  protected get delegate(): PrismaDelegate {
    return this.delegate_;
  }

  whereOf() {
    return this.delegate_.findManyArgs.where as Record<string, unknown>;
  }

  findManyArgs() {
    return this.delegate_.findManyArgs;
  }
}

const makeDto = (overrides: Partial<DataTableRequestDto> = {}) =>
  Object.assign(new DataTableRequestDto(), overrides);

const row = (id: string): Item => ({
  id,
  name: `name-${id}`,
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T00:00:00Z'),
});

describe('TenantScopedRepository', () => {
  describe('pagination (FR-002, FR-008)', () => {
    it('applies defaults: page 1, pageSize 25, skip 0, take 25', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto());
      const args = repo.findManyArgs();
      expect(args.skip).toBe(0);
      expect(args.take).toBe(25);
    });

    it('caps pageSize at 100 instead of rejecting', async () => {
      const repo = new TestRepository([row('1')]);
      const res = await repo.findAll(makeDto({ pageSize: 500 }));
      expect(repo.findManyArgs().take).toBe(100);
      expect(res.meta.pageSize).toBe(100);
    });

    it('honors a valid pageSize', async () => {
      const repo = new TestRepository([row('1')]);
      const res = await repo.findAll(makeDto({ page: 3, pageSize: 10 }));
      expect(repo.findManyArgs().skip).toBe(20);
      expect(repo.findManyArgs().take).toBe(10);
      expect(res.meta.page).toBe(3);
    });
  });

  describe('sorting (FR-003, FR-012)', () => {
    it('defaults to createdAt desc', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto());
      expect(repo.findManyArgs().orderBy).toEqual([{ createdAt: 'desc' }]);
    });

    it('uses sortField/sortOrder', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto({ sortField: 'name', sortOrder: 'asc' }));
      expect(repo.findManyArgs().orderBy).toEqual([{ name: 'asc' }]);
    });

    it('parses multi-column sort and deduplicates fields', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(
        makeDto({
          sort: JSON.stringify([
            { field: 'status', order: 'asc' },
            { field: 'name', order: 'asc' },
            { field: 'status', order: 'desc' },
          ]),
        }),
      );
      expect(repo.findManyArgs().orderBy).toEqual([
        { status: 'asc' },
        { name: 'asc' },
      ]);
    });

    it('rejects more than 3 distinct sort columns', async () => {
      const repo = new TestRepository([row('1')]);
      const sort = JSON.stringify(
        ['status', 'name', 'createdAt', 'id'].map((field) => ({
          field,
          order: 'asc',
        })),
      );
      await expect(repo.findAll(makeDto({ sort }))).rejects.toThrow(
        BadRequestException,
      );
    });

    it('does not count duplicate fields toward the 3-column cap', async () => {
      const repo = new TestRepository([row('1')]);
      const sort = JSON.stringify(
        ['status', 'status', 'name', 'name', 'createdAt'].map((field) => ({
          field,
          order: 'asc',
        })),
      );
      await repo.findAll(makeDto({ sort }));
      expect(repo.findManyArgs().orderBy).toEqual([
        { status: 'asc' },
        { name: 'asc' },
        { createdAt: 'asc' },
      ]);
    });

    it('rejects an invalid sort field', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(makeDto({ sortField: 'passwordHash' })),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('search (FR-005)', () => {
    it('builds OR insensitive contains across searchable fields', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto({ searchTerm: 'gar' }));
      expect(repo.whereOf()).toEqual({
        OR: [{ name: { contains: 'gar', mode: 'insensitive' } }],
      });
    });

    it('omits search when no term is provided', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto());
      expect(repo.whereOf()).toEqual({});
    });
  });

  describe('filters (FR-011)', () => {
    it('maps equals/contains/gte/lte/in operators', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(
        makeDto({
          filters: JSON.stringify({
            status: { equals: 'ACTIVE' },
            createdAt: { gte: '2026-01-01', lte: '2026-06-30' },
          }),
        }),
      );
      expect(repo.whereOf()).toEqual({
        status: { equals: 'ACTIVE' },
        createdAt: { gte: '2026-01-01', lte: '2026-06-30' },
      });
    });

    it('rejects a non-allowed filter field', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(
          makeDto({
            filters: JSON.stringify({ passwordHash: { equals: 'x' } }),
          }),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects invalid filter JSON', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(makeDto({ filters: 'not-json' })),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects unsupported operators', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(
          makeDto({ filters: JSON.stringify({ status: { like: 'A%' } }) }),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a non-array value for the `in` operator', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(
          makeDto({ filters: JSON.stringify({ status: { in: 'ACTIVE' } }) }),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a non-string value for `contains`', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(
          makeDto({ filters: JSON.stringify({ status: { contains: 5 } }) }),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an object value for a scalar operator', async () => {
      const repo = new TestRepository([row('1')]);
      await expect(
        repo.findAll(
          makeDto({
            filters: JSON.stringify({ status: { equals: { bad: true } } }),
          }),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('combines search and filters with AND', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(
        makeDto({
          searchTerm: 'gar',
          filters: JSON.stringify({ status: { equals: 'ACTIVE' } }),
        }),
      );
      expect(repo.whereOf()).toEqual({
        AND: [
          { OR: [{ name: { contains: 'gar', mode: 'insensitive' } }] },
          { status: { equals: 'ACTIVE' } },
        ],
      });
    });
  });

  describe('response metadata (FR-004)', () => {
    it('computes totalPages/hasNextPage/hasPreviousPage', async () => {
      const repo = new TestRepository([row('1')], 50);
      const res = await repo.findAll(makeDto({ page: 1, pageSize: 10 }));
      expect(res.meta).toEqual({
        total: 50,
        page: 1,
        pageSize: 10,
        totalPages: 5,
        hasNextPage: true,
        hasPreviousPage: false,
      });
    });

    it('handles empty results', async () => {
      const repo = new TestRepository([], 0);
      const res = await repo.findAll(makeDto({ page: 1, pageSize: 25 }));
      expect(res.data).toEqual([]);
      expect(res.meta).toMatchObject({
        total: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      });
    });

    it('reports hasPreviousPage when past the first page', async () => {
      const repo = new TestRepository([], 50);
      const res = await repo.findAll(makeDto({ page: 6, pageSize: 10 }));
      expect(res.meta).toMatchObject({
        totalPages: 5,
        hasNextPage: false,
        hasPreviousPage: true,
      });
    });
  });

  describe('soft-delete passthrough (FR-014)', () => {
    it('forwards includeDeleted to findMany and count', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto({ includeDeleted: true }));
      expect(repo.findManyArgs().includeDeleted).toBe(true);
    });

    it('defaults includeDeleted to false', async () => {
      const repo = new TestRepository([row('1')]);
      await repo.findAll(makeDto());
      expect(repo.findManyArgs().includeDeleted).toBe(false);
    });
  });

  describe('includes (FR-013)', () => {
    it('merges config.includes into findMany args', async () => {
      class RepoWithIncludes extends TenantScopedRepository<Item> {
        protected readonly config: RepositoryConfig = {
          searchableFields: [],
          filterableFields: [],
          sortableFields: ['createdAt'],
          defaultSort: { field: 'createdAt', order: 'desc' },
          includes: { rel: { select: { id: true } } },
        };
        private readonly fake = new FakeDelegate([row('1')]);
        protected get delegate(): PrismaDelegate {
          return this.fake;
        }
        args() {
          return this.fake.findManyArgs;
        }
      }
      const repo = new RepoWithIncludes({} as PrismaService);
      await repo.findAll(makeDto());
      expect(repo.args().include).toEqual({ rel: { select: { id: true } } });
    });
  });
});
