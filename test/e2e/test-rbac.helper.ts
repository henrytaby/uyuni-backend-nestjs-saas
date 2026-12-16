import type { PrismaClient } from '@prisma/client';

type Action = 'CREATE' | 'READ' | 'UPDATE' | 'DELETE';

/**
 * Testing helper: grants a membership RBAC permissions for the `tenancy`
 * module so non-platform-admin requests pass `PermissionsGuard`. Seeds via the
 * superuser `adminPrisma` (bypasses RLS/extensions).
 */
export async function grantTenancyPermissions(
  admin: PrismaClient,
  membershipId: string,
  tenantId: string,
  actions: Action[] = ['READ'],
  roleName = `TenancyRole-${membershipId.slice(0, 8)}`,
): Promise<string> {
  const role = await admin.role.create({
    data: { name: roleName, tenantId, isActive: true },
  });
  await admin.permission.createMany({
    data: actions.map((action) => ({
      roleId: role.id,
      module: 'tenancy',
      action,
      scope: 'ANY',
      isActive: true,
    })),
  });
  await admin.roleAssignment.create({
    data: {
      tenantUserId: membershipId,
      roleId: role.id,
      isActive: true,
    },
  });
  return role.id;
}
