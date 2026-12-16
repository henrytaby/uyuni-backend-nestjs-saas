import type { PrismaService } from '@infrastructure/prisma/prisma.service';

export interface UserMembership {
  id: string;
  tenantId: string;
  userId: string;
  role: string;
  isActive: boolean;
  tenant: {
    id: string;
    name: string;
    slug: string;
    isActive: boolean;
  };
}

interface MembershipRow {
  id: string;
  tenantId: string;
  userId: string;
  role: string;
  isActive: boolean;
  tenantName: string;
  tenantSlug: string;
  tenantIsActive: boolean;
}

/**
 * Loads every membership for a user across all tenants.
 *
 * Login/refresh happen before a tenant is selected, so `tenant_users` RLS
 * would otherwise return zero rows. The query runs in a transaction that
 * enables the platform-admin RLS bypass (`app.is_platform_admin`) and is
 * always constrained by the authenticated user id, which is the safest way
 * to resolve the tenant list for authentication.
 */
export async function findUserMemberships(
  prisma: PrismaService,
  userId: string,
): Promise<UserMembership[]> {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;
    return tx.$queryRaw<MembershipRow[]>`
      SELECT
        tu.id,
        tu.tenant_id AS "tenantId",
        tu.user_id AS "userId",
        tu.role,
        tu.is_active AS "isActive",
        t.name AS "tenantName",
        t.slug AS "tenantSlug",
        t.is_active AS "tenantIsActive"
      FROM tenant_users tu
      JOIN tenants t ON t.id = tu.tenant_id
      WHERE tu.user_id = ${userId}::uuid
    `;
  });

  return rows.map((row) => ({
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    role: row.role,
    isActive: row.isActive,
    tenant: {
      id: row.tenantId,
      name: row.tenantName,
      slug: row.tenantSlug,
      isActive: row.tenantIsActive,
    },
  }));
}
