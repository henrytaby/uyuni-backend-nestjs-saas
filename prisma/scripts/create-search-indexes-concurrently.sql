-- Out-of-band, zero-downtime creation of the feature-006 search + paging
-- indexes. Run this on a populated database BEFORE marking the Prisma migration
-- `20261216000000_006_search_trigram_indexes` as applied:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f prisma/scripts/create-search-indexes-concurrently.sql
--   npx prisma migrate resolve --applied 20261216000000_006_search_trigram_indexes
--
-- Why: Prisma runs each migration inside a transaction, and `CREATE INDEX
-- CONCURRENTLY` cannot run inside a transaction. This script is meant to be run
-- directly with psql (each statement auto-commits), so it builds indexes without
-- taking the SHARE lock that blocks writes.
--
-- Requires a role allowed to create the extension and read the tables. All
-- statements are idempotent.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Trigram (GIN) indexes for case-insensitive partial search (FR-005, NFR-002).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "tenant_users_role_trgm_idx"
  ON "tenant_users" USING gin ("role" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "tenants_name_trgm_idx"
  ON "tenants" USING gin ("name" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "tenants_slug_trgm_idx"
  ON "tenants" USING gin ("slug" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_email_trgm_idx"
  ON "users" USING gin ("email" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_first_name_trgm_idx"
  ON "users" USING gin ("first_name" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_last_name_trgm_idx"
  ON "users" USING gin ("last_name" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "plans_name_trgm_idx"
  ON "plans" USING gin ("name" gin_trgm_ops);

-- B-tree indexes for the default paginated/sorted list paths (NFR-001).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "tenant_users_tenant_active_created_idx"
  ON "tenant_users" ("tenant_id", "is_active", "created_at" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_active_created_idx"
  ON "users" ("is_active", "created_at" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "tenants_active_created_idx"
  ON "tenants" ("is_active", "created_at" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "plans_active_tier_idx"
  ON "plans" ("is_active", "tier_level");
