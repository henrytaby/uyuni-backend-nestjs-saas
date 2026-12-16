import { TenantUser } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import { TenantContextService } from '@common/context/tenant-context';
import { DataTableRequestDto } from '@common/dto/datatable-request.dto';
import { RepositoryConfig } from '@common/repository/repository-config.interface';
import {
  PrismaDelegate,
  TenantScopedRepository,
} from '@common/repository/tenant-scoped.repository';
import { PrismaService } from '@infrastructure/prisma/prisma.service';
import { DEFAULT_TENANT_SCOPED_MODELS } from '@infrastructure/prisma/extensions/tenant-scoped-models';

/**
 * NFR-001 / NFR-002 performance baseline for the generic repository.
 *
 * Measures through the real Prisma extension pipeline (tenant transaction +
 * RLS SET LOCAL + repository findAll), not just raw SQL.
 *
 * Usage (against a dedicated database; never the dev `uyuni` database):
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
 *   PERF_TENANT_ID=<tenantId printed by performance-seed.ts> \
 *   npx ts-node --transpile-only -r tsconfig-paths/register prisma/performance-benchmark.ts
 */
if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to run performance-benchmark in production');
}

class MembershipRepository extends TenantScopedRepository<TenantUser> {
  protected readonly config: RepositoryConfig = {
    model: 'TenantUser',
    searchableFields: ['role'],
    filterableFields: ['role', 'isActive'],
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

const dto = (overrides: Partial<DataTableRequestDto> = {}) =>
  Object.assign(new DataTableRequestDto(), overrides);

function percentile(sorted: number[], p: number): number {
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

interface Stats {
  label: string;
  iterations: number;
  p50Ms: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  avgMs: number;
}

async function measure(
  label: string,
  iterations: number,
  fn: () => Promise<unknown>,
): Promise<Stats> {
  for (let i = 0; i < 3; i++) await fn();

  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const round = (n: number) => Number(n.toFixed(2));
  return {
    label,
    iterations,
    p50Ms: round(percentile(sorted, 0.5)),
    p95Ms: round(percentile(sorted, 0.95)),
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
    avgMs: round(times.reduce((a, b) => a + b, 0) / times.length),
  };
}

async function main(): Promise<void> {
  const tenantId = process.env.PERF_TENANT_ID;
  if (!tenantId) {
    throw new Error('PERF_TENANT_ID is required (printed by performance-seed)');
  }
  const iterations = Number(process.env.PERF_ITERATIONS ?? 20);

  const tenantContext = new TenantContextService();
  const configStub = {
    get: () => process.env.DATABASE_URL,
  } as unknown as ConfigService;

  const prisma = new PrismaService(
    configStub,
    tenantContext,
    DEFAULT_TENANT_SCOPED_MODELS,
  );
  await prisma.$connect();

  const repo = new MembershipRepository(prisma, tenantContext);
  const run = <T>(fn: () => Promise<T>) =>
    tenantContext.run(
      {
        tenantId,
        userId: null,
        isPlatformAdmin: false,
        requestId: 'perf-benchmark',
      },
      fn,
    );

  try {
    const pageProbe = await run(() =>
      repo.findAll(dto({ page: 1, pageSize: 25 })),
    );
    const adminProbe = await run(() =>
      repo.findAll(dto({ searchTerm: 'admin' })),
    );
    const empleadoProbe = await run(() =>
      repo.findAll(dto({ searchTerm: 'EMPLEADO' })),
    );

    const pagination = await measure('findAll page=1 pageSize=25', iterations, () =>
      run(() => repo.findAll(dto({ page: 1, pageSize: 25 }))),
    );
    const searchAdmin = await measure(
      "findAll searchTerm='admin' (selective)",
      iterations,
      () => run(() => repo.findAll(dto({ searchTerm: 'admin' }))),
    );
    const searchEmpleado = await measure(
      "findAll searchTerm='EMPLEADO' (all rows)",
      iterations,
      () => run(() => repo.findAll(dto({ searchTerm: 'EMPLEADO' }))),
    );

    const nfr001Pass = pagination.p95Ms < 500;
    const nfr002Pass = searchAdmin.p95Ms < 1000;

    console.log(
      JSON.stringify(
        {
          tenantId,
          totals: {
            pagination: pageProbe.meta.total,
            searchAdmin: adminProbe.meta.total,
            searchEmpleado: empleadoProbe.meta.total,
          },
          nfr001: { thresholdMs: 500, pass: nfr001Pass },
          nfr002: { thresholdMs: 1000, pass: nfr002Pass },
          results: { pagination, searchAdmin, searchEmpleado },
        },
        null,
        2,
      ),
    );

    if (!nfr001Pass || !nfr002Pass) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
