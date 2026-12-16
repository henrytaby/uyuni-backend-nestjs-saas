-- Global search (FR-005) emits `ILIKE '%term%'`, which cannot use a B-tree
-- index. Enable trigram matching so a GIN trigram index can accelerate the
-- case-insensitive partial search (NFR-001/NFR-002).
--
-- This migration runs inside Prisma's per-migration transaction and therefore
-- builds the indexes non-concurrently. Non-concurrent `CREATE INDEX` takes a
-- `SHARE` lock that blocks writes for the duration of the build, so it is only
-- safe on small/fresh tables. To avoid write downtime on a populated database,
-- this migration *fails fast* (see the row-count guard below) and instructs the
-- operator to build the indexes out-of-band with CONCURRENTLY:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f prisma/scripts/create-search-indexes-concurrently.sql
--   npx prisma migrate resolve --applied 20261216000000_006_search_trigram_indexes
--
-- Prerequisite: `pg_trgm` is required. The migration fails fast with a clear
-- error if the extension is not available, instead of aborting mid-build on an
-- opaque `gin_trgm_ops` error. Migrations should run as a role that can create
-- extensions (e.g. postgres/superuser); otherwise provision `pg_trgm`
-- out-of-band beforehand.
DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'pg_trgm could not be created due to insufficient privilege; verifying it is already installed';
  END;

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    RAISE EXCEPTION 'pg_trgm extension is required for the search indexes. Provision it first with a privileged role (CREATE EXTENSION pg_trgm;) or pre-create the indexes with prisma/scripts/create-search-indexes-concurrently.sql.';
  END IF;
END
$$;

-- Skip the blocking (non-concurrent) index builds on populated tables so a
-- deploy never silently takes write downtime. On large tables the operator must
-- use the CONCURRENTLY script above and mark this migration as applied.
DO $$
DECLARE
  tbl text;
  estimated real;
  approx_rows bigint;
  max_safe_rows bigint := 50000;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['tenant_users', 'users', 'tenants', 'plans']
  LOOP
    SELECT c.reltuples
      INTO estimated
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = tbl;

    IF estimated IS NULL OR estimated < 0 THEN
      -- Estimate unavailable (table never analyzed): fall back to an exact,
      -- non-blocking count.
      EXECUTE format('SELECT count(*) FROM %I', tbl) INTO approx_rows;
    ELSE
      approx_rows := estimated::bigint;
    END IF;

    IF approx_rows > max_safe_rows THEN
      RAISE EXCEPTION 'Table "%" has ~% rows (> %). Build the search/paging indexes concurrently with prisma/scripts/create-search-indexes-concurrently.sql, then mark this migration applied (prisma migrate resolve --applied 20261216000000_006_search_trigram_indexes).', tbl, approx_rows, max_safe_rows;
    END IF;
  END LOOP;
END
$$;

-- GIN trigram indexes for every column used by `searchableFields` across the
-- current list endpoints. These are managed via raw SQL (like the partial
-- unique indexes) because Prisma's schema does not model the `gin_trgm_ops`
-- operator class.
CREATE INDEX IF NOT EXISTS "tenant_users_role_trgm_idx"
  ON "tenant_users" USING gin ("role" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "tenants_name_trgm_idx"
  ON "tenants" USING gin ("name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "tenants_slug_trgm_idx"
  ON "tenants" USING gin ("slug" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "users_email_trgm_idx"
  ON "users" USING gin ("email" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "users_first_name_trgm_idx"
  ON "users" USING gin ("first_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "users_last_name_trgm_idx"
  ON "users" USING gin ("last_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "plans_name_trgm_idx"
  ON "plans" USING gin ("name" gin_trgm_ops);

-- B-tree indexes supporting the default paginated/sorted list paths (NFR-001):
-- filter by is_active (and tenant_id for memberships) ordered by created_at,
-- plus the matching count queries. Without these, paging/count degrade to
-- sequential scans + sort as tables grow.
CREATE INDEX IF NOT EXISTS "tenant_users_tenant_active_created_idx"
  ON "tenant_users" ("tenant_id", "is_active", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "users_active_created_idx"
  ON "users" ("is_active", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "tenants_active_created_idx"
  ON "tenants" ("is_active", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "plans_active_tier_idx"
  ON "plans" ("is_active", "tier_level");
