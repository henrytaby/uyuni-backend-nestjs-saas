import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

/**
 * Testing-only bridge that lets suites authenticating with `x-test-*` headers
 * pass the global `JwtAuthGuard` (registered via `APP_GUARD`, which cannot be
 * replaced with `overrideGuard`). A middleware signs a short-lived JWT from the
 * same `x-test-*` headers and injects it as the bearer token when the request
 * does not already carry an Authorization header. `testTenantContextSource`
 * still derives the tenant context from the headers, so behavior is unchanged.
 */
export function installTestJwtBridge(app: INestApplication): void {
  const secret = process.env.JWT_SECRET ?? 'dev-only-placeholder-change-me';
  const jwt = new JwtService({ secret });

  app.use(
    (
      req: {
        headers: Record<string, string | string[] | undefined>;
        user?: unknown;
      },
      _res: unknown,
      next: () => void,
    ) => {
      if (!req.headers.authorization) {
        const header = (name: string): string | undefined => {
          const v = req.headers[name];
          return Array.isArray(v) ? v[0] : v;
        };
        const tenantId = header('x-test-tenant-id');
        const userId = header('x-test-user-id');
        const isPlatformAdmin = header('x-test-platform-admin') === 'true';

        const token = jwt.sign({
          sub: userId ?? '00000000-0000-0000-0000-000000000000',
          email: `${userId ?? 'test'}@uyuni.dev`,
          mfa_verified: true,
          ...(tenantId ? { tenant_id: tenantId } : {}),
          is_platform_admin: isPlatformAdmin,
          roles: [],
        });
        req.headers.authorization = `Bearer ${token}`;
      }
      next();
    },
  );
}
