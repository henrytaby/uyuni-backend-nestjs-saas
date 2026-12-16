import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { validate } from '@common/config/env.validation';
import { LoggerModule } from '@infrastructure/logger/logger.module';
import { PrismaModule } from '@infrastructure/prisma/prisma.module';
import { HealthModule } from '@infrastructure/health/health.module';
import { TenancyModule } from '@modules/tenancy/tenancy.module';
import { AuthModule } from '@modules/auth/auth.module';
import { TenantContextMiddleware } from '@common/context/tenant-context.middleware';
import { RateLimitGuard } from '@common/guards/rate-limit.guard';
import { JwtAuthGuard } from '@common/guards/jwt-auth.guard';
import { TenantGuard } from '@common/guards/tenant.guard';
import { PlatformAdminGuard } from '@common/guards/platform-admin.guard';
import { RbacModule } from '@modules/rbac/rbac.module';
import { PermissionsGuard } from '@common/guards/permissions.guard';
import { OwnershipScopeInterceptor } from '@common/interceptors/ownership-scope.interceptor';
import { SuperadminAuditInterceptor } from '@common/interceptors/superadmin-audit.interceptor';
import { AccessLogMiddleware } from '@common/middleware/access-log.middleware';
import { IncludeDeletedInterceptor } from '@common/interceptors/include-deleted.interceptor';
import { AuditModule } from '@modules/audit/audit.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      validate: (env) => validate(env),
      isGlobal: true,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => [
        {
          ttl: configService.get<number>('RATE_LIMIT_TTL', 60) * 1000,
          limit: configService.get<number>('RATE_LIMIT_LIMIT', 100),
        },
      ],
    }),
    LoggerModule,
    PrismaModule,
    HealthModule,
    TenancyModule,
    AuthModule,
    RbacModule,
    AuditModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: PlatformAdminGuard },
    { provide: APP_INTERCEPTOR, useClass: OwnershipScopeInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IncludeDeletedInterceptor },
    { provide: APP_INTERCEPTOR, useClass: SuperadminAuditInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantContextMiddleware, AccessLogMiddleware).forRoutes('*');
  }
}
