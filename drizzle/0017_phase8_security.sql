-- Phase 8 security review (2026-11-29). Enforced in the database so a missed check in a screen can
-- never undo it (CLAUDE.md rule 3).
--
-- 1. The owner's and company managers' accounts are protected. Only the owner may reset their password
--    or two-step sign-in, end their access or change their email, and only the owner may give or
--    remove the company manager role (the owner role already was owner-only). A person acting on
--    their own account is not affected, nor is the sign-in library itself (it acts with no person
--    set), nor the owner's scripts.
-- 2. Someone who is given a role that needs two-step sign-in loses their quick-PIN sign-ins on shared
--    phones at once.
-- 3. PIN fingerprints (pin_hash) are kept out of the audit log, and removed from rows written before.

-- Does this account hold owner or company manager (organization-wide), whatever its end date?
CREATE OR REPLACE FUNCTION app_is_protected_account(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_branch_role r
    WHERE r.user_id = p_user AND r.branch_id IS NULL AND r.role IN ('owner', 'company_manager')
  )
$$;
--> statement-breakpoint

-- Refuses when a signed-in person other than the owner changes another protected account.
CREATE OR REPLACE FUNCTION app_guard_protected_account(p_target uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_actor uuid := app_current_user_id();
BEGIN
  IF v_actor IS NULL OR p_target IS NULL OR p_target = v_actor THEN
    RETURN;
  END IF;
  IF app_is_protected_account(p_target) AND NOT app_is_owner() THEN
    RAISE EXCEPTION 'only the owner may change this account' USING ERRCODE = '42501';
  END IF;
END
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_guard_auth_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM app_guard_protected_account(CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS guard_protected ON auth_account;
--> statement-breakpoint
CREATE TRIGGER guard_protected BEFORE UPDATE OR DELETE ON auth_account
  FOR EACH ROW EXECUTE FUNCTION app_guard_auth_row();
--> statement-breakpoint
DROP TRIGGER IF EXISTS guard_protected ON auth_two_factor;
--> statement-breakpoint
CREATE TRIGGER guard_protected BEFORE INSERT OR UPDATE OR DELETE ON auth_two_factor
  FOR EACH ROW EXECUTE FUNCTION app_guard_auth_row();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_guard_app_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email
     OR NEW.end_date IS DISTINCT FROM OLD.end_date
     OR NEW.mfa_enabled IS DISTINCT FROM OLD.mfa_enabled
     OR NEW.credentials_reset_at IS DISTINCT FROM OLD.credentials_reset_at THEN
    PERFORM app_guard_protected_account(OLD.id);
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS guard_protected ON app_user;
--> statement-breakpoint
CREATE TRIGGER guard_protected BEFORE UPDATE ON app_user
  FOR EACH ROW EXECUTE FUNCTION app_guard_app_user();
--> statement-breakpoint

-- Company manager grants: owner only, like the owner role.
DROP POLICY IF EXISTS user_branch_role_insert ON user_branch_role;
--> statement-breakpoint
CREATE POLICY user_branch_role_insert ON user_branch_role FOR INSERT TO yanmu_app
  WITH CHECK (app_is_org_admin() AND user_id <> app_current_user_id()
    AND (role NOT IN ('owner', 'company_manager') OR app_is_owner())
    AND (NOT app_is_protected_account(user_id) OR app_is_owner()));
--> statement-breakpoint
DROP POLICY IF EXISTS user_branch_role_delete ON user_branch_role;
--> statement-breakpoint
CREATE POLICY user_branch_role_delete ON user_branch_role FOR DELETE TO yanmu_app
  USING (app_is_org_admin() AND user_id <> app_current_user_id()
    AND (role NOT IN ('owner', 'company_manager') OR app_is_owner())
    AND (NOT app_is_protected_account(user_id) OR app_is_owner()));
--> statement-breakpoint

-- A role that needs two-step sign-in ends the person's quick-PIN sign-ins (spec §14).
CREATE OR REPLACE FUNCTION app_revoke_pins_on_privileged_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.role IN ('owner', 'company_manager', 'accountant', 'hr') THEN
    UPDATE device_login SET revoked_at = now() WHERE user_id = NEW.user_id AND revoked_at IS NULL;
    UPDATE app_user SET pin_hash = NULL WHERE id = NEW.user_id AND pin_hash IS NOT NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS revoke_pins ON user_branch_role;
--> statement-breakpoint
CREATE TRIGGER revoke_pins AFTER INSERT ON user_branch_role
  FOR EACH ROW EXECUTE FUNCTION app_revoke_pins_on_privileged_role();
--> statement-breakpoint

-- Used by the PIN sign-in, which runs before anyone is signed in (so row security shows no roles).
CREATE OR REPLACE FUNCTION app_user_requires_mfa(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_branch_role r
    WHERE r.user_id = p_user AND r.role IN ('owner', 'company_manager', 'accountant', 'hr')
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_requires_mfa(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_requires_mfa(uuid) TO yanmu_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_is_protected_account(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_is_protected_account(uuid) TO yanmu_app;
--> statement-breakpoint

-- PIN fingerprints never enter the audit log.
CREATE OR REPLACE FUNCTION audit_redact(p_table text, p_row jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_row IS NULL THEN NULL
    WHEN p_table = 'attachment' THEN p_row - 'data'
    WHEN p_table = 'app_user' THEN p_row
      || jsonb_build_object('pin_hash', CASE WHEN p_row ->> 'pin_hash' IS NULL THEN NULL ELSE 'set' END)
    WHEN p_table = 'student_medical' THEN p_row
      || jsonb_build_object(
        'allergies', CASE WHEN p_row ->> 'allergies' IS NULL THEN NULL ELSE md5(p_row ->> 'allergies') END,
        'conditions', CASE WHEN p_row ->> 'conditions' IS NULL THEN NULL ELSE md5(p_row ->> 'conditions') END,
        'medications', CASE WHEN p_row ->> 'medications' IS NULL THEN NULL ELSE md5(p_row ->> 'medications') END,
        'doctor_contact', CASE WHEN p_row ->> 'doctor_contact' IS NULL THEN NULL ELSE md5(p_row ->> 'doctor_contact') END)
    ELSE p_row
  END
$$;
--> statement-breakpoint

-- Rows written before this change: the fingerprint becomes "set" (the fact that a PIN was set or
-- removed stays visible; the hash that could be cracked does not).
UPDATE audit_event
SET before = CASE WHEN before ? 'pin_hash' THEN audit_redact('app_user', before) ELSE before END,
    after = CASE WHEN after ? 'pin_hash' THEN audit_redact('app_user', after) ELSE after END
WHERE table_name = 'app_user' AND (before ? 'pin_hash' OR after ? 'pin_hash');
