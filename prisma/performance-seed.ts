import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcryptjs from 'bcryptjs';

/**
 * Performance seed for NFR-001 / NFR-002 validation.
 *
 * Generates a tenant-scoped dataset (default 100K records) so that pagination
 * and global-search latency can be measured against a realistic table size.
 *
 * Usage:
 *   PERF_SEED_COUNT=100000 npx ts-node prisma/performance-seed.ts
 *
 * Notes:
 * - Run with a superuser connection (db owner) so RLS does not block seeding.
 * - Uses the `TenantUser` model as the concrete tenant-scoped consumer.
 */
const RECORD_COUNT = Number(process.env.PERF_SEED_COUNT ?? 100000);
const BATCH_SIZE = 5000;

if (process.env.NODE_ENV === 'production') {
  throw new Error(
    'Refusing to run performance-seed with NODE_ENV=production. ' +
      'This script creates throwaway tenants/users and must not touch production.',
  );
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main(): Promise<void> {
  const plan = await prisma.plan.upsert({
    where: { name: 'PerfSeed' },
    update: {},
    create: {
      name: 'PerfSeed',
      tierLevel: 3,
      maxUsers: RECORD_COUNT + 10,
      storageLimit: BigInt(1_000_000_000_000),
      moduleAccess: ['auth', 'tenancy'],
      isActive: true,
    },
  });

  const runId = Date.now();
  const tenant = await prisma.tenant.create({
    data: {
      name: `Perf Seed Tenant ${runId}`,
      slug: `perf-seed-${runId}`,
      planId: plan.id,
    },
  });

  const passwordHash = await bcryptjs.hash('Perf123!', 4);
  const emailPrefix = `perf-${runId}-`;

  for (let created = 0; created < RECORD_COUNT; created += BATCH_SIZE) {
    const size = Math.min(BATCH_SIZE, RECORD_COUNT - created);
    await prisma.user.createMany({
      data: Array.from({ length: size }, (_, i) => ({
        email: `${emailPrefix}${created + i}@uyuni.dev`,
        passwordHash,
        isActive: true,
      })),
    });
    process.stdout.write(`\rSeeded ${created + size}/${RECORD_COUNT} users`);
  }
  process.stdout.write('\n');

  // Page through the seeded users instead of loading every id into memory.
  let membershipCount = 0;
  let cursor: string | undefined;
  for (;;) {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: emailPrefix } },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: BATCH_SIZE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (users.length === 0) break;

    await prisma.tenantUser.createMany({
      data: users.map((u) => ({
        tenantId: tenant.id,
        userId: u.id,
        role: 'EMPLEADO',
      })),
    });
    membershipCount += users.length;
    process.stdout.write(
      `\rSeeded ${membershipCount}/${RECORD_COUNT} tenant users`,
    );

    cursor = users[users.length - 1].id;
    if (users.length < BATCH_SIZE) break;
  }
  process.stdout.write('\n');

  console.log(
    JSON.stringify(
      { tenantId: tenant.id, planId: plan.id, records: membershipCount },
      null,
      2,
    ),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
