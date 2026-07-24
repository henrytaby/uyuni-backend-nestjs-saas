import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { AccessLogService } from './services/access-log.service';
import { ChangeRecordService } from './services/change-record.service';
import { AccessLogsController } from './controllers/access-logs.controller';
import { ChangeRecordsController } from './controllers/change-records.controller';

@Module({
  imports: [PrismaModule, RbacModule],
  controllers: [AccessLogsController, ChangeRecordsController],
  providers: [AccessLogService, ChangeRecordService],
  exports: [AccessLogService, ChangeRecordService],
})
export class AuditModule {}
