# Tasks: Generic Repository & DataTables

**Input**: Design documents from `/specs/006-generic-repository-datatables/`

**Prerequisites**: plan.md (required), spec.md (required for user stories), research.md, data-model.md, contracts/

**Tests**: MVP approach requires unit and anti-leakage tests during Phase 4. Refactoring and performance tests are in the Polish phase.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3, US4)
- Exact file paths are included in descriptions.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization and basic structure

Since this is an infrastructure feature in an existing project, setup is minimal.

- [X] T001 Create common repository directory structure (`src/common/repository/`)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core infrastructure that MUST be complete before ANY user story can be implemented

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [X] T002 [P] Create `RepositoryConfig`, `FilterCondition`, `SortItem` interfaces in `src/common/repository/repository-config.interface.ts`
- [X] T003 [P] Create `DataTableRequestDto` in `src/common/dto/datatable-request.dto.ts` (with class-validator decorators, @ApiPropertyOptional, and @MaxLength(2000) on JSON strings to prevent DoS. NOTE: NO `@Max(100)` on `pageSize` — the cap is enforced in the repository per FR-008)
- [X] T004 [P] Create `DataTableResponseDto` and `DataTableMetaDto` in `src/common/dto/datatable-response.dto.ts` (with @ApiProperty)
- [X] T005 Create abstract `TenantScopedRepository<TEntity>` base structure in `src/common/repository/tenant-scoped.repository.ts`, including a minimal `buildWhere(dto)` that returns an empty/foundational where clause (to be extended in Phase 5/6)

**Checkpoint**: Foundation ready - user story implementation can now begin.

---

## Phase 3: User Story 1 - Paginated & Sorted Data Listing (Priority: P1) 🎯 MVP

**Goal**: A generic repository that handles pagination and sorting automatically based on standardized DTOs.

**Independent Test**: Can instantiate a concrete test repository and call `findAll` with page, pageSize, sortField, and sortOrder to get a properly formatted `DataTableResponseDto`.

### Implementation for User Story 1

- [X] T006 [P] [US1] Implement `normalizePagination()` method in `src/common/repository/tenant-scoped.repository.ts` to handle defaults and maximums (`Math.min(dto.pageSize, config.maxPageSize ?? 100)` — cap, not rejection)
- [X] T007 [P] [US1] Implement `validateFieldAllowed()` helper in `src/common/repository/tenant-scoped.repository.ts`
- [X] T008 [US1] Implement `buildOrderBy()` method in `src/common/repository/tenant-scoped.repository.ts` handling the `sort` JSON string (with field deduplication) or the `sortField`/`sortOrder` fallback with validation
- [X] T009 [US1] Implement `formatResponse()` method in `src/common/repository/tenant-scoped.repository.ts` to calculate totalPages, hasNextPage, hasPreviousPage
- [X] T010 [US1] Implement `findAll()` main method in `src/common/repository/tenant-scoped.repository.ts` using `Promise.all([findMany, count])` with pagination, sorting, calling `buildWhere()`, and merging `config.includes` to eagerly load relations

**Checkpoint**: At this point, User Story 1 is functional for simple paginated and sorted queries.

---

## Phase 4: User Story 3 - Automatic Tenant Isolation & Scope Enforcement (Priority: P1)

**Goal**: Ensure the repository correctly interfaces with the existing Prisma extensions for tenant isolation and ownership scoping.

**Independent Test**: Call `findAll` and verify `tenant_id` injection happens (handled by extension) and the `includeDeleted` flag works.

### Implementation for User Story 3

- [X] T011 [US3] Register the consumer model(s) in `TENANT_SCOPED_MODELS` (`src/infrastructure/prisma/extensions/tenant-scoped-models.ts`, or via provider override `{ provide: 'TENANT_SCOPED_MODELS', useFactory: (def: ReadonlySet<string>) => new Set([...def, '<Entity>']), inject: ['DEFAULT_TENANT_SCOPED_MODELS'] }`). Use a concrete existing entity or a test fixture within 006 (e.g., `CatalogCategory` when 007 lands). Without this, FR-006, FR-007 and FR-014 fail silently → cross-tenant leak.
- [X] T011a [US3] Harden `src/infrastructure/prisma/extensions/tenant-scoped.extension.ts` to FAIL CLOSED: when an operation targets a model that has a `tenant_id` column but is NOT in `TENANT_SCOPED_MODELS`, throw (instead of the current `return query(args)` bypass). Additionally or alternatively, add a startup assertion (e.g., `PrismaService.onModuleInit` or a provider factory) verifying every tenant-scoped model is registered. This satisfies Constitution Principle I ("Fail-Closed Extensions", "not by convention").
- [X] T012 [P] [US3] Create `@AllowIncludeDeleted()` decorator in `src/common/decorators/allow-include-deleted.decorator.ts`
- [X] T013 [US3] Create `IncludeDeletedInterceptor` in `src/common/interceptors/include-deleted.interceptor.ts` to strip the parameter if the route lacks the decorator or the user lacks the `audit:read` permission
- [X] T014 [US3] Ensure `findAll()` in `src/common/repository/tenant-scoped.repository.ts` passes the `includeDeleted: true` Prisma argument (now architecturally secured), mapping `prismaArgs.includeDeleted = (dto.includeDeleted === true)`

**Checkpoint**: User Story 1 & 3 are fully operational (MVP Core), with tenant isolation fail-closed.

---

## Phase 5: User Story 2 - Global Search Across Searchable Fields (Priority: P2)

**Goal**: Implement case-insensitive global search across entity-defined searchable fields.

**Independent Test**: Call `findAll` with `searchTerm="foo"` and verify OR conditions are generated for `searchableFields`.

### Implementation for User Story 2

- [X] T015 [P] [US2] Implement `buildSearchCondition()` method in `src/common/repository/tenant-scoped.repository.ts` (using `contains` and `mode: 'insensitive'` across all `config.searchableFields`)
- [X] T016 [US2] Extend `buildWhere()` method in `src/common/repository/tenant-scoped.repository.ts` (created in T005) to incorporate the search conditions

**Checkpoint**: Paginated lists can now be globally searched.

---

## Phase 6: User Story 4 - Column-Specific Filters (Priority: P2)

**Goal**: Support specific field filtering via a JSON payload in the request.

**Independent Test**: Call `findAll` with `filters={"status":{"equals":"ACTIVE"}}` and verify the correct Prisma WHERE clause is generated.

### Implementation for User Story 4

- [X] T017 [US4] Implement `buildFilterConditions()` in `src/common/repository/tenant-scoped.repository.ts` to parse the `filters` JSON string, validate keys against `config.filterableFields`, and map operators (`equals`, `contains`, `gte`, `lte`, `in`)
- [X] T018 [US4] Extend `buildWhere()` in `src/common/repository/tenant-scoped.repository.ts` to merge search conditions (AND logic) with parsed filter conditions

**Checkpoint**: All user stories should now be independently functional. The repository is complete.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Improvements that affect multiple user stories, migration, and testing.

- [X] T019 [P] Migrate ALL existing list endpoints to the shared DTO (replacement strategy — no parallel duplication). DONE:
      - Tenancy DTOs re-export the canonical `DataTableRequestDto` from `@common/dto/datatable-request.dto` and preserve `isActive`.
      - Added shared `buildPageMeta(total, page, pageSize)` in `src/common/repository/pagination.util.ts` (reused by `TenantScopedRepository.formatResponse`).
      - `TenantsService.list`, `PlansService.list`, `UsersService.list`, `TenantUsersService.list` now return `DataTableResponseDto<T>` (`{ data, meta }`) instead of `{ data, total }`; controllers already accepted the DataTable query DTOs.
      - Contracts updated (`specs/002.../contracts/*.md`, `specs/006.../contracts/datatable-api.md`) and tenancy e2e assertions migrated to `meta.total` (plus absence of legacy `total`). `GET /tenancy/users/me/tenants` intentionally remains non-paginated.
- [X] T020 [P] Export all DTOs and classes via an index file `src/common/repository/index.ts`
- [X] T021 Write unit tests for `TenantScopedRepository` (colocated at `src/common/repository/tenant-scoped.repository.spec.ts` so the project's Jest `rootDir: src` discovers them — 21 tests covering pagination, sort, search, filters, metadata, soft-delete, includes)
- [X] T022 e2e contract test for datatables in `test/e2e/datatable.e2e-spec.ts` (9 cases; PASSED against a local PostgreSQL via the external-PG harness `E2E_USE_EXTERNAL_PG=1`).
- [X] T023 Automated anti-leakage tests in `test/e2e/tenant-isolation.e2e-spec.ts` (PASSED against local PostgreSQL). Registers/uses the `TenantUser` model already present in `TENANT_SCOPED_MODELS`; the fail-closed hardening (T011a) prevents silent bypass.
- [X] T024 [P] Ownership scoping test (`scopeFilter='ANY'` vs `'OWN'`): FOLDED into `test/e2e/tenant-isolation.e2e-spec.ts` (PASSED against local PostgreSQL).
- [X] T025 Write a database seed script (`prisma/performance-seed.ts`) capable of generating 100K tenant-scoped records (WRITTEN; run with `PERF_SEED_COUNT=100000 npx ts-node prisma/performance-seed.ts`)
- [X] T026 Run performance baselines for pagination and global search using the 100K record seed script to verify NFR-001/NFR-002. Executed against local PostgreSQL 14.25 in a dedicated `uyuni_perf` database via `prisma/performance-benchmark.ts`: pagination p50=18.50ms/p95=22.19ms (<500ms), search `admin` p50=2.02ms/p95=2.69ms (<1s), all-row search p95=52.72ms; EXPLAIN confirms `tenant_users_role_trgm_idx` Bitmap Index Scan. Details in `perf-results.md`.
- [X] T027 [P] Lint/CI rule forbidding cross-module relative imports and `.js` extensions — already present in `eslint.config.mjs` (`no-restricted-imports`) and verified to pass
- [X] T028 Run quickstart.md validation scenarios (16). Validated at repository/e2e level in `test/e2e/datatable.e2e-spec.ts` (14 tests) + `test/e2e/tenant-isolation.e2e-spec.ts` (4), covering all 16 scenarios (added S3 custom sort asc, S7 date-range filter, S13 invalid filter field 400, S14 empty results exact meta, S16 page beyond data). NOTE: HTTP-level validation of `GET /{resource}` in quickstart requires a consuming domain module (e.g. CatalogCategory in spec 007); repository-level coverage is complete. Date-only `gte`/`lte` strings from the quickstart example are now normalized for DateTime fields in `TenantScopedRepository`.

---

## Implementation Notes (2026-12-15)

- **Verified green**: `npm run build` ✅, `npm run lint` ✅, `npm test` (unit) ✅ 36/36.
- **Fail-closed isolation (T011a)**: `tenant-scoped.extension.ts` now derives the set of models that carry a `tenant_id` column from `Prisma.dmmf` and throws `InternalServerErrorException` when such a model is neither registered in `TENANT_SCOPED_MODELS` nor explicitly exempted (`NULLABLE_TENANT_MODELS`: `Role`, `AccessLog`, `ChangeRecord`, which allow a NULL tenant).
- **DTO consolidation (T019)**: `src/modules/tenancy/dto/plan.dto.ts` re-exports `DataTableRequestDto` from `@common/dto/datatable-request.dto`; `isActive` retained on the tenancy-specific query DTOs to preserve behavior.
- **Environment blockers (historical, superseded)**: an earlier session lacked Docker, so e2e/performance/quickstart were not executed at that time. The external-PostgreSQL harness (`E2E_USE_EXTERNAL_PG=1`, no Docker) now runs the whole suite green — see `e2e-triage.md` (17/17 suites, 97/97 tests) and `perf-results.md`.
- **Unit-test location**: placed under `src/` (project `jest.rootDir` is `src`) rather than `test/unit/...` so `npm test` actually discovers them.

---

## Review Remediation (2026-12-16)

Applied fixes from the code review (cambios sin commitear). All three gates green:
`npm run build` ✅, `npm run lint` ✅, `npm test` ✅ 40/40.

- **CRITICAL — pageSize DoS on `/tenancy/*`**: added `src/common/repository/pagination.util.ts` (`clampPageSize`, `clampPage`, constants) and applied it in `tenants.service.ts`, `users.service.ts`, `tenant-users.service.ts`, `plans.service.ts` so the legacy (non-repository) lists cap `take` at 100 instead of accepting an unbounded value.
- **CRITICAL — `IncludeDeletedInterceptor` inert**: registered as a global `APP_INTERCEPTOR` in `src/app.module.ts` so FR-014 is actually enforced (strips `includeDeleted` unless `@AllowIncludeDeleted()` + `audit:READ`).
- **WARNING — count/findMany consistency**: `TenantScopedRepository.findAll` runs `findMany` + `count` inside a single tenant transaction when `config.model` and a `TenantContextService` are provided (reuses `runInTenantTx`); falls back to the plain delegate otherwise.
- **WARNING — sort cap vs dedup**: `parseSort` now deduplicates fields before enforcing `MAX_SORT_COLUMNS`.
- **WARNING — filter value shapes**: `mapFilterCondition` validates value types (`in`→array, `contains`→string, scalars otherwise) so malformed input yields 400 not 500.
- **WARNING — `config.defaultPageSize` unreachable**: removed from `RepositoryConfig`; pagination now uses the shared clamp helper.
- **SUGGESTION — search index**: documented the `pg_trgm` GIN index requirement on searchable columns in `buildSearchCondition`.
- **SUGGESTION — `isActive` validation**: added `@Transform` + `@IsBoolean` to `TenantQueryDto`, `UserQueryDto`, `TenantUserQueryDto`.
- **SUGGESTION — seed safety**: `prisma/performance-seed.ts` refuses to run with `NODE_ENV=production` and pages the user read instead of loading all ids.
- **SUGGESTION — dead code**: removed the unused `FilterCondition` interface; the public barrel `src/common/repository/index.ts` is now consumed (re-exports `pagination.util`, imported by the unit spec and services).

### Second review pass (2026-12-16)

- **CRITICAL — `IncludeDeletedInterceptor` inert**: Express 5 exposes `req.query` as a re-parsing getter that returns a new object per access, so `delete query.includeDeleted` was a no-op. The interceptor now rebuilds and shadows `request.query` via `Object.defineProperty` so the strip actually reaches the pipes/handlers (FR-014). Covered by `src/common/interceptors/include-deleted.interceptor.spec.ts`.
- **WARNING — boolean coercion inverted**: with `enableImplicitConversion`, `@Transform(({ value }) => ...)` received an already-coerced boolean (`'false'` → `true`). Introduced `BooleanQueryParam()` (`src/common/decorators/boolean-query-param.decorator.ts`) reading the raw `obj[key]`, and applied it to `includeDeleted` and the three `isActive` DTO fields. Verified: `'false'`→`false`, `'0'`→`false`.
- **SUGGESTION — duplicated coercion**: the new shared `BooleanQueryParam()` decorator removes the four duplicated transform declarations.
- **SUGGESTION — unindexed search**: added migration `prisma/migrations/20261216000000_006_search_trigram_indexes` enabling `pg_trgm` and GIN trigram indexes for the searchable columns (tenants name/slug, users email/first_name/last_name, plans name, tenant_users role).
- **SUGGESTION — `@AllowIncludeDeleted` unused**: kept as the FR-014 opt-in contract and now exercised (both branches) by the interceptor unit test.

Gates after second pass: `npm run build` ✅, `npm run lint` ✅, `npm test` ✅ 45/45.

### E2E run against local PostgreSQL (2026-12-16)

The e2e harness `test/e2e/test-container.helper.ts` now supports an existing PostgreSQL instance (no Docker): set `E2E_USE_EXTERNAL_PG=1` (uses `DATABASE_URL` host/creds) or `E2E_ADMIN_DATABASE_URL`. It provisions a uniquely named database + non-superuser role, applies migrations, grants DML, and drops them on teardown — the developer's own databases are never touched. `PrismaService` now prefers the live `process.env.DATABASE_URL` at construction (identical in production) so the app under test binds to the isolated DB.

- Feature 006 e2e (T022–T024): **13/13 passed** (`datatable` 9 + `tenant-isolation` 4).
- Full `test:e2e` suite against local PG: 5 suites pass; 11 suites (54 tests) fail in *other* features (audit CDC/redaction, tenancy-crud, auth, foundation, guard coverage) that had never been executed (previously Docker-gated). Those are tracked separately and are out of scope for 006.

### Pendientes D + A + B + C (2026-12-16)

- **D — Triaje e2e de otras features**: ver `e2e-triage.md`. Se corrigieron las 4 suites de tenancy/contexto (`tenancy-crud`, `tenancy-anti-leakage`, `tenancy-membership-revocation`, `context-propagation` — todas verdes) mediante harness de JWT de test (`test-auth-bridge.ts`), helper RBAC (`test-rbac.helper.ts`) y bugfixes puntuales (resolución de permisos y `switchTenantContext` con `findFirst`; SQL de `TenantUsersService.create`). Quedan **7 suites / 16 tests** documentados como deuda preexistente de otras features (auth RLS, throttle `.env.test`, CDC/append-only/access-log de feature 005, Express 5). No se requiere PG16.
- **A — T026**: baseline de performance 100K ejecutado y documentado en `perf-results.md`. NFR-001 y NFR-002 en verde.
- **B — T028**: escenarios de quickstart completados a nivel repositorio (18/18 e2e en `datatable` + `tenant-isolation`).
- **C — T019**: `/tenancy/*` migrado a `{ data, meta }`; contratos y e2e adaptados. Feature+tenancy e2e 60/60.
- **Estado global e2e**: 9 suites OK / 7 fallan (16 tests, deuda documentada). Gates: `tsc --noEmit`, `build`, `lint`, `test` 45/45 en verde.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies - can start immediately
- **Foundational (Phase 2)**: Depends on Setup completion - BLOCKS all user stories
- **User Stories (Phase 3+)**: All depend on Foundational phase completion
  - Proceed in priority order: P1 (US1, US3) → P2 (US2, US4)
- **Polish (Final Phase)**: Depends on all user stories being complete

### User Story Dependencies

- **US1 (P1)**: Can start after Foundational
- **US3 (P1)**: Can start after US1 or concurrently with US1. **Note:** T011 (model registration) and T011a (fail-closed hardening) are strict prerequisites for T023 (anti-leakage tests).
- **US2 (P2)**: Depends on US1 (requires base query structure; `buildWhere` base created in T005)
- **US4 (P2)**: Depends on US1 and US2 (merges into `buildWhere`)

### Parallel Opportunities

- All Foundational DTOs and interfaces marked [P] can run in parallel (T002, T003, T004)
- Helpers like `normalizePagination` and `validateFieldAllowed` can be built concurrently
- Refactoring existing queries (T019), the lint rule (T027) and the ownership test (T024) can be done in parallel with testing

---

## Implementation Strategy

### MVP First (User Story 1 & 3 Only)

1. Complete Phase 1: Setup
2. Complete Phase 2: Foundational (CRITICAL)
3. Complete Phase 3: User Story 1
4. Complete Phase 4: User Story 3 (including fail-closed hardening T011a)
5. **STOP and VALIDATE**: Write and execute unit tests (T021) and anti-leakage tests (T023) to prove MVP functionality before proceeding. Do not wait for Phase 7.

### Incremental Delivery (TDD Approach)

1. Complete MVP (US1 + US3) + Tests → Foundation ready, secure, and functional
2. Add User Story 2 (Search) → Write test → Verify
3. Add User Story 4 (Filters) → Write test → Verify
4. Execute remaining Polish phase tasks (T019, T020, T022, T024, T025, T026, T027, T028) for refactoring, e2e, and performance baselines.
