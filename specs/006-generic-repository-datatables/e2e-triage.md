# E2E Triage — otras features (D)

Fecha: 2026-12-16. PostgreSQL local **14.25** (el harness original usaba
`postgres:16-alpine`). Harness en modo externo aislado: `E2E_USE_EXTERNAL_PG=1`
crea BD/rol únicos (`uyuni_e2e_*` / `app_user_*`) y los borra al terminar; la
BD de desarrollo `uyuni` no se toca.

Estado inicial (baseline de esta sesión): 8 suites OK / 9 suites con fallos
(75 tests OK / 22 fallos; incluyó timeouts de hooks de 5 s por saturación de
migraciones). Estado final: **17 suites OK / 0 con fallos (97/97 tests)**.

Corrida final verificada:

```
E2E_USE_EXTERNAL_PG=1 npx jest --config ./test/jest-e2e.json --runInBand
Test Suites: 17 passed, 17 total
Tests:       97 passed, 97 total
```

## Clasificación por causa raíz

| # | Causa raíz | Suites afectadas (inicial) | Estado |
|---|---|---|---|
| 1 | `JwtAuthGuard` global (`APP_GUARD`) exige JWT real; los e2e usaban cabeceras `x-test-*` y solo sobreescribían `TENANT_CONTEXT_SOURCE`. `overrideGuard(JwtAuthGuard)` y `overrideGuard(ThrottlerGuard)` **no funcionan** para `APP_GUARD` (Nest los registra con token `APP_GUARD (UUID: …)`). | tenancy-crud, tenancy-anti-leakage, tenancy-membership-revocation, context-propagation | ✅ **Resuelto** con `test/e2e/test-auth-bridge.ts` (middleware que firma un JWT desde las cabeceras `x-test-*`) |
| 2 | `auditColumnsExtension` inyecta `createdById`/`updatedById` desde el contexto; los tests usaban un `x-test-user-id` sintético inexistente → violación FK. | tenancy-crud | ✅ **Resuelto**: el fixture siembra el usuario admin sintético |
| 3 | `PermissionsGuard` (RBAC) exige `RoleAssignment` con `Permission`; los tests solo creaban `TenantUser.role='ADMIN'`. Además `PermissionResolverService` y `AuthService.switchTenantContext` usaban `findUnique` con clave compuesta sobre `TenantUser` (modelo tenant-scoped), que la extensión convierte a `findFirst` y fallaba con 500. | tenancy-anti-leakage, tenancy-membership-revocation, context-propagation | ✅ **Resuelto**: bugfix `findUnique→findFirst` en RBAC/Auth + helper de siembra `test-rbac.helper.ts` |
| 4 | `TenantUsersService.create` ejecutaba SQL crudo contra la tabla equivocada (`"TenantUser"` en vez de `tenant_users`) y usaba `FOR UPDATE` con un agregado (`count(*)`), ambos inválidos en PostgreSQL. En esta sesión se detectó además que `FOR UPDATE` sobre la fila del tenant bloqueaba contra el lock de FK que el `changeRecord` de CDC tomaba sobre la misma fila desde otra conexión (transacción agotada a 5 s). | tenancy-crud, membership-revocation, context-propagation, tenancy-anti-leakage | ✅ **Resuelto**: conteo separado + `pg_advisory_xact_lock(hashtextextended(tenantId, 0))` (lock transaccional por tenant, sin colisionar con FK de CDC) |
| 5 | `TenantGuard` ahora verifica membresía activa (commit `7590dad`); los tests antiguos creaban la primera membresía como no-miembro. | tenancy-crud, context-propagation | ✅ **Resuelto en tests**: flujo de alta usa platform admin (como el resto de la suite) |
| 6 | `.env.test` fija `RATE_LIMIT_LIMIT=5`; `ThrottlerGuard` no es sobreescribible vía `overrideGuard` (es `APP_GUARD`) y `/auth/login` tiene además `@Throttle({ default: { limit: 5 } })` → 429 acumulados bajo `--runInBand`. | auth, access-log-capture, audit-columns-auto | ✅ **Resuelto**: `RateLimitGuard` (extiende `ThrottlerGuard`) respeta `RATE_LIMIT_DISABLED=1` en `.env.test`; `.env.test` sube `RATE_LIMIT_LIMIT=10000`; el test de 429 de `foundation` levanta una app dedicada con `ConfigService` de límite 2 y `RATE_LIMIT_DISABLED=0` |
| 7 | CDC: los tests mutaban con `testDb.adminPrisma` (cliente crudo **sin** extensiones), por lo que `cdcExtension` nunca corría. Además `auditColumnsExtension` inyectaba `createdById` en `ChangeRecord`/`AccessLog` (modelos sin esa columna), y el `create` del `ChangeRecord` usaba escalares FK (`actorId`/`tenantId`) rechazados por Prisma. | cdc-capture, cdc-redaction | ✅ **Resuelto**: tests mutan con `app.get(PrismaService)` (cliente extendido); `auditColumnsExtension` excluye modelos sin `createdById`/`updatedById` (DMMF); CDC usa `actor: { connect }` / `tenant: { connect }` y `requestId` con fallback `randomUUID()` |
| 8 | Append-only: la migración `005_audit_db_hardening` solo hace `REVOKE` sobre el rol `application_role` (inexistente en el harness, que usa `app_user_*`) y no había trigger/rule en BD; los tests usan `adminPrisma` (superusuario), que ignora `REVOKE`. | append-only | ✅ **Resuelto**: nueva migración `20261216010000_audit_append_only_triggers` con trigger `BEFORE UPDATE OR DELETE` que lanza excepción (aplica también a superusuario), permitiendo únicamente el `UPDATE` de FKs a NULL disparado por `ON DELETE SET NULL`. El `REVOKE` de 005 se mantiene como defensa (ya era condicional a que exista el rol). |
| 9 | `auth.e2e-spec`: el login hacía `include: memberships` sin contexto tenant; la RLS de `tenant_users` exige `app.tenant_id`/`app.is_platform_admin` → devolvía 0 membresías (`tenants.length = 0`). También chocaba con el throttle en el test de lockout. Además el test de logout no enviaba `Authorization` (contrato `auth-tokens.md` lo exige). | auth | ✅ **Resuelto**: helper `membership-query.ts` resuelve membresías en una transacción con `set_config('app.is_platform_admin','true',true)` filtrando por `user_id` (login y refresh); throttle del Paso 1; el test de logout envía el bearer del login |
| 10 | `access-log-capture`: `/auth/me` no existía (404, feature 003) y `AccessLogInterceptor` enviaba `userId`/`tenantId` como escalares en un `create` con relaciones. Al pasar a middleware para capturar también 401/403, se detectó que el orden `AccessLog` antes de `TenantContext` producía `Transaction already closed` (se leía el contexto de otra request). | access-log-capture | ✅ **Resuelto**: `GET /auth/me` implementado en `AuthController`; escritura con `user: { connect }` / `tenant: { connect }`; `AccessLogMiddleware` registrado **después** de `TenantContextMiddleware`; flag `ACCESS_LOG_ENABLED=0` en `.env.test` (la suite de access-log lo activa en su `beforeAll`) para no contaminar BD ni cargar otras suites |
| 11 | `tenancy-guard-coverage`: inspecciona `router.stack` (API de Express 4); Nest 11 usa Express 5, donde no existe. Además esperaba conteos de rutas (12/2) desactualizados. | tenancy-guard-coverage | ✅ **Resuelto**: introspección vía `ModulesContainer` + `Reflector` (`PATH_METADATA`/`METHOD_METADATA`/`@Public`), verificación de `TenantGuard` como `APP_GUARD` global y allowlist de rutas públicas (`/health/live`, `/health/ready`, `/auth/login`, `/auth/refresh`) |
| 12 | Timeouts de hooks (5 s por defecto) al provisionar BD + `migrate deploy` por suite bajo `--runInBand`; producía fallos espurios en `rls-secondary-defense`, `tenant-isolation`, `access-log-capture`, etc. | varias | ✅ **Resuelto**: `testTimeout: 120000` en `test/jest-e2e.json` (no cambia `--runInBand`) |

## ¿Es la versión de PostgreSQL (14.25 vs 16)?

No. Verificado:
- `SELECT version();` → PostgreSQL 14.25.
- `pg_trgm` y los índices GIN trigram de la migración
  `20261216000000_006_search_trigram_indexes` se crean y usan correctamente
  en 14.25 (ver `perf-results.md`, `Bitmap Index Scan on tenant_users_role_trgm_idx`).
- `gen_random_uuid()` y RLS funcionan en 14.25. Los fallos tienen causas de
  código/test ajenas a la versión del motor.
Por tanto **no se requiere PG16**; se mantiene PG14.25.

## Suites verdes (17/17)

`audit/access-log-capture`, `audit/append-only`, `audit/audit-columns-auto`,
`audit/audit-query`, `audit/cdc-capture`, `audit/cdc-redaction`,
`e2e/auth`, `e2e/auth-context-propagation`, `e2e/context-propagation`,
`e2e/datatable`, `e2e/foundation`, `e2e/rls-secondary-defense`,
`e2e/tenant-isolation`, `e2e/tenancy-anti-leakage`, `e2e/tenancy-crud`,
`e2e/tenancy-guard-coverage`, `e2e/tenancy-membership-revocation`.

Feature 006 sigue verde: `datatable` (14) + `tenant-isolation` (4) = 18/18.

## Fallos restantes

Ninguno. Los 22 fallos del baseline (incluidos los timeouts espurios de hooks)
quedaron resueltos por las causas raíz #1–#12. Las deudas de otras features
(003/005) que estaban solo documentadas ahora tienen fix con test verde.
