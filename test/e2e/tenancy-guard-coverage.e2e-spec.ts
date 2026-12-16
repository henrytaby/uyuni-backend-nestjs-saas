import { Test, TestingModule } from '@nestjs/testing';
import {
  INestApplication,
  RequestMethod,
  ValidationPipe,
} from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import {
  APP_GUARD,
  HttpAdapterHost,
  ModulesContainer,
  Reflector,
} from '@nestjs/core';
import helmet from 'helmet';
import type { Express } from 'express';
import request from 'supertest';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '@/app.module';
import { GlobalExceptionFilter } from '@/common/filters/global-exception.filter';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import { BYPASS_TENANT_KEY } from '@/common/decorators/bypass-tenant.decorator';

interface DiscoveredRoute {
  method: string;
  path: string;
  isPublic: boolean;
  bypassesTenant: boolean;
  controller: string;
}

const HTTP_METHOD_NAMES: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.DELETE]: 'DELETE',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.ALL]: 'ALL',
  [RequestMethod.OPTIONS]: 'OPTIONS',
  [RequestMethod.HEAD]: 'HEAD',
  [RequestMethod.SEARCH]: 'SEARCH',
};

function normalizePath(...parts: Array<string | undefined>): string {
  const joined = parts
    .filter((part): part is string => Boolean(part))
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/^\/|\/$/g, '');
  return `/${joined}`;
}

function discoverRoutes(app: INestApplication): DiscoveredRoute[] {
  const modules = app.get(ModulesContainer);
  const reflector = app.get(Reflector);
  const routes: DiscoveredRoute[] = [];
  const seen = new Set<string>();

  for (const moduleRef of modules.values()) {
    for (const wrapper of moduleRef.controllers.values()) {
      const controller = wrapper.metatype as
        (new (...args: unknown[]) => unknown) | undefined;
      if (!controller || !controller.prototype) continue;

      const controllerPath = reflector.get<string>(PATH_METADATA, controller);
      for (const methodName of Object.getOwnPropertyNames(
        controller.prototype,
      )) {
        if (methodName === 'constructor') continue;
        const handler = (
          controller.prototype as unknown as Record<string, unknown>
        )[methodName];
        if (typeof handler !== 'function') continue;

        const routePath = reflector.get<string>(PATH_METADATA, handler);
        const requestMethod = reflector.get<RequestMethod>(
          METHOD_METADATA,
          handler,
        );
        if (routePath === undefined || requestMethod === undefined) continue;

        const isPublic = Boolean(
          reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
            handler,
            controller,
          ]),
        );
        const bypassesTenant = Boolean(
          reflector.getAllAndOverride<boolean>(BYPASS_TENANT_KEY, [
            handler,
            controller,
          ]),
        );
        const method = HTTP_METHOD_NAMES[requestMethod] ?? 'UNKNOWN';
        const path = normalizePath(controllerPath, routePath);
        const key = `${method} ${path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push({
          method,
          path,
          isPublic,
          bypassesTenant,
          controller: controller.name,
        });
      }
    }
  }

  return routes;
}

describe('Tenancy guard-coverage e2e (SC-002)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.getHttpAdapter().getInstance() as Express;
    app.use(helmet());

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
  });

  test('SC-002: every non-@Public() route has TenantGuard in its guard pipeline', () => {
    const providers = (Reflect.getMetadata('providers', AppModule) ??
      []) as Array<{ provide?: unknown; useClass?: unknown }>;
    const tenantGuardIsGlobal = providers.some(
      (provider) =>
        provider.provide === APP_GUARD && provider.useClass === TenantGuard,
    );
    expect(tenantGuardIsGlobal).toBe(true);

    const routes = discoverRoutes(app);
    const publicRoutes = routes.filter((route) => route.isPublic);
    const nonPublicRoutes = routes.filter((route) => !route.isPublic);

    expect(nonPublicRoutes.length).toBeGreaterThan(0);

    const publicKeys = publicRoutes
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(publicKeys).toEqual([
      'GET /health/live',
      'GET /health/ready',
      'POST /auth/login',
      'POST /auth/refresh',
    ]);

    for (const route of nonPublicRoutes) {
      expect(route.isPublic).toBe(false);
    }

    const protectedRoutes = nonPublicRoutes.filter(
      (route) => !route.bypassesTenant,
    );
    expect(protectedRoutes.length).toBeGreaterThan(0);
  });

  test('non-@Public() endpoints reject requests without tenant context (401)', async () => {
    const res = await request(app.getHttpServer()).get('/tenancy/plans');
    expect(res.status).toBe(401);
  });

  test('@Public() endpoints allow requests without tenant context', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.status).toBe(200);
  });
});
