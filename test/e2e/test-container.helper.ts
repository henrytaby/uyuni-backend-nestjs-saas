import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export interface TestDb {
  /** Client connected as the non-superuser role (RLS enforced). Use for the app under test. */
  prisma: PrismaClient;
  /** Client connected as the postgres superuser (bypasses RLS). Use ONLY for seeding setup data. */
  adminPrisma: PrismaClient;
  /** Connection string using the non-superuser role (RLS is enforced). */
  databaseUrl: string;
  /** Connection string using the postgres superuser (bypasses RLS; for seeding only). */
  adminDatabaseUrl: string;
  /** Present only when Testcontainers mode is used (Docker). */
  container?: StartedPostgreSqlContainer;
  close(): Promise<void>;
  /** Extra teardown (e.g. drop the isolated database/role in external PostgreSQL mode). */
  cleanup?(): Promise<void>;
}

function replaceDatabase(connectionUrl: string, database: string): string {
  const url = new URL(connectionUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function runPsql(connectionUrl: string, sql: string): Promise<void> {
  await execFileAsync('psql', [
    connectionUrl,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    sql,
  ]);
}

/**
 * Provisions an isolated database + non-superuser role against an already
 * running PostgreSQL instance (no Docker), then applies Prisma migrations and
 * grants DML to the role. The isolated database is dropped on teardown so the
 * developer's own databases are never touched.
 *
 * Enabled when `E2E_ADMIN_DATABASE_URL` is set, or when
 * `E2E_USE_EXTERNAL_PG=1` (falls back to `DATABASE_URL`, using its host/creds
 * and creating a fresh uniquely named database).
 */
async function setupExternalTestDb(adminBaseUrl: string): Promise<TestDb> {
  const suffix = randomBytes(6).toString('hex');
  const dbName = `uyuni_e2e_${suffix}`;
  const roleName = `app_user_${suffix}`;
  const maintenanceUrl = replaceDatabase(adminBaseUrl, 'postgres');
  const adminDatabaseUrl = replaceDatabase(adminBaseUrl, dbName);

  // Create an isolated non-superuser role so RLS is actually enforced.
  await runPsql(
    maintenanceUrl,
    `CREATE ROLE "${roleName}" WITH LOGIN PASSWORD 'apppass' NOSUPERUSER NOCREATEDB NOCREATEROLE;`,
  );
  await runPsql(maintenanceUrl, `CREATE DATABASE "${dbName}";`);
  await runPsql(
    maintenanceUrl,
    `GRANT ALL PRIVILEGES ON DATABASE "${dbName}" TO "${roleName}";`,
  );

  // Apply migrations as the superuser (tables owned by postgres), then grant DML.
  const schemaPath = resolve(process.cwd(), 'prisma/schema.prisma');
  await execAsync(`npx prisma migrate deploy --schema "${schemaPath}"`, {
    env: { ...process.env, DATABASE_URL: adminDatabaseUrl },
  });

  await runPsql(
    adminDatabaseUrl,
    `GRANT USAGE ON SCHEMA public TO "${roleName}"; ` +
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"; ` +
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"; ` +
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${roleName}"; ` +
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${roleName}";`,
  );

  const base = new URL(adminBaseUrl);
  const host = base.hostname;
  const port = base.port || '5432';
  const databaseUrl = `postgresql://${encodeURIComponent(roleName)}:apppass@${host}:${port}/${dbName}`;

  const adapter = new PrismaPg({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter });
  await prisma.$connect();

  const adminAdapter = new PrismaPg({ connectionString: adminDatabaseUrl });
  const adminPrisma = new PrismaClient({ adapter: adminAdapter });
  await adminPrisma.$connect();

  return {
    prisma,
    adminPrisma,
    databaseUrl,
    adminDatabaseUrl,
    close: async () => {
      await prisma.$disconnect();
      await adminPrisma.$disconnect();
    },
    cleanup: async () => {
      await runPsql(
        maintenanceUrl,
        `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`,
      );
      await runPsql(maintenanceUrl, `DROP ROLE IF EXISTS "${roleName}";`);
    },
  };
}

/**
 * Provisions an isolated PostgreSQL instance with:
 * - a non-superuser role so RLS policies are actually enforced (superusers
 *   bypass RLS), and
 * - Prisma migrations applied via the superuser connection.
 *
 * By default this starts a Testcontainers PostgreSQL 16 container (requires
 * Docker). When running against an existing PostgreSQL instance (no Docker),
 * set `E2E_USE_EXTERNAL_PG=1` (or `E2E_ADMIN_DATABASE_URL`); a uniquely named
 * database + role are created and dropped afterwards.
 *
 * The returned `prisma` client connects as the non-superuser role, so any
 * tenant-scoped read performed without `SET LOCAL app.tenant_id` returns zero
 * rows — this is what makes the RLS secondary-defense test meaningful.
 */
export async function setupTestDb(): Promise<TestDb> {
  const externalBaseUrl =
    process.env.E2E_ADMIN_DATABASE_URL ??
    (process.env.E2E_USE_EXTERNAL_PG === '1'
      ? process.env.DATABASE_URL
      : undefined);
  if (externalBaseUrl) {
    return setupExternalTestDb(externalBaseUrl);
  }

  const container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('uyuni_test')
    .withUsername('postgres')
    .withPassword('postgres')
    .start();

  const adminDatabaseUrl = container.getConnectionUri();
  const host = container.getHost();
  const port = container.getMappedPort(5432);

  // Create a non-superuser role that RLS will apply to.
  await execAsync(
    `psql "${adminDatabaseUrl}" -v ON_ERROR_STOP=1 -c "CREATE ROLE app_user WITH LOGIN PASSWORD 'apppass' NOSUPERUSER NOCREATEDB NOCREATEROLE;" -c "GRANT ALL PRIVILEGES ON DATABASE uyuni_test TO app_user;"`,
  );

  // Apply migrations + seed as the superuser (so tables are owned by postgres;
  // we then grant DML to app_user). The Prisma schema maps to public schema.
  const schemaPath = resolve(process.cwd(), 'prisma/schema.prisma');
  await execAsync(`npx prisma migrate deploy --schema "${schemaPath}"`, {
    env: { ...process.env, DATABASE_URL: adminDatabaseUrl },
  });

  // Grant app_user access to all migrated objects + future sequences.
  await execAsync(
    `psql "${adminDatabaseUrl}" -v ON_ERROR_STOP=1 -d uyuni_test -c "GRANT USAGE ON SCHEMA public TO app_user; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_user;"`,
  );

  const databaseUrl = `postgresql://app_user:apppass@${host}:${port}/uyuni_test`;
  const adapter = new PrismaPg({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter });
  await prisma.$connect();

  const adminAdapter = new PrismaPg({ connectionString: adminDatabaseUrl });
  const adminPrisma = new PrismaClient({ adapter: adminAdapter });
  await adminPrisma.$connect();

  return {
    prisma,
    adminPrisma,
    databaseUrl,
    adminDatabaseUrl,
    container,
    close: async () => {
      await prisma.$disconnect();
      await adminPrisma.$disconnect();
    },
  };
}

export async function teardownTestDb(testDb?: TestDb): Promise<void> {
  if (testDb) {
    await testDb.close();
    if (testDb.container) {
      await testDb.container.stop();
    }
    if (testDb.cleanup) {
      await testDb.cleanup();
    }
  }
}

export async function cleanTestDb(prisma: PrismaClient): Promise<void> {
  await prisma.tenantUser.deleteMany({});
  await prisma.tenant.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.plan.deleteMany({});
}
