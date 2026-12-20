-- ============================================================================
-- Migration 003: Speaker Hourly Rate, Payout Credentials, Admin Availability & Penalties
-- ============================================================================

ALTER TABLE public.speakers
  ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS public_payment_details TEXT,
  ADD COLUMN IF NOT EXISTS show_public_payment_details BOOLEAN NOT NULL DEFAULT true,
  -- Encrypted at rest with AES-256-GCM (enc:v1:aes-256-gcm:...)
  ADD COLUMN IF NOT EXISTS payout_upi_id TEXT,
  ADD COLUMN IF NOT EXISTS payout_account_holder TEXT,
  ADD COLUMN IF NOT EXISTS payout_bank_name TEXT,
  ADD COLUMN IF NOT EXISTS payout_account_number TEXT,
  ADD COLUMN IF NOT EXISTS payout_ifsc TEXT;

CREATE TABLE IF NOT EXISTS public.admin_availability (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  date DATE NOT NULL,
  start_time VARCHAR(8) NOT NULL,
  end_time VARCHAR(8) NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'BUSY', 'UNAVAILABLE')),
  public_note TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_avail_date ON public.admin_availability(date);

CREATE TABLE IF NOT EXISTS public.speaker_penalties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  booking_request_id UUID NOT NULL REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  allocation_id UUID,
  base_charge NUMERIC(12,2) NOT NULL,
  penalty_percent NUMERIC(5,2) NOT NULL DEFAULT 10,
  penalty_amount NUMERIC(12,2) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'WAIVED')),
  created_by_id UUID,
  resolved_by_id UUID,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sp_penalties_speaker ON public.speaker_penalties(speaker_id);
CREATE INDEX IF NOT EXISTS idx_sp_penalties_booking ON public.speaker_penalties(booking_request_id);

ALTER TABLE public.admin_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_penalties ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admin_avail_public_read ON public.admin_availability;
CREATE POLICY admin_avail_public_read ON public.admin_availability
  FOR SELECT USING (public.is_super_admin() OR status = 'AVAILABLE');

DROP POLICY IF EXISTS admin_avail_admin_write ON public.admin_availability;
CREATE POLICY admin_avail_admin_write ON public.admin_availability
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS sp_penalties_read ON public.speaker_penalties;
CREATE POLICY sp_penalties_read ON public.speaker_penalties
  FOR SELECT USING (
    public.is_super_admin() OR EXISTS (
      SELECT 1 FROM public.speakers s WHERE s.id = speaker_id AND s.profile_id = public.current_profile_id()
    )
  );

DROP POLICY IF EXISTS sp_penalties_admin_write ON public.speaker_penalties;
CREATE POLICY sp_penalties_admin_write ON public.speaker_penalties
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
