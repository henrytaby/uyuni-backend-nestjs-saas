import { Module } from '@nestjs/common';
import { PermissionResolverService } from './services/permission-resolver.service';
import { RbacService } from './services/rbac.service';

import { RbacController } from './controllers/rbac.controller';

@Module({
  controllers: [RbacController],
  providers: [PermissionResolverService, RbacService],
  exports: [PermissionResolverService, RbacService],
})
export class RbacModule {}
