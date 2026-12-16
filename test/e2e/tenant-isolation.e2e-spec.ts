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

class MembershipRepository extends TenantScopedRepository<TenantUser> {
  protected readonly config: RepositoryConfig = {
    model: 'TenantUser',
    searchableFields: [],
    filterableFields: [],
    sortableFields: ['createdAt'],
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

describe('Generic Repository tenant isolation e2e (US3 - FR-006/FR-007, SC-005)', () => {
  let app: INestApplication;
  let testDb: TestDb;
  let prisma: PrismaService;
  let repo: MembershipRepository;
  let tenantContext: TenantContextService;

  let tenantAId: string;
  let tenantBId: string;
  let userAId: string;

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
        name: 'IsolationPlan',
        tierLevel: 1,
        maxUsers: 100,
        storageLimit: BigInt(1073741824),
        moduleAccess: ['auth', 'tenancy'],
      },
    });

    const tenantA = await seed.tenant.create({
      data: { name: 'Iso Tenant A', slug: 'iso-tenant-a', planId: plan.id },
    });
    tenantAId = tenantA.id;
    const tenantB = await seed.tenant.create({
      data: { name: 'Iso Tenant B', slug: 'iso-tenant-b', planId: plan.id },
    });
    tenantBId = tenantB.id;

    const userA = await seed.user.create({
      data: { email: 'iso-a@uyuni.dev', passwordHash: 'hash' },
    });
    userAId = userA.id;
    const otherA = await seed.user.create({
      data: { email: 'iso-a-2@uyuni.dev', passwordHash: 'hash' },
    });
    const userB = await seed.user.create({
      data: { email: 'iso-b@uyuni.dev', passwordHash: 'hash' },
    });

    // Tenant A: one membership owned by userA, one owned by otherA.
    await seed.tenantUser.create({
      data: {
        tenantId: tenantAId,
        userId: userA.id,
        role: 'ADMIN',
        createdById: userAId,
      },
    });
    await seed.tenantUser.create({
      data: {
        tenantId: tenantAId,
        userId: otherA.id,
        role: 'EMPLEADO',
        createdById: otherA.id,
      },
    });
    // Tenant B: a membership that must never be visible to Tenant A.
    await seed.tenantUser.create({
      data: { tenantId: tenantBId, userId: userB.id, role: 'ADMIN' },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    await teardownTestDb(testDb);
  });

  test('FR-006/SC-005: cross-tenant isolation (Tenant A never sees Tenant B)', async () => {
    const res = await tenantContext.run(
      {
        tenantId: tenantAId,
        userId: userAId,
        isPlatformAdmin: false,
        requestId: 'e2e',
      },
      () => repo.findAll(dto()),
    );
    expect(res.data.every((r) => r.tenantId === tenantAId)).toBe(true);
    expect(res.data.some((r) => r.tenantId === tenantBId)).toBe(false);
  });

  test('FR-007: scopeFilter=ANY returns all tenant records', async () => {
    const res = await tenantContext.run(
      {
        tenantId: tenantAId,
        userId: userAId,
        isPlatformAdmin: false,
        requestId: 'e2e',
        scopeFilter: 'ANY',
      },
      () => repo.findAll(dto()),
    );
    expect(res.meta.total).toBe(2);
  });

  test('FR-007: scopeFilter=OWN returns only records owned by the user', async () => {
    const res = await tenantContext.run(
      {
        tenantId: tenantAId,
        userId: userAId,
        isPlatformAdmin: false,
        requestId: 'e2e',
        scopeFilter: 'OWN',
      },
      () => repo.findAll(dto()),
    );
    expect(res.meta.total).toBe(1);
    expect(res.data.every((r) => r.createdById === userAId)).toBe(true);
  });

  test('FR-006: fail-closed when tenant context is missing', async () => {
    await expect(repo.findAll(dto())).rejects.toThrow();
  });
});
