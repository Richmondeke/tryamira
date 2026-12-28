-- ============================================================================
-- Amira for real estate: WhatsApp lead desk
-- Safe to run more than once.
-- ============================================================================

-- Run 20261227000000_security_fix.sql first: the access rules here use its functions.

-- ── 2. Agency setup ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.agency_settings (
  workspace_id UUID PRIMARY KEY REFERENCES public.workspaces ON DELETE CASCADE,
  agency_name TEXT NOT NULL DEFAULT 'our agency',
  agent_name TEXT NOT NULL DEFAULT 'Amira',
  timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
  currency TEXT NOT NULL DEFAULT 'NGN',
  viewing_days INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5,6}',  -- 0 = Sunday
  viewing_start INTEGER NOT NULL DEFAULT 10 CHECK (viewing_start BETWEEN 0 AND 23),
  viewing_end INTEGER NOT NULL DEFAULT 17 CHECK (viewing_end BETWEEN 1 AND 24),
  viewings_per_slot INTEGER NOT NULL DEFAULT 1 CHECK (viewings_per_slot BETWEEN 1 AND 50),
  notify_email TEXT,
  extra_instructions TEXT,
  ai_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  -- The number we use to sell Amira: sample listings, and agency owners go to a person.
  demo_mode BOOLEAN NOT NULL DEFAULT FALSE,
  demo_contact TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'whatsapp' CHECK (kind IN ('whatsapp','simulator')),
  phone_number_id TEXT NOT NULL UNIQUE,
  waba_id TEXT,
  display_number TEXT,
  verified_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Access tokens (encrypted). No policies on purpose: only the server can read them.
CREATE TABLE IF NOT EXISTS public.whatsapp_channel_secrets (
  channel_id UUID PRIMARY KEY REFERENCES public.whatsapp_channels ON DELETE CASCADE,
  token_encrypted TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces ON DELETE CASCADE,
  title TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'sale' CHECK (purpose IN ('sale','rent','shortlet')),
  property_type TEXT,
  area TEXT NOT NULL,
  price NUMERIC(16,2) NOT NULL CHECK (price > 0),
  currency TEXT NOT NULL DEFAULT 'NGN',
  bedrooms INTEGER,
  description TEXT,
  url TEXT,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','unavailable')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_listings_ws ON public.listings(workspace_id, status);

-- ── 3. Leads, conversations, messages ───────────────────────────────────────
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS wa_id TEXT,
  ADD COLUMN IF NOT EXISTS qualification JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS score INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS temperature TEXT NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS opted_out BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_ws_wa ON public.leads(workspace_id, wa_id);

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS channel_id UUID REFERENCES public.whatsapp_channels ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_message TEXT,
  ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_inbound_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS handover_reason TEXT,
  ADD COLUMN IF NOT EXISTS unread BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS uq_conv_channel_lead ON public.conversations(channel_id, lead_id);
CREATE INDEX IF NOT EXISTS idx_conv_ws_last ON public.conversations(workspace_id, last_message_at DESC);

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS external_id TEXT,
  ADD COLUMN IF NOT EXISTS delivery_status TEXT,
  ADD COLUMN IF NOT EXISTS error TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_external ON public.messages(external_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON public.messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS public.viewings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES public.leads ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.listings ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','done','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_viewings_ws ON public.viewings(workspace_id, starts_at);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['agency_settings','listings','viewings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "member_access" ON public.%I', t);
    EXECUTE format('CREATE POLICY "member_access" ON public.%I FOR ALL TO authenticated
      USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id))', t);
  END LOOP;
END $$;
ALTER TABLE public.whatsapp_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_channel_secrets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "member_read" ON public.whatsapp_channels;
CREATE POLICY "member_read" ON public.whatsapp_channels FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));

-- Books or moves a viewing. The lock stops two leads taking the last place in a slot.
CREATE OR REPLACE FUNCTION public.book_viewing(p_workspace UUID, p_lead UUID, p_listing UUID, p_starts TIMESTAMPTZ, p_capacity INTEGER)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_workspace::text || p_starts::text, 0));
  IF NOT EXISTS (SELECT 1 FROM listings WHERE id = p_listing AND workspace_id = p_workspace AND status = 'available')
     OR NOT EXISTS (SELECT 1 FROM leads WHERE id = p_lead AND workspace_id = p_workspace) THEN
    RETURN NULL;
  END IF;
  IF (SELECT count(*) FROM viewings WHERE workspace_id = p_workspace AND starts_at = p_starts
      AND status = 'booked' AND lead_id <> p_lead) >= p_capacity THEN
    RETURN NULL;
  END IF;
  UPDATE viewings SET starts_at = p_starts
   WHERE lead_id = p_lead AND listing_id = p_listing AND status = 'booked' AND starts_at > now()
   RETURNING id INTO v;
  IF v IS NULL THEN
    INSERT INTO viewings(workspace_id, lead_id, listing_id, starts_at)
    VALUES (p_workspace, p_lead, p_listing, p_starts) RETURNING id INTO v;
  END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.book_viewing(UUID,UUID,UUID,TIMESTAMPTZ,INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_viewing(UUID,UUID,UUID,TIMESTAMPTZ,INTEGER) TO service_role;

-- Live updates in the inbox
DO $$
DECLARE t TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY ARRAY['conversations','messages'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename=t) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END $$;
