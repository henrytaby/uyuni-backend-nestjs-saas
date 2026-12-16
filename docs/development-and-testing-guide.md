# Guía de Desarrollo, Pruebas y Despliegue Local

Documento de referencia para levantar el backend, sembrar datos, ejecutar la
batería de tests (unit + e2e) contra una base de datos de prueba aislada y medir
performance. Aplica al estado actual del repo (`NestJS 11 + Prisma 7 + PostgreSQL`).

> Convención de BD: la BD de desarrollo es **`uyuni`**. **Nunca** se usa para los
> e2e ni para los benchmarks: los e2e crean y destruyen su propia BD/rol, y la
> performance usa **`uyuni_perf`**.

---

## 1. Prerrequisitos

- Node.js 20+ (verificado con v22).
- PostgreSQL accesible (verificado con 14.25 en `localhost:5432`).
- `psql` en el PATH (el harness e2e lo usa para crear/borrar BD y roles).
- npm.
- **No se requiere Docker**: el harness e2e soporta PostgreSQL externo.

---

## 2. Variables de entorno

El proyecto lee `.env` (vía `ConfigModule` y `prisma.config.ts`). Ejemplo mínimo:

| Variable | Requerida | Ejemplo |
|---|---|---|
| `DATABASE_URL` | sí | `postgresql://postgres:postgres@localhost:5432/uyuni` |
| `CORS_ORIGINS` | sí | `http://localhost:4200` |
| `JWT_SECRET` | sí | un secreto local |
| `PORT` | no | `3000` |
| `NODE_ENV` | no | `development` |
| `RATE_LIMIT_TTL` / `RATE_LIMIT_LIMIT` | no | `60` / `100` |

`.env.test` (usado por los e2e) define `NODE_ENV=test`, una `DATABASE_URL` de
referencia y `RATE_LIMIT_LIMIT=5` **a propósito** para poder probar el 429.

---

## 3. Puesta en marcha (dev)

```bash
npm install

# 1) Aplicar migraciones a la BD dev (no destructivo)
npx prisma migrate deploy

# 2) Sembrar datos de prueba (idempotente): planes Free/Pro + platform admin + roles
npx ts-node --compiler-options '{"module":"CommonJS"}' -r dotenv/config prisma/seed.ts

# 3) (opcional) roles/permisos RBAC del sistema
npx ts-node --compiler-options '{"module":"CommonJS"}' -r dotenv/config prisma/seed-rbac.ts

# 4) Arrancar
npm run start:dev
```

- API: `http://localhost:3000`
- Swagger UI: `http://localhost:3000/api/docs` (botón **Authorize** → Bearer)
- OpenAPI JSON: `http://localhost:3000/api/docs-json`
- Health: `GET /health/live`, `GET /health/ready`

Credenciales sembradas: **`platform-admin@uyuni.dev` / `Admin123!`** (platform admin).

Producción/local compilado:

```bash
npm run build
npm run start:prod      # node dist/main
```

---

## 4. Probar la API (login + endpoints `/tenancy/*`)

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"platform-admin@uyuni.dev","password":"Admin123!"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).accessToken')

# Listados: desde spec 006 devuelven { data, meta }
curl -s "http://localhost:3000/tenancy/plans?page=1&pageSize=10"        -H "Authorization: Bearer $TOKEN"
curl -s "http://localhost:3000/tenancy/tenants?page=1&pageSize=10"      -H "Authorization: Bearer $TOKEN"
curl -s "http://localhost:3000/tenancy/users?page=1&pageSize=10"        -H "Authorization: Bearer $TOKEN"
curl -s "http://localhost:3000/tenancy/tenant-users?page=1&pageSize=10" -H "Authorization: Bearer $TOKEN"

# Búsqueda / orden / filtros (DataTable)
curl -s "http://localhost:3000/tenancy/plans?searchTerm=pro&sortField=tierLevel&sortOrder=asc" -H "Authorization: Bearer $TOKEN"
curl -s "http://localhost:3000/tenancy/tenants?filters=%7B%22paymentState%22%3A%7B%22equals%22%3A%22ACTIVO%22%7D%7D" -H "Authorization: Bearer $TOKEN"
```

Respuesta esperada:

```json
{
  "data": [ /* items */ ],
  "meta": { "total": 2, "page": 1, "pageSize": 10, "totalPages": 1, "hasNextPage": false, "hasPreviousPage": false }
}
```

Parámetros `DataTableRequestDto`: `page`, `pageSize` (cap 100), `sortField`,
`sortOrder`, `sort` (JSON multi-columna), `searchTerm`, `filters` (JSON) e
`includeDeleted` (se elimina salvo `@AllowIncludeDeleted()` + `audit:READ`).

---

## 5. Tests

### 5.1 Gates (siempre antes de commitear)

```bash
npx tsc --noEmit && npm run build && npm run lint && npm test
```

- `npm test`: unit tests (Jest, `rootDir: src`).
- `npm run lint`: ESLint (`--fix`) + reglas de imports con alias/`@/*` sin `.js`.

### 5.2 Base de datos de test (e2e aislada)

Los e2e usan `test/e2e/test-container.helper.ts`:

- **Sin Docker (recomendado aquí):** `E2E_USE_EXTERNAL_PG=1`. Toma host/credenciales
  de `DATABASE_URL` (de `.env.test`) o de `E2E_ADMIN_DATABASE_URL`, crea una BD
  **`uyuni_e2e_<sufijo>`** y un rol **`app_user_<sufijo>`** (no superusuario, para
  que RLS se aplique de verdad), aplica migraciones, y **los borra en teardown**.
  Nunca toca `uyuni`.
- **Con Docker (opcional):** sin `E2E_USE_EXTERNAL_PG`, levanta un contenedor
  `postgres:16-alpine` con Testcontainers.

> El rol de la app es no-superusuario: las lecturas tenant-scoped sin
> `SET LOCAL app.tenant_id` devuelven 0 filas (eso valida la RLS). El seed de
> setup usa el cliente `adminPrisma` (superusuario) para crear datos.

### 5.3 Comandos e2e

```bash
# Feature 006 (genérico + aislamiento tenant)
E2E_USE_EXTERNAL_PG=1 npx jest --config ./test/jest-e2e.json datatable tenant-isolation --runInBand

# Una suite concreta
E2E_USE_EXTERNAL_PG=1 npx jest --config ./test/jest-e2e.json e2e/tenancy-crud.e2e-spec --runInBand

# Suite completa (estado global)
E2E_USE_EXTERNAL_PG=1 npx jest --config ./test/jest-e2e.json --runInBand
```

Estado global actual: **9 suites OK**; **7 suites (16 tests) fallan** por deuda
preexistente de otras features. El detalle y la causa raíz de cada una está en
`specs/006-generic-repository-datatables/e2e-triage.md`.

Limpieza manual si un run se aborta y deja BDs/roles:

```bash
for db in $(PGPASSWORD=postgres psql -h localhost -U postgres -tAc \
  "SELECT datname FROM pg_database WHERE datname LIKE 'uyuni_e2e_%';"); do
  PGPASSWORD=postgres psql -h localhost -U postgres -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE);"
done
for role in $(PGPASSWORD=postgres psql -h localhost -U postgres -tAc \
  "SELECT rolname FROM pg_roles WHERE rolname LIKE 'app_user_%';"); do
  PGPASSWORD=postgres psql -h localhost -U postgres -c "DROP ROLE IF EXISTS \"$role\";"
done
```

---

## 6. Baseline de performance (100K)

Se usa una BD dedicada `uyuni_perf` (nunca `uyuni`):

```bash
PGPASSWORD=postgres psql -h localhost -U postgres -c "CREATE DATABASE uyuni_perf;"
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
  npx prisma migrate deploy --schema prisma/schema.prisma

# Genera 100K tenant_users y 100K users; imprime el tenantId
NODE_ENV=test DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
  PERF_SEED_COUNT=100000 npx ts-node --transpile-only -r tsconfig-paths/register prisma/performance-seed.ts

# Mide paginación y búsqueda a través del repositorio real (PrismaService + contexto tenant)
NODE_ENV=test DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
  PERF_TENANT_ID=<tenantId impreso arriba> PERF_ITERATIONS=20 \
  npx ts-node --transpile-only -r tsconfig-paths/register prisma/performance-benchmark.ts
```

Umbrales: NFR-001 paging p95 < 500 ms; NFR-002 búsqueda p95 < 1 s. Resultados
históricos en `specs/006-generic-repository-datatables/perf-results.md`.

Verificar el índice trigram:

```bash
PGPASSWORD=postgres psql -h localhost -U postgres -d uyuni_perf \
  -c "EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM tenant_users WHERE role ILIKE '%admin%';"
# Debe mostrar: Bitmap Index Scan on tenant_users_role_trgm_idx
```

---

## 7. Migraciones e índices (spec 006)

- Migración: `prisma/migrations/20261216000000_006_search_trigram_indexes/`.
  Crea `pg_trgm`, índices GIN trigram de búsqueda e índices B-tree de paginación
  (`tenant_users(tenant_id,is_active,created_at)`, `users/tenants(is_active,created_at)`,
  `plans(is_active,tier_level)`).
- **Entornos frescos/pequeños** (< 50K filas por tabla): `npx prisma migrate deploy`
  crea todo dentro de la migración.
- **Entornos poblados** (> 50K filas): la migración **falla rápido** para no tomar
  bloqueos de escritura. Crear los índices concurrentemente y marcarla aplicada:

  ```bash
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/scripts/create-search-indexes-concurrently.sql
  npx prisma migrate resolve --applied 20261216000000_006_search_trigram_indexes
  ```

- Prerrequisito: `pg_trgm` debe poder crearse (rol con privilegio) o estar
  preinstalado. La migración falla con mensaje claro si falta.

---

## 8. Troubleshooting

| Síntoma | Causa / Solución |
|---|---|
| `prisma migrate status` marca la 006 pendiente | Ejecutar `npx prisma migrate deploy` (o `migrate dev` en local). |
| e2e se cuelga/timeout en `setupTestDb` | Un run abortado dejó BD/rol; correr la limpieza de §5.3 y reintentar. Evitar lanzar e2e en paralelo con otros procesos pesados de Prisma. |
| 429 en tests | `.env.test` fija `RATE_LIMIT_LIMIT=5` (intencional). Los flujos con >5 hit a la misma ruta lo disparan. |
| 401/403 en `/tenancy/tenant-users` | Requiere platform admin o RBAC (`tenancy:READ/CREATE`); `TenantGuard` exige membresía activa. |
| Login devuelve `tenants: []` | Bajo RLS el listado de membresías sin contexto tenant es 0; es una limitación conocida (ver triage, feature 003). |
| Seed falla por `DATABASE_URL` no definida | Usar `-r dotenv/config` o exportar `DATABASE_URL` en la línea de comandos. |

---

## 9. Referencias

- `specs/006-generic-repository-datatables/quickstart.md` — escenarios de validación.
- `specs/006-generic-repository-datatables/perf-results.md` — baseline 100K.
- `specs/006-generic-repository-datatables/e2e-triage.md` — fallos e2e de otras features.
- `docs/tenancy.md` — arquitectura de aislamiento multi-tenant.
