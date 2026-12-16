import 'reflect-metadata';
import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';
import { AuthenticatedRequest } from '@common/interfaces/authenticated-request.interface';
import { AllowIncludeDeleted } from '@common/decorators/allow-include-deleted.decorator';
import { IncludeDeletedInterceptor } from './include-deleted.interceptor';

class DecoratedController {
  @AllowIncludeDeleted()
  handle(this: void): void {
    /* route handler stub */
  }
}

class UndecoratedController {
  handle(this: void): void {
    /* route handler stub */
  }
}

/**
 * Builds a request whose `query` is a re-parsing getter (like Express 5),
 * returning a fresh object on every access. This reproduces the exact failure
 * mode the interceptor must survive.
 */
function makeRequest(query: Record<string, unknown>): AuthenticatedRequest {
  const backing = { ...query };
  const request = {} as AuthenticatedRequest;
  Object.defineProperty(request, 'query', {
    get: () => ({ ...backing }),
    configurable: true,
  });
  return request;
}

function makeContext(
  request: AuthenticatedRequest,
  handler: (...args: unknown[]) => void,
  cls: new () => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const next: CallHandler = { handle: () => of('ok') };
const queryOf = (req: AuthenticatedRequest) =>
  req.query as unknown as Record<string, unknown>;

describe('IncludeDeletedInterceptor (FR-014)', () => {
  const interceptor = new IncludeDeletedInterceptor(new Reflector());

  it('strips includeDeleted by default, surviving the Express query getter', async () => {
    const request = makeRequest({ includeDeleted: 'true', page: '2' });
    const ctx = makeContext(
      request,
      UndecoratedController.prototype.handle,
      UndecoratedController,
    );

    await firstValueFrom(interceptor.intercept(ctx, next));

    expect('includeDeleted' in queryOf(request)).toBe(false);
    expect(queryOf(request).page).toBe('2');
  });

  it('keeps includeDeleted when decorated AND the caller has audit:READ', async () => {
    const request = makeRequest({ includeDeleted: 'true' });
    request.user = {
      userId: 'u1',
      email: 'u@x.dev',
      mfaVerified: true,
      isPlatformAdmin: false,
      tenantId: 't1',
    };
    request.effectivePermissions = new Map([['audit:READ', 'ANY']]);
    const ctx = makeContext(
      request,
      DecoratedController.prototype.handle,
      DecoratedController,
    );

    await firstValueFrom(interceptor.intercept(ctx, next));

    expect(queryOf(request).includeDeleted).toBe('true');
  });

  it('strips includeDeleted when decorated but the caller lacks audit:READ', async () => {
    const request = makeRequest({ includeDeleted: 'true' });
    request.user = {
      userId: 'u1',
      email: 'u@x.dev',
      mfaVerified: true,
      isPlatformAdmin: false,
      tenantId: 't1',
    };
    request.effectivePermissions = new Map();
    const ctx = makeContext(
      request,
      DecoratedController.prototype.handle,
      DecoratedController,
    );

    await firstValueFrom(interceptor.intercept(ctx, next));

    expect('includeDeleted' in queryOf(request)).toBe(false);
  });

  it('strips includeDeleted for a platform admin on an undecorated route', async () => {
    const request = makeRequest({ includeDeleted: 'true' });
    request.user = {
      userId: 'admin',
      email: 'admin@x.dev',
      mfaVerified: true,
      isPlatformAdmin: true,
      tenantId: null,
    };
    const ctx = makeContext(
      request,
      UndecoratedController.prototype.handle,
      UndecoratedController,
    );

    await firstValueFrom(interceptor.intercept(ctx, next));

    expect('includeDeleted' in queryOf(request)).toBe(false);
  });

  it('keeps includeDeleted for a platform admin on a decorated route', async () => {
    const request = makeRequest({ includeDeleted: 'true' });
    request.user = {
      userId: 'admin',
      email: 'admin@x.dev',
      mfaVerified: true,
      isPlatformAdmin: true,
      tenantId: null,
    };
    const ctx = makeContext(
      request,
      DecoratedController.prototype.handle,
      DecoratedController,
    );

    await firstValueFrom(interceptor.intercept(ctx, next));

    expect(queryOf(request).includeDeleted).toBe('true');
  });
});
