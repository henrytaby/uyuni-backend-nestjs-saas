import {
  Injectable,
  NotFoundException,
  InternalServerErrorException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '@infrastructure/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import {
  CreateTenantUserDto,
  UpdateTenantUserDto,
  TenantUserQueryDto,
} from '../dto/tenant-user.dto';
import { runInTenantTx } from '@infrastructure/prisma/extensions/tenant-scoped.extension';
import { TenantContextService } from '@common/context/tenant-context';
import { DataTableResponseDto } from '@common/dto/datatable-response.dto';
import {
  buildPageMeta,
  clampPage,
  clampPageSize,
} from '@common/repository/pagination.util';

export interface TenantUserListItem {
  id: string;
  tenantId: string;
  userId: string;
  role: string;
  isActive: boolean;
  joinedAt: Date;
  createdAt: Date;
  userEmail: string;
  userFirstName: string | null;
  userLastName: string | null;
}

@Injectable()
export class TenantUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
  async create(dto: CreateTenantUserDto) {
    const tenantId = this.tenantContext.getTenantId();
    if (!tenantId) {
      throw new InternalServerErrorException('Tenant ID missing from context');
    }

    return await runInTenantTx(
      this.prisma,
      { tenantId, isPlatformAdmin: this.tenantContext.getIsPlatformAdmin() },
      async (tx) => {
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          include: { plan: true },
        });

        if (!tenant || !tenant.plan) {
          throw new NotFoundException('Tenant or plan not found');
        }

        // Serialize membership creation per tenant with a transaction-scoped
        // advisory lock. A row lock (FOR UPDATE) on the tenant would conflict
        // with the FK key-share lock taken by the CDC audit insert on the same
        // tenant row from a separate connection, causing a lock timeout.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`;
        const countResult = await tx.$queryRaw<[{ count: number }]>`
          SELECT count(*)::int as count
          FROM "tenant_users"
          WHERE tenant_id = ${tenantId}::uuid AND is_active = true
        `;
        const activeUsersCount = countResult[0].count;

        if (activeUsersCount >= tenant.plan.maxUsers) {
          throw new ForbiddenException(
            `Plan limit exceeded. Maximum allowed users: ${tenant.plan.maxUsers}. Please upgrade your plan.`,
          );
        }

        return tx.tenantUser.create({
          data: {
            userId: dto.userId,
            role: dto.role,
          } as Prisma.TenantUserUncheckedCreateInput,
        });
      },
    );
  }
  /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */

  async list(
    query: TenantUserQueryDto = {},
    role?: string,
    isActive?: boolean,
  ): Promise<DataTableResponseDto<TenantUserListItem>> {
    const where: Record<string, unknown> = {};
    // Default to active memberships (contracts/tenant-users.md no explicit
    // default, but implicitly true; allow override)
    where.isActive = isActive ?? true;
    if (role) where.role = role;
    // Only filter by tenantId if provided (caller may want cross-tenant
    // query if they are platform admin, but the extension enforces scoping)
    if (query.tenantId) where.tenantId = query.tenantId;
    if (query.searchTerm) {
      where.OR = [
        {
          user: {
            email: { contains: query.searchTerm, mode: 'insensitive' },
          },
        },
        {
          user: {
            firstName: { contains: query.searchTerm, mode: 'insensitive' },
          },
        },
        {
          user: {
            lastName: { contains: query.searchTerm, mode: 'insensitive' },
          },
        },
      ];
    }

    const size = clampPageSize(query.pageSize);
    const page = clampPage(query.page);
    const [data, total] = await Promise.all([
      this.prisma.tenantUser.findMany({
        where,
        skip: (page - 1) * size,
        take: size,
        include: {
          user: {
            select: {
              email: true,
              firstName: true,
              lastName: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.tenantUser.count({ where }),
    ]);

    return {
      data: data.map((tu) => ({
        id: tu.id,
        tenantId: tu.tenantId,
        userId: tu.userId,
        role: tu.role,
        isActive: tu.isActive,
        joinedAt: tu.joinedAt,
        createdAt: tu.createdAt,
        // tenantId already included
        userEmail: tu.user.email,
        userFirstName: tu.user.firstName,
        userLastName: tu.user.lastName,
      })),
      meta: buildPageMeta(total, page, size),
    };
  }

  async get(id: string) {
    const record = await this.prisma.tenantUser.findFirst({ where: { id } });
    if (!record) throw new NotFoundException('Membership not found');
    return record;
  }

  async updateRole(id: string, dto: UpdateTenantUserDto) {
    const result = await this.prisma.tenantUser.updateMany({
      where: { id },
      data: { role: dto.role },
    });
    if (result.count === 0) throw new NotFoundException('Membership not found');
    return this.prisma.tenantUser.findFirst({ where: { id } });
  }

  async deactivate(id: string) {
    const result = await this.prisma.tenantUser.updateMany({
      where: { id },
      data: { isActive: false },
    });
    if (result.count === 0) throw new NotFoundException('Membership not found');
    return this.prisma.tenantUser.findFirst({ where: { id } });
  }
}
