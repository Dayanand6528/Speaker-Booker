-- ============================================================================
-- Speaker Booker — Migration 004: Durable Serverless Persistence & Account Safety
-- Purely additive (zero DROP / DELETE / TRUNCATE). Preserves all existing data.
-- ============================================================================

-- 1. Ensure public.profiles carries every runtime column used by Node backend
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS business_name TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS headline TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS tagline TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS website_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS linkedin_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS twitter_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS youtube_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS instagram_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_phone_verified BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS mfa_secret TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS mfa_pending_secret TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS failed_login_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- 2. Durable row-level replication ledger (shared across ALL Vercel serverless containers)
--    Server-only: RLS enabled with ZERO public/anon/authenticated policies.
CREATE TABLE IF NOT EXISTS public.app_records (
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('UPSERT', 'DELETE')),
  data_json JSONB,
  sync_seq BIGSERIAL NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (table_name, row_id)
);

CREATE INDEX IF NOT EXISTS idx_app_records_sync_seq ON public.app_records (sync_seq);

-- Enforce case-insensitive email uniqueness atomically across concurrent serverless containers
CREATE UNIQUE INDEX IF NOT EXISTS uniq_app_records_profile_email
  ON public.app_records ((LOWER(data_json->>'email')))
  WHERE table_name = 'profiles' AND op = 'UPSERT' AND data_json->>'email' IS NOT NULL;

ALTER TABLE public.app_records ENABLE ROW LEVEL SECURITY;

-- 3. Durable metadata table (seed lock / schema version) — server-only
CREATE TABLE IF NOT EXISTS public.app_meta (
  key TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.app_meta ENABLE ROW LEVEL SECURITY;
