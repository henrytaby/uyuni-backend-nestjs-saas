-- Enforce append-only semantics at the database level so even a superuser
-- (which bypasses REVOKE) cannot UPDATE or DELETE audit records.
-- The only UPDATE allowed is an FK-driven ON DELETE SET NULL that nulls the
-- actor/user/tenant FK columns while leaving every immutable column intact.
CREATE OR REPLACE FUNCTION prevent_audit_table_mutation()
RETURNS TRIGGER AS $$
DECLARE
  allowed_fk_update BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% is append-only: DELETE is not allowed', TG_TABLE_NAME;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'access_logs' THEN
      allowed_fk_update :=
        (to_jsonb(NEW) - 'user_id' - 'tenant_id') =
        (to_jsonb(OLD) - 'user_id' - 'tenant_id')
        AND (NEW.user_id IS NULL OR NEW.user_id = OLD.user_id)
        AND (NEW.tenant_id IS NULL OR NEW.tenant_id = OLD.tenant_id);
    ELSIF TG_TABLE_NAME = 'change_records' THEN
      allowed_fk_update :=
        (to_jsonb(NEW) - 'actor_id' - 'tenant_id') =
        (to_jsonb(OLD) - 'actor_id' - 'tenant_id')
        AND (NEW.actor_id IS NULL OR NEW.actor_id = OLD.actor_id)
        AND (NEW.tenant_id IS NULL OR NEW.tenant_id = OLD.tenant_id);
    END IF;

    IF allowed_fk_update THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION '% is append-only: UPDATE is not allowed', TG_TABLE_NAME;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS access_logs_append_only ON "access_logs";
CREATE TRIGGER access_logs_append_only
  BEFORE UPDATE OR DELETE ON "access_logs"
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_table_mutation();

DROP TRIGGER IF EXISTS change_records_append_only ON "change_records";
CREATE TRIGGER change_records_append_only
  BEFORE UPDATE OR DELETE ON "change_records"
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_table_mutation();
