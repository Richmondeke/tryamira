-- ============================================================================
-- SECURITY FIX: stop customers reading each other's data
-- Paste into Supabase > SQL Editor and press Run. Safe to run more than once.
-- It changes access rules only and deletes no data.
-- ============================================================================
BEGIN;

-- ── Tenant isolation ─────────────────────────────────────────────────────
-- The first migrations created "Allow authenticated full access" policies.
-- Postgres ORs policies together, so the later per-workspace policies never
-- took effect while these existed. Remove every one of them.
CREATE OR REPLACE FUNCTION public.is_workspace_member(ws UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.workspace_members m
                 WHERE m.workspace_id = ws AND m.user_id = auth.uid());
$$;

CREATE OR REPLACE FUNCTION public.shares_workspace_with(other UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.workspace_members a
                 JOIN public.workspace_members b USING (workspace_id)
                 WHERE a.user_id = auth.uid() AND b.user_id = other);
$$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['workspaces','profiles','workspace_members','leads','conversations','messages',
    'campaigns','webchat_configs','activities','whatsapp_drips','email_inboxes','lead_capture_forms']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Allow authenticated full access to ' || t, t);
    END IF;
  END LOOP;

  FOREACH t IN ARRAY ARRAY['leads','conversations','campaigns','activities','whatsapp_drips','email_inboxes',
    'lead_capture_forms','webchat_configs','notifications']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "member_access" ON public.%I', t);
      EXECUTE format('CREATE POLICY "member_access" ON public.%I FOR ALL TO authenticated
        USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id))', t);
    END IF;
  END LOOP;
END $$;

DROP POLICY IF EXISTS "member_access" ON public.messages;
CREATE POLICY "member_access" ON public.messages FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND public.is_workspace_member(c.workspace_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND public.is_workspace_member(c.workspace_id)));

-- "members_own_rows" was FOR ALL, which let a user add themselves to any workspace.
DROP POLICY IF EXISTS "members_own_rows" ON public.workspace_members;
DROP POLICY IF EXISTS "members_read" ON public.workspace_members;
CREATE POLICY "members_read" ON public.workspace_members FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_workspace_member(workspace_id));

DROP POLICY IF EXISTS "profiles_read" ON public.profiles;
DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_read" ON public.profiles FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.shares_workspace_with(id));
CREATE POLICY "profiles_insert_own" ON public.profiles FOR INSERT TO authenticated WITH CHECK (id = auth.uid());
CREATE POLICY "profiles_update_own" ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- Users may edit their profile, but not their role, plan or call credits.
-- Those change only through the server (payment webhooks).
CREATE OR REPLACE FUNCTION public.guard_profile_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k TEXT; n JSONB := to_jsonb(NEW); o JSONB;
BEGIN
  IF current_user NOT IN ('authenticated','anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(n->>'role','user') <> 'user' OR COALESCE(n->>'plan','starter') <> 'starter'
       OR COALESCE((n->>'call_credits')::numeric,0) <> 0 THEN
      RAISE EXCEPTION 'role, plan and credits cannot be set here';
    END IF;
    RETURN NEW;
  END IF;
  o := to_jsonb(OLD);
  FOREACH k IN ARRAY ARRAY['role','plan','call_credits','subscription_status','vapi_assistant_id'] LOOP
    IF n->k IS DISTINCT FROM o->k THEN RAISE EXCEPTION '% cannot be changed here', k; END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_profile_role ON public.profiles;
CREATE TRIGGER guard_profile_role BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_role();

-- Dashboard totals counted every customer's rows. Run as the caller instead.
DO $$ BEGIN
  IF to_regprocedure('public.get_dashboard_metrics(uuid)') IS NOT NULL THEN
    ALTER FUNCTION public.get_dashboard_metrics(UUID) SECURITY INVOKER;
  END IF;
END $$;

-- Give any profile without a workspace its own one.
DO $$
DECLARE p RECORD; w UUID;
BEGIN
  FOR p IN SELECT id FROM public.profiles pr
           WHERE NOT EXISTS (SELECT 1 FROM public.workspace_members m WHERE m.user_id = pr.id)
  LOOP
    INSERT INTO public.workspaces(name) VALUES ('My Workspace') RETURNING id INTO w;
    INSERT INTO public.workspace_members(workspace_id, user_id, role) VALUES (w, p.id, 'owner');
    UPDATE public.profiles SET workspace_id = w WHERE id = p.id;
  END LOOP;
END $$;

-- The app reads this column, but no earlier migration created it.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS vapi_assistant_id TEXT;

-- Admin now comes only from this flag, not from what an email address contains.
UPDATE public.profiles SET role = 'admin'
WHERE id IN (SELECT id FROM auth.users WHERE email IN ('richmondeke@gmail.com', 'ekerichmond@gmail.com'));

COMMIT;
