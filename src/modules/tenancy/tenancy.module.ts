import { Module } from '@nestjs/common';
import { TenantContextModule } from '../../common/context/tenant-context.module';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { PlansController } from './controllers/plans.controller';
import { TenantsController } from './controllers/tenants.controller';
import { UsersController } from './controllers/users.controller';
import { TenantUsersController } from './controllers/tenant-users.controller';
import { PlansService } from './services/plans.service';
import { TenantsService } from './services/tenants.service';
import { UsersService } from './services/users.service';
import { TenantUsersService } from './services/tenant-users.service';

@Module({
  imports: [PrismaModule, TenantContextModule],
  controllers: [
    PlansController,
    TenantsController,
    UsersController,
    TenantUsersController,
  ],
  providers: [PlansService, TenantsService, UsersService, TenantUsersService],
  exports: [],
})
export class TenancyModule {}
