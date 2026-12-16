import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { AppModule } from '@/app.module';
import { setupTestDb, teardownTestDb, TestDb } from './test-container.helper';

/**
 * Regression test for real-JWT tenant context propagation.
 *
 * The `TenantContextMiddleware` runs before the global `JwtAuthGuard`, so it
 * must read `req.user` lazily (after the guard decodes the token). Otherwise
 * `isPlatformAdmin`/`tenantId` are always empty and `PlatformAdminGuard`
 * returns 403 for a legitimate platform admin token.
 */
describe('Tenant context propagation from real JWT (e2e)', () => {
  let app: INestApplication;
  let testDb: TestDb;

  const adminEmail = 'ctx-admin@uyuni.dev';
  const userEmail = 'ctx-user@uyuni.dev';
  const password = 'Password123!';

  beforeAll(async () => {
    testDb = await setupTestDb();
    process.env.DATABASE_URL = testDb.databaseUrl;

    const passwordHash = await bcrypt.hash(password, 10);
    await testDb.adminPrisma.user.create({
      data: {
        email: adminEmail,
        passwordHash,
        isPlatformAdmin: true,
        isActive: true,
      },
    });
    await testDb.adminPrisma.user.create({
      data: {
        email: userEmail,
        passwordHash,
        isPlatformAdmin: false,
        isActive: true,
      },
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    await teardownTestDb(testDb);
  });

  const login = async (email: string): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return res.body.accessToken as string;
  };

  it('a platform-admin JWT is honoured by PlatformAdminGuard (tenant context populated)', async () => {
    const token = await login(adminEmail);
    const res = await request(app.getHttpServer())
      .get('/tenancy/plans?page=1&pageSize=25')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.meta).toBeDefined();
    expect(res.body.total).toBeUndefined();
  });

  it('a non-platform-admin JWT is still rejected by PlatformAdminGuard (403)', async () => {
    const token = await login(userEmail);
    const res = await request(app.getHttpServer())
      .get('/tenancy/plans')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
  });
});
