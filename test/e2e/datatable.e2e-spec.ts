import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { TenantUser } from '@prisma/client';
import { AppModule } from '@/app.module';
import { GlobalExceptionFilter } from '@/common/filters/global-exception.filter';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { TENANT_CONTEXT_SOURCE } from '@/common/context/tenant-context-source';
import { TenantContextService } from '@/common/context/tenant-context';
import { DataTableRequestDto } from '@common/dto/datatable-request.dto';
import { RepositoryConfig } from '@common/repository/repository-config.interface';
import {
  PrismaDelegate,
  TenantScopedRepository,
} from '@common/repository/tenant-scoped.repository';
import { setupTestDb, teardownTestDb, TestDb } from './test-container.helper';
import { testTenantContextSource } from './test-tenant-context-source';

/**
 * Concrete consumer of the generic repository, backed by the real
 * tenant-scoped Prisma delegate (TenantUser). Exercised through the real
 * PrismaService extension pipeline so tenant isolation is genuinely enforced.
 */
class MembershipRepository extends TenantScopedRepository<TenantUser> {
  protected readonly config: RepositoryConfig = {
    model: 'TenantUser',
    searchableFields: ['role'],
    filterableFields: ['role', 'isActive', 'createdAt'],
    sortableFields: ['role', 'createdAt'],
    defaultSort: { field: 'createdAt', order: 'desc' },
  };

  constructor(prisma: PrismaService, tenantContext: TenantContextService) {
    super(prisma, tenantContext);
  }

  protected get delegate(): PrismaDelegate {
    return this.prisma.tenantUser as unknown as PrismaDelegate;
  }
}

const dto = (o: Partial<DataTableRequestDto> = {}) =>
  Object.assign(new DataTableRequestDto(), o);

describe('Generic Repository DataTable contract e2e (US1/US2/US4)', () => {
  let app: INestApplication;
  let testDb: TestDb;
  let prisma: PrismaService;
  let repo: MembershipRepository;
  let tenantContext: TenantContextService;

  let tenantId: string;
  let userId: string;
  let emptyTenantId: string;
  let bulkTenantId: string;

  beforeAll(async () => {
    testDb = await setupTestDb();
    process.env.DATABASE_URL = testDb.databaseUrl;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(TENANT_CONTEXT_SOURCE)
      .useValue(testTenantContextSource)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    const httpAdapterHost = app.get(HttpAdapterHost);
    app.useGlobalFilters(
      new GlobalExceptionFilter(httpAdapterHost, app.get(ConfigService)),
    );

    await app.init();
    prisma = app.get(PrismaService);
    tenantContext = app.get(TenantContextService);
    repo = new MembershipRepository(prisma, tenantContext);

    const seed = testDb.adminPrisma;
    const plan = await seed.plan.create({
      data: {
        name: 'DatatableContractPlan',
        tierLevel: 1,
        maxUsers: 1000,
        storageLimit: BigInt(1073741824),
        moduleAccess: ['auth', 'tenancy'],
      },
    });
    const tenant = await seed.tenant.create({
      data: {
        name: 'Contract Tenant',
        slug: 'contract-tenant',
        planId: plan.id,
      },
    });
    tenantId = tenant.id;

    const user = await seed.user.create({
      data: { email: 'contract-user@uyuni.dev', passwordHash: 'hash' },
    });
    userId = user.id;

    const memberships = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        seed.user.create({
          data: { email: `contract-m-${i}@uyuni.dev`, passwordHash: 'hash' },
        }),
      ),
    );

    for (const [i, m] of memberships.entries()) {
      await seed.tenantUser.create({
        data: {
          tenantId,
          userId: m.id,
          role: i % 2 === 0 ? 'ADMIN' : 'EMPLEADO',
          isActive: i !== 4,
          createdById: userId,
        },
      });
    }

    // Empty tenant for quickstart S14 (no records).
    const emptyTenant = await seed.tenant.create({
      data: {
        name: 'Empty Tenant',
        slug: 'empty-tenant',
        planId: plan.id,
      },
    });
    emptyTenantId = emptyTenant.id;

    // Tenant with 50 active memberships for quickstart S16.
    const bulkTenant = await seed.tenant.create({
      data: {
        name: 'Bulk Tenant',
        slug: 'bulk-tenant',
        planId: plan.id,
      },
    });
    bulkTenantId = bulkTenant.id;
    const bulkUsers = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        seed.user.create({
          data: { email: `bulk-m-${i}@uyuni.dev`, passwordHash: 'hash' },
        }),
      ),
    );
    await seed.tenantUser.createMany({
      data: bulkUsers.map((u) => ({
        tenantId: bulkTenantId,
        userId: u.id,
        role: 'EMPLEADO',
      })),
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    await teardownTestDb(testDb);
  });

  const asTenant = <T>(fn: () => Promise<T>) =>
    tenantContext.run(
      { tenantId, userId, isPlatformAdmin: false, requestId: 'e2e' },
      fn,
    );

  test('FR-004/SC-002: returns { data, meta } with full pagination metadata', async () => {
    const res = await asTenant(() =>
      repo.findAll(dto({ page: 1, pageSize: 2 })),
    );
    expect(res.data).toHaveLength(2);
    expect(res.meta).toEqual({
      total: 4,
      page: 1,
      pageSize: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
  });

  test('FR-008 / quickstart S15: pageSize above the cap is capped, not rejected', async () => {
    const res = await asTenant(() =>
      repo.findAll(dto({ page: 1, pageSize: 500 })),
    );
    expect(res.meta.pageSize).toBe(100);
  });

  test('FR-012: defaults to createdAt DESC', async () => {
    const res = await asTenant(() => repo.findAll(dto()));
    const dates = res.data.map((r) => r.createdAt.getTime());
    const sorted = [...dates].sort((a, b) => b - a);
    expect(dates).toEqual(sorted);
  });

  test('FR-005: global search matches the searchable field', async () => {
    const res = await asTenant(() =>
      repo.findAll(dto({ searchTerm: 'admin' })),
    );
    expect(res.meta.total).toBe(2);
    expect(res.data.every((r) => r.role === 'ADMIN')).toBe(true);
  });

  test('FR-011: column filter (equals) narrows results', async () => {
    const res = await asTenant(() =>
      repo.findAll(
        dto({ filters: JSON.stringify({ role: { equals: 'EMPLEADO' } }) }),
      ),
    );
    expect(res.meta.total).toBe(2);
  });

  test('FR-014: soft-deleted rows excluded by default', async () => {
    const res = await asTenant(() => repo.findAll(dto()));
    expect(res.meta.total).toBe(4);
  });

  test('FR-014: includeDeleted=true includes soft-deleted rows', async () => {
    const res = await asTenant(() =>
      repo.findAll(dto({ includeDeleted: true })),
    );
    expect(res.meta.total).toBe(5);
  });

  test('platform admin findAll does not forward synthetic includeDeleted to Prisma', async () => {
    const res = await tenantContext.run(
      { tenantId, userId, isPlatformAdmin: true, requestId: 'e2e-admin' },
      () => repo.findAll(dto({ page: 1, pageSize: 10 })),
    );
    expect(res.data.length).toBeGreaterThan(0);
    expect(res.meta.total).toBeGreaterThan(0);
  });

  test('FR-009: invalid sort field is rejected', async () => {
    await expect(
      asTenant(() => repo.findAll(dto({ sortField: 'passwordHash' }))),
    ).rejects.toThrow();
  });

  test('quickstart S3: single-field custom sort asc', async () => {
    const res = await asTenant(() =>
      repo.findAll(dto({ sortField: 'role', sortOrder: 'asc' })),
    );
    const roles = res.data.map((r) => r.role);
    expect(roles.length).toBeGreaterThan(0);
    const sorted = [...roles].sort();
    expect(roles).toEqual(sorted);
  });

  test('quickstart S7: date-range filter (gte/lte)', async () => {
    const inRange = await asTenant(() =>
      repo.findAll(
        dto({
          filters: JSON.stringify({
            createdAt: { gte: '2000-01-01', lte: '2999-01-01' },
          }),
        }),
      ),
    );
    expect(inRange.meta.total).toBe(4);

    const outOfRange = await asTenant(() =>
      repo.findAll(
        dto({
          filters: JSON.stringify({ createdAt: { gte: '2999-01-01' } }),
        }),
      ),
    );
    expect(outOfRange.meta.total).toBe(0);
    expect(outOfRange.data).toHaveLength(0);
  });

  test('quickstart S13: invalid filter field is rejected (400)', async () => {
    await expect(
      asTenant(() =>
        repo.findAll(
          dto({
            filters: JSON.stringify({ passwordHash: { equals: 'secret' } }),
          }),
        ),
      ),
    ).rejects.toThrow(/Invalid filter field 'passwordHash'/);
  });

  test('quickstart S14: empty results return exact metadata', async () => {
    const res = await tenantContext.run(
      {
        tenantId: emptyTenantId,
        userId,
        isPlatformAdmin: false,
        requestId: 'e2e',
      },
      () => repo.findAll(dto({ page: 1, pageSize: 10 })),
    );
    expect(res).toEqual({
      data: [],
      meta: {
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });
  });

  test('quickstart S16: page beyond data returns empty data with previous page', async () => {
    const res = await tenantContext.run(
      {
        tenantId: bulkTenantId,
        userId,
        isPlatformAdmin: false,
        requestId: 'e2e',
      },
      () => repo.findAll(dto({ page: 10, pageSize: 10 })),
    );
    expect(res).toEqual({
      data: [],
      meta: {
        total: 50,
        page: 10,
        pageSize: 10,
        totalPages: 5,
        hasNextPage: false,
        hasPreviousPage: true,
      },
    });
  });
});
