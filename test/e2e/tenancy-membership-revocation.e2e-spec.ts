import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import helmet from 'helmet';
import type { Express } from 'express';
import type { Server } from 'node:http';
import request from 'supertest';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '@/app.module';
import { GlobalExceptionFilter } from '@/common/filters/global-exception.filter';

import { ThrottlerGuard } from '@nestjs/throttler';
import { TENANT_CONTEXT_SOURCE } from '@/common/context/tenant-context-source';
import { testTenantContextSource } from './test-tenant-context-source';
import { installTestJwtBridge } from './test-auth-bridge';
import { grantTenancyPermissions } from './test-rbac.helper';
import {
  setupTestDb,
  teardownTestDb,
  type TestDb,
} from './test-container.helper';

describe('Tenancy Membership Revocation e2e (US2)', () => {
  let app: INestApplication;
  let server: Server;
  let testDb: TestDb;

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
    app.getHttpAdapter().getInstance() as Express;
    installTestJwtBridge(app);
    app.use(helmet());
    server = app.getHttpServer();

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );

    const httpAdapterHost = app.get(HttpAdapterHost);
    const configService = app.get(ConfigService);
    app.useGlobalFilters(
      new GlobalExceptionFilter(httpAdapterHost, configService),
    );

    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    await teardownTestDb(testDb);
  });

  describe('T076 & T077 & T078: Revocation and maxUsers', () => {
    let tenantId: string;
    let planId: string;

    beforeAll(async () => {
      const plan = await testDb.adminPrisma.plan.create({
        data: {
          name: 'MicroPlan',
          tierLevel: 1,
          maxUsers: 1,
          storageLimit: 1000,
          moduleAccess: [],
        },
      });
      planId = plan.id;

      const tenant = await testDb.adminPrisma.tenant.create({
        data: {
          name: 'Test Tenant 1',
          slug: 'test-tenant-1',
          planId: planId,
          paymentState: 'ACTIVO',
          subscriptionStart: new Date(),
        },
      });
      tenantId = tenant.id;
    });

    test('maxUsers check (FR-014/SC-006) blocks second user', async () => {
      const user1 = await testDb.adminPrisma.user.create({
        data: { email: 'user1@test.com', passwordHash: 'hash' },
      });
      const user2 = await testDb.adminPrisma.user.create({
        data: { email: 'user2@test.com', passwordHash: 'hash' },
      });

      // User 1 joins
      await testDb.adminPrisma.tenantUser.create({
        data: { tenantId, userId: user1.id, role: 'ADMIN' },
      });

      // User 2 joins via API (expecting 403 Forbidden due to maxUsers = 1)
      const res = await request(server)
        .post('/tenancy/tenant-users')
        .set({
          'x-test-platform-admin': 'true',
          'x-test-tenant-id': tenantId,
          'x-test-user-id': user2.id,
        })
        .send({ tenantId, userId: user2.id, role: 'EMPLEADO' });

      expect(res.status).toBe(403);
    });

    test('T081 (FR-011): Multi-membership isolation', async () => {
      // 1 User, 2 Tenants
      const userMulti = await testDb.adminPrisma.user.create({
        data: { email: 'multi@test.com', passwordHash: 'hash' },
      });

      const planMulti = await testDb.adminPrisma.plan.create({
        data: {
          name: 'Unlimited',
          tierLevel: 2,
          maxUsers: 10,
          storageLimit: 1000,
          moduleAccess: [],
        },
      });

      const tenantA = await testDb.adminPrisma.tenant.create({
        data: {
          name: 'A',
          slug: 'tenant-a',
          planId: planMulti.id,
          paymentState: 'ACTIVO',
          subscriptionStart: new Date(),
        },
      });
      const tenantB = await testDb.adminPrisma.tenant.create({
        data: {
          name: 'B',
          slug: 'tenant-b',
          planId: planMulti.id,
          paymentState: 'ACTIVO',
          subscriptionStart: new Date(),
        },
      });

      const memA = await testDb.adminPrisma.tenantUser.create({
        data: { tenantId: tenantA.id, userId: userMulti.id, role: 'ADMIN' },
      });
      const memB = await testDb.adminPrisma.tenantUser.create({
        data: { tenantId: tenantB.id, userId: userMulti.id, role: 'EMPLEADO' },
      });
      await grantTenancyPermissions(testDb.adminPrisma, memA.id, tenantA.id, [
        'READ',
      ]);
      await grantTenancyPermissions(testDb.adminPrisma, memB.id, tenantB.id, [
        'READ',
      ]);

      // Verify A
      const resA = await request(server).get('/tenancy/tenant-users').set({
        'x-test-platform-admin': 'false',
        'x-test-tenant-id': tenantA.id,
        'x-test-user-id': userMulti.id,
      });
      expect(resA.status).toBe(200);

      // Verify B
      const resB = await request(server).get('/tenancy/tenant-users').set({
        'x-test-platform-admin': 'false',
        'x-test-tenant-id': tenantB.id,
        'x-test-user-id': userMulti.id,
      });
      expect(resB.status).toBe(200);
    });
  });
});
