-- ============================================================================
-- Speaker Booker — Supabase / PostgreSQL Initial Schema & Strict RLS Policies
-- Matches the 23 core domain tables + 5 security/auth/CMS tables.
-- Run in Supabase SQL Editor or via `supabase db push`.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Helper: checks whether the authenticated Supabase user holds active SUPER_ADMIN role.
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.user_roles ur ON ur.profile_id = p.id
    WHERE p.supabase_user_id = auth.uid()
      AND ur.role = 'SUPER_ADMIN'
      AND ur.is_active = true
      AND p.user_status = 'ACTIVE'
  );
$$;
REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;

-- Helper: resolves current user's internal profile.id
CREATE OR REPLACE FUNCTION public.current_profile_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT id FROM public.profiles WHERE supabase_user_id = auth.uid() AND user_status = 'ACTIVE' LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.current_profile_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_profile_id() TO authenticated;

-- 1. profiles
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supabase_user_id UUID UNIQUE,
  email VARCHAR(320) NOT NULL UNIQUE,
  password_hash TEXT,
  full_name TEXT NOT NULL,
  phone TEXT,
  company_name TEXT,
  job_title TEXT,
  organization TEXT,
  bio TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  is_email_verified BOOLEAN NOT NULL DEFAULT false,
  mfa_enabled BOOLEAN NOT NULL DEFAULT false,
  mfa_last_step BIGINT,
  token_version INT NOT NULL DEFAULT 1,
  user_status TEXT NOT NULL DEFAULT 'ACTIVE',
  deactivated_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. user_roles (never self-editable!)
CREATE TABLE IF NOT EXISTS public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN', 'CUSTOMER', 'SPEAKER')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  assigned_by_id UUID,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  UNIQUE(profile_id, role)
);

-- 3. speakers (private columns locked behind RLS; public reads go through public_speakers view)
CREATE TABLE IF NOT EXISTS public.speakers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(120) NOT NULL UNIQUE,
  profile_id UUID UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL,
  headline TEXT NOT NULL,
  short_bio TEXT NOT NULL,
  long_bio TEXT,
  categories_json JSONB NOT NULL DEFAULT '[]',
  expertise_areas_json JSONB NOT NULL DEFAULT '[]',
  languages_json JSONB NOT NULL DEFAULT '["English"]',
  is_tedx_speaker BOOLEAN NOT NULL DEFAULT false,
  tedx_talks TEXT,
  years_of_experience INT NOT NULL DEFAULT 0,
  education TEXT,
  website_url TEXT,
  public_contact_email TEXT,
  -- Admin-only private fields (NEVER expose in public_speakers view):
  admin_contact_email TEXT,
  admin_contact_phone TEXT,
  admin_pricing_notes TEXT,
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  verified_at TIMESTAMPTZ,
  speaker_status TEXT NOT NULL DEFAULT 'DRAFT',
  is_public BOOLEAN NOT NULL DEFAULT false,
  fee_range_min NUMERIC(12,2),
  fee_range_max NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'INR',
  city TEXT,
  state TEXT,
  country TEXT NOT NULL DEFAULT 'India' CHECK (country = 'India'),
  rating_average NUMERIC(3,2) DEFAULT 0,
  rating_count INT NOT NULL DEFAULT 0,
  booking_count INT NOT NULL DEFAULT 0,
  soft_deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (fee_range_min IS NULL OR fee_range_max IS NULL OR fee_range_min <= fee_range_max)
);

-- Public-only speaker projection (strictly excludes admin_* private contact/pricing columns)
CREATE OR REPLACE VIEW public.public_speakers AS
SELECT
  id, slug, display_name, headline, short_bio, long_bio,
  categories_json, expertise_areas_json, languages_json,
  is_tedx_speaker, tedx_talks, years_of_experience, education, website_url,
  public_contact_email, verification_status, fee_range_min, fee_range_max,
  currency, city, state, country, rating_average, rating_count, booking_count, created_at
FROM public.speakers
WHERE is_public = true AND speaker_status = 'ACTIVE' AND soft_deleted_at IS NULL;

-- 4. speaker_categories
CREATE TABLE IF NOT EXISTS public.speaker_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(120) NOT NULL UNIQUE,
  description TEXT,
  icon TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true
);

-- 5-9. Speaker relational tables
CREATE TABLE IF NOT EXISTS public.speaker_category_relations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES public.speaker_categories(id) ON DELETE CASCADE,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  UNIQUE(speaker_id, category_id)
);

CREATE TABLE IF NOT EXISTS public.speaker_expertise (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  topic VARCHAR(160) NOT NULL,
  years_of_experience INT,
  proficiency TEXT NOT NULL DEFAULT 'expert',
  UNIQUE(speaker_id, topic)
);

CREATE TABLE IF NOT EXISTS public.speaker_achievements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  title VARCHAR(240) NOT NULL,
  issuer TEXT,
  date DATE,
  is_verified BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.speaker_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'video',
  url TEXT NOT NULL,
  title TEXT,
  duration_sec INT
);

CREATE TABLE IF NOT EXISTS public.speaker_availability (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  start_time VARCHAR(8) NOT NULL,
  end_time VARCHAR(8) NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'TENTATIVE', 'UNAVAILABLE', 'CONFIRMED')),
  is_available BOOLEAN NOT NULL DEFAULT true,
  note TEXT
);

-- 10-13. Booking workflow tables (Super Admin sole authority)
CREATE TABLE IF NOT EXISTS public.booking_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference VARCHAR(24) NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  organization_name TEXT,
  event_name VARCHAR(240) NOT NULL,
  event_description TEXT,
  event_type VARCHAR(120) NOT NULL,
  event_mode TEXT NOT NULL DEFAULT 'offline',
  event_date DATE NOT NULL,
  alternative_dates TEXT,
  preferred_time TEXT,
  venue_city TEXT,
  venue_state TEXT,
  country TEXT NOT NULL DEFAULT 'India' CHECK (country = 'India'),
  expected_audience INT,
  budget_amount NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'INR',
  preferred_speaker_id UUID REFERENCES public.speakers(id) ON DELETE SET NULL,
  selected_speaker_id UUID REFERENCES public.speakers(id) ON DELETE SET NULL,
  allocation_status TEXT,
  agreed_amount NUMERIC(12,2),
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  final_amount NUMERIC(12,2),
  confirmed_at TIMESTAMPTZ,
  confirmed_by_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Prevent conflicting confirmed allocations for the same speaker on the same date!
CREATE UNIQUE INDEX IF NOT EXISTS uniq_confirmed_speaker_date
ON public.booking_requests (selected_speaker_id, event_date)
WHERE status IN ('BOOKING_CONFIRMED', 'PAYMENT_VERIFIED') AND selected_speaker_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.booking_request_requirements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_request_id UUID NOT NULL REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  requirement_type TEXT NOT NULL,
  label TEXT NOT NULL,
  value TEXT
);

CREATE TABLE IF NOT EXISTS public.booking_speaker_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_request_id UUID NOT NULL UNIQUE REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE RESTRICT,
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PROPOSED',
  fee_amount NUMERIC(12,2),
  session_terms TEXT,
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.booking_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_request_id UUID NOT NULL REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_id TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 14-17. Financial tables (service-role / Super Admin write only)
CREATE TABLE IF NOT EXISTS public.payment_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_request_id UUID NOT NULL UNIQUE REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'CREATED',
  invoice_number VARCHAR(40) NOT NULL UNIQUE,
  utr_reference TEXT,
  utr_submitted_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_request_id UUID NOT NULL REFERENCES public.payment_requests(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  provider_txn_id TEXT,
  event VARCHAR(80) NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  status TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  verified BOOLEAN NOT NULL DEFAULT false,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_request_id UUID NOT NULL UNIQUE REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  number VARCHAR(40) NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ISSUED',
  subtotal NUMERIC(12,2) NOT NULL,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12,2) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  issue_date TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.refund_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_request_id UUID NOT NULL REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  gross_amount NUMERIC(12,2),
  cancellation_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
  amount NUMERIC(12,2) NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'REQUESTED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 18-23. Comms, Audit, Settings & DPDP Consent
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  booking_request_id UUID,
  type TEXT NOT NULL,
  title VARCHAR(240) NOT NULL,
  body TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  booking_request_id UUID,
  subject VARCHAR(240) NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.testimonials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID REFERENCES public.speakers(id) ON DELETE SET NULL,
  customer_name VARCHAR(120) NOT NULL,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL,
  is_published BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.admin_activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id TEXT,
  actor_role TEXT,
  action VARCHAR(120) NOT NULL,
  resource VARCHAR(120) NOT NULL,
  resource_id TEXT,
  before_json JSONB,
  after_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key VARCHAR(120) NOT NULL UNIQUE,
  value_json JSONB NOT NULL,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.consent_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  booking_request_id UUID,
  type TEXT NOT NULL,
  granted BOOLEAN NOT NULL,
  policy_version VARCHAR(40) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 24-28. Security, Auth, Controlled Speaker Updates & CMS
CREATE TABLE IF NOT EXISTS public.otp_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  used_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'LOW',
  ip_address TEXT,
  user_id TEXT,
  email TEXT,
  path TEXT,
  details_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.speaker_update_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  admin_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.speaker_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  speaker_id UUID REFERENCES public.speakers(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  headline TEXT NOT NULL,
  short_bio TEXT NOT NULL,
  city TEXT,
  state TEXT,
  categories_json JSONB NOT NULL DEFAULT '[]',
  expertise_areas_json JSONB NOT NULL DEFAULT '[]',
  languages_json JSONB NOT NULL DEFAULT '["English"]',
  years_of_experience INT NOT NULL DEFAULT 0,
  fee_range_min NUMERIC(12,2),
  fee_range_max NUMERIC(12,2),
  website_url TEXT,
  photo_url TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  admin_note TEXT,
  reviewed_by_id UUID,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.speaker_applications ENABLE ROW LEVEL SECURITY;
CREATE POLICY speaker_apps_admin_all ON public.speaker_applications FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE TABLE IF NOT EXISTS public.site_content (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(160) NOT NULL UNIQUE,
  section TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- ENABLE ROW LEVEL SECURITY (RLS) ON EVERY SENSITIVE TABLE
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speakers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_category_relations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_expertise ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_request_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_speaker_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.testimonials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_update_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_content ENABLE ROW LEVEL SECURITY;

-- Profiles: own read/update (never role, status, email, MFA, or token_version tampering!)
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_cols()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() != 'service_role' AND NOT public.is_super_admin() THEN
    IF NEW.supabase_user_id IS DISTINCT FROM OLD.supabase_user_id
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.user_status IS DISTINCT FROM OLD.user_status
       OR NEW.is_email_verified IS DISTINCT FROM OLD.is_email_verified
       OR NEW.mfa_enabled IS DISTINCT FROM OLD.mfa_enabled
       OR NEW.mfa_last_step IS DISTINCT FROM OLD.mfa_last_step
       OR NEW.token_version IS DISTINCT FROM OLD.token_version
       OR NEW.password_hash IS DISTINCT FROM OLD.password_hash THEN
      RAISE EXCEPTION 'Unauthorized modification of protected profile fields';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.protect_profile_privileged_cols() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_protect_profile_privileged_cols ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileged_cols
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileged_cols();

CREATE POLICY profiles_select ON public.profiles FOR SELECT USING (supabase_user_id = auth.uid() OR public.is_super_admin());
CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE
  USING (supabase_user_id = auth.uid() OR public.is_super_admin())
  WITH CHECK (supabase_user_id = auth.uid() OR public.is_super_admin());

-- User roles: Super Admin only for writes!
CREATE POLICY user_roles_select ON public.user_roles FOR SELECT USING (profile_id = public.current_profile_id() OR public.is_super_admin());
CREATE POLICY user_roles_admin_all ON public.user_roles FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Speakers: direct base table locked to Super Admin only (public uses public_speakers view!)
REVOKE ALL ON TABLE public.speakers FROM anon, authenticated;
GRANT SELECT ON public.public_speakers TO anon, authenticated;
CREATE POLICY speakers_admin_all ON public.speakers FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Speaker relational tables: public read for active public speakers, Admin-only write
CREATE POLICY scr_public_read ON public.speaker_category_relations FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.speakers s WHERE s.id = speaker_id AND s.is_public = true AND s.speaker_status = 'ACTIVE' AND s.soft_deleted_at IS NULL)
);
CREATE POLICY scr_admin_write ON public.speaker_category_relations FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY se_public_read ON public.speaker_expertise FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.speakers s WHERE s.id = speaker_id AND s.is_public = true AND s.speaker_status = 'ACTIVE' AND s.soft_deleted_at IS NULL)
);
CREATE POLICY se_admin_write ON public.speaker_expertise FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY sa_public_read ON public.speaker_achievements FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.speakers s WHERE s.id = speaker_id AND s.is_public = true AND s.speaker_status = 'ACTIVE' AND s.soft_deleted_at IS NULL)
);
CREATE POLICY sa_admin_write ON public.speaker_achievements FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY sm_public_read ON public.speaker_media FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.speakers s WHERE s.id = speaker_id AND s.is_public = true AND s.speaker_status = 'ACTIVE' AND s.soft_deleted_at IS NULL)
);
CREATE POLICY sm_admin_write ON public.speaker_media FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY sav_public_read ON public.speaker_availability FOR SELECT USING (
  public.is_super_admin() OR (is_available = true AND status IN ('AVAILABLE', 'TENTATIVE'))
);
CREATE POLICY sav_admin_write ON public.speaker_availability FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Categories & CMS: public read active, Super Admin write
CREATE POLICY categories_public_read ON public.speaker_categories FOR SELECT USING (is_active = true OR public.is_super_admin());
CREATE POLICY categories_admin_write ON public.speaker_categories FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY content_public_read ON public.site_content FOR SELECT USING (is_active = true OR public.is_super_admin());
CREATE POLICY content_admin_write ON public.site_content FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Testimonials: public sees published only
CREATE POLICY testimonials_read ON public.testimonials FOR SELECT USING (is_published = true OR public.is_super_admin());
CREATE POLICY testimonials_admin_write ON public.testimonials FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Bookings: customers see own, speakers see only assigned allocations, Super Admin controls ALL status/allocations
CREATE POLICY bookings_select ON public.booking_requests FOR SELECT USING (
  customer_id = public.current_profile_id()
  OR public.is_super_admin()
  OR EXISTS (
    SELECT 1 FROM public.booking_speaker_allocations a
    WHERE a.booking_request_id = booking_requests.id AND a.profile_id = public.current_profile_id()
  )
);
CREATE POLICY bookings_insert_customer ON public.booking_requests FOR INSERT WITH CHECK (
  customer_id = public.current_profile_id()
  AND status = 'SUBMITTED'
  AND selected_speaker_id IS NULL
  AND allocation_status IS NULL
  AND agreed_amount IS NULL
  AND final_amount IS NULL
  AND confirmed_at IS NULL
  AND confirmed_by_id IS NULL
);
CREATE POLICY bookings_admin_modify ON public.booking_requests FOR UPDATE USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Requirements & status history: owner read, Admin-only write
CREATE POLICY brr_read ON public.booking_request_requirements FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.booking_requests b WHERE b.id = booking_request_id AND b.customer_id = public.current_profile_id())
);
CREATE POLICY brr_admin_write ON public.booking_request_requirements FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY bsh_read ON public.booking_status_history FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.booking_requests b WHERE b.id = booking_request_id AND b.customer_id = public.current_profile_id())
);
CREATE POLICY bsh_insert_admin ON public.booking_status_history FOR INSERT WITH CHECK (public.is_super_admin());

-- Allocations: assigned speaker or Super Admin read; Super Admin only write
CREATE POLICY allocations_read ON public.booking_speaker_allocations FOR SELECT USING (profile_id = public.current_profile_id() OR public.is_super_admin());
CREATE POLICY allocations_admin_write ON public.booking_speaker_allocations FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Financial tables: owner read, Super Admin / server service-role ONLY write
CREATE POLICY payment_requests_read ON public.payment_requests FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.booking_requests b WHERE b.id = booking_request_id AND b.customer_id = public.current_profile_id())
);
CREATE POLICY payment_requests_admin_write ON public.payment_requests FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY transactions_admin_only ON public.payment_transactions FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY invoices_read ON public.invoices FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.booking_requests b WHERE b.id = booking_request_id AND b.customer_id = public.current_profile_id())
);
CREATE POLICY invoices_admin_write ON public.invoices FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY refunds_read ON public.refund_requests FOR SELECT USING (
  public.is_super_admin() OR EXISTS (SELECT 1 FROM public.booking_requests b WHERE b.id = booking_request_id AND b.customer_id = public.current_profile_id())
);
CREATE POLICY refunds_admin_write ON public.refund_requests FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

CREATE POLICY consent_own_read ON public.consent_records FOR SELECT USING (
  profile_id = public.current_profile_id() OR public.is_super_admin()
);
CREATE POLICY consent_own_insert ON public.consent_records FOR INSERT WITH CHECK (
  profile_id = public.current_profile_id() OR public.is_super_admin()
);

-- Notifications & Support tickets: owner scoped
CREATE POLICY notifications_own ON public.notifications FOR ALL USING (profile_id = public.current_profile_id() OR public.is_super_admin()) WITH CHECK (profile_id = public.current_profile_id() OR public.is_super_admin());
CREATE POLICY tickets_own ON public.support_tickets FOR ALL USING (profile_id = public.current_profile_id() OR public.is_super_admin()) WITH CHECK (profile_id = public.current_profile_id() OR public.is_super_admin());

-- Internal security & admin logs: append-only (no UPDATE/DELETE via PostgREST even for admins!)
CREATE POLICY audit_logs_read_admin ON public.admin_activity_logs FOR SELECT USING (public.is_super_admin());
CREATE POLICY audit_logs_insert_admin ON public.admin_activity_logs FOR INSERT WITH CHECK (public.is_super_admin());
CREATE POLICY security_events_read_admin ON public.security_events FOR SELECT USING (public.is_super_admin());
CREATE POLICY security_events_insert_admin ON public.security_events FOR INSERT WITH CHECK (public.is_super_admin());
CREATE POLICY settings_admin_only ON public.platform_settings FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY otp_server_only ON public.otp_tokens FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY prt_server_only ON public.password_reset_tokens FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY speaker_upd_own_or_admin ON public.speaker_update_requests FOR SELECT USING (profile_id = public.current_profile_id() OR public.is_super_admin());
CREATE POLICY speaker_upd_insert_own ON public.speaker_update_requests FOR INSERT WITH CHECK (profile_id = public.current_profile_id() AND status = 'PENDING');
CREATE POLICY speaker_upd_admin_update ON public.speaker_update_requests FOR UPDATE USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
