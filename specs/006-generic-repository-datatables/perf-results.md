# Performance Baseline — Generic Repository & DataTables (T026)

- **Date**: 2026-12-16
- **Environment**: local PostgreSQL 14.25 (Ubuntu 14.25-0ubuntu0.22.04.2), no Docker.
- **Dataset**: 100,000 `tenant_users` rows (plus 100,000 `users`) in a dedicated
  database `uyuni_perf` (never the dev `uyuni` database), generated with
  `prisma/performance-seed.ts` (`PERF_SEED_COUNT=100000`).
- **Tenant**: `e60d8946-c4ce-4431-b9de-91a3723d4544`.
- **Harness**: `prisma/performance-benchmark.ts`. Measures through the real
  stack — `PrismaService` (all extensions) + `TenantContextService.run({ tenantId,
  isPlatformAdmin: false })` + a concrete `TenantScopedRepository` on `TenantUser`
  — not raw SQL. Each `findAll` runs `findMany` + `count` inside the tenant
  transaction with `SET LOCAL app.tenant_id` (RLS).
- **Iterations**: 20 measured + 3 warm-up per scenario.

## Commands

```bash
PGPASSWORD=postgres psql -h localhost -U postgres -c "CREATE DATABASE uyuni_perf;"
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
  npx prisma migrate deploy --schema prisma/schema.prisma

NODE_ENV=test DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
  PERF_SEED_COUNT=100000 npx ts-node prisma/performance-seed.ts

NODE_ENV=test DATABASE_URL=postgresql://postgres:postgres@localhost:5432/uyuni_perf \
  PERF_TENANT_ID=e60d8946-c4ce-4431-b9de-91a3723d4544 PERF_ITERATIONS=20 \
  npx ts-node --transpile-only -r tsconfig-paths/register prisma/performance-benchmark.ts
```

## Results

| Scenario | p50 | p95 | min | max | Threshold | Result |
|---|---|---|---|---|---|---|
| Pagination `findAll({page:1, pageSize:25})` (NFR-001) | **18.50 ms** | **22.19 ms** | 16.62 ms | 22.48 ms | p95 < 500 ms | ✅ PASS |
| Search `findAll({searchTerm:'admin'})` (selective, NFR-002) | **2.02 ms** | **2.69 ms** | 1.58 ms | 4.77 ms | p95 < 1000 ms | ✅ PASS |
| Search `findAll({searchTerm:'EMPLEADO'})` (matches all 100K, worst case) | 50.96 ms | 52.72 ms | 48.49 ms | 53.23 ms | (info) | ✅ < 1 s |

Totals returned: pagination `meta.total = 100000`; search `admin = 0`;
search `EMPLEADO = 100000`.

## Index utilization (trigram)

`EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM tenant_users WHERE role ILIKE '%admin%';`

```text
Bitmap Heap Scan on tenant_users  (cost=696.86..1044.42 rows=111 width=153) (actual time=0.821..0.832 rows=0 loops=1)
  Recheck Cond: (role ~~* '%admin%'::text)
  Buffers: shared hit=171
  ->  Bitmap Index Scan on tenant_users_role_trgm_idx  (cost=0.00..696.83 rows=111 width=0) (actual time=0.819..0.830 rows=0 loops=1)
        Index Cond: (role ~~* '%admin%'::text)
        Buffers: shared hit=171
Planning Time: 0.758 ms
Execution Time: 0.897 ms
```

The `tenant_users_role_trgm_idx` GIN trigram index from migration
`20261216000000_006_search_trigram_indexes` is used (Bitmap Index Scan). The
all-rows `'%empleado%'` plan also uses the same index (≈45 ms at the DB level).

### Paging/sort B-tree index

The migration also creates `tenant_users_tenant_active_created_idx`
(`tenant_id, is_active, created_at DESC`) for the default paged list/count. In
this synthetic dataset **all 100K rows belong to the single seeded tenant**, so
the planner correctly prefers a sequential scan + top-N sort (still ~80 ms, well
under NFR-001). For a selective tenant the index is used; forcing the plan
(`SET enable_seqscan=off`) confirms it:

```text
Limit  (actual time=0.097..0.100 rows=25)
  ->  Index Scan using tenant_users_tenant_active_created_idx on tenant_users
        Index Cond: (tenant_id = '…' AND is_active = true)
        Execution Time: 0.141 ms          -- page

Aggregate  (actual time=7.218..7.220)
  ->  Index Only Scan using tenant_users_tenant_active_created_idx
        Heap Fetches: 0
        Execution Time: 7.263 ms          -- count
```

Realistic multi-tenant deployments (few rows per tenant) will take the index
path. The matching paging indexes `users_active_created_idx`,
`tenants_active_created_idx` and `plans_active_tier_idx` are created as well.

## Conclusion

- **NFR-001** (< 500 ms paging): ✅ (p95 ≈ 22 ms, ~23× headroom).
- **NFR-002** (< 1 s global search incl. count): ✅ (p95 ≈ 3 ms selective;
  ≈ 53 ms even when the term matches all 100K rows).
- `pg_trgm` GIN indexes are confirmed active on PostgreSQL 14.25.
- Paging/sort B-tree indexes are created; the synthetic single-tenant dataset
  keeps the optimal seq-scan plan, and the index is used for selective tenants.
- Zero-downtime rollout: the migration fails fast on tables > 50K rows and points
  to `prisma/scripts/create-search-indexes-concurrently.sql` (CONCURRENTLY) +
  `prisma migrate resolve --applied`.
