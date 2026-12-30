-- ============================================================================
-- Speaker Booker — Migration 005: Quotation Workflow, Manual Payments,
-- Refund Ledger, Sub-Admin Permissions, Email Templates & Logs
-- Purely additive (zero DROP / DELETE / TRUNCATE). Preserves all existing data.
-- ============================================================================

-- 1. Speaker extended public/admin fields + SUB_ADMIN role + booking request_source
ALTER TABLE public.speakers ADD COLUMN IF NOT EXISTS industries_json JSONB NOT NULL DEFAULT '[]';
ALTER TABLE public.speakers ADD COLUMN IF NOT EXISTS awards_json JSONB NOT NULL DEFAULT '[]';
ALTER TABLE public.speakers ADD COLUMN IF NOT EXISTS preferred_formats_json JSONB NOT NULL DEFAULT '[]';
ALTER TABLE public.speakers ADD COLUMN IF NOT EXISTS availability_label TEXT DEFAULT 'Available on Request';
ALTER TABLE public.speakers ADD COLUMN IF NOT EXISTS event_modes_json JSONB NOT NULL DEFAULT '["offline","online"]';
ALTER TABLE public.speakers ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.booking_requests ADD COLUMN IF NOT EXISTS request_source TEXT NOT NULL DEFAULT 'DIRECT';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_roles_role_check') THEN
    ALTER TABLE public.user_roles DROP CONSTRAINT user_roles_role_check;
  END IF;
  ALTER TABLE public.user_roles
    ADD CONSTRAINT user_roles_role_check
    CHECK (role IN ('SUPER_ADMIN', 'SUB_ADMIN', 'CUSTOMER', 'SPEAKER'));
END $$;

-- 2. Permissions & Sub-Admin assignments
CREATE TABLE IF NOT EXISTS public.permissions (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS public.sub_admin_permissions (
  id TEXT PRIMARY KEY,
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES public.permissions(key) ON DELETE CASCADE,
  granted BOOLEAN NOT NULL DEFAULT false,
  updated_by_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(profile_id, permission_key)
);

-- 3. Quotation Requests & Quotations
CREATE TABLE IF NOT EXISTS public.quotation_requests (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  speaker_id UUID REFERENCES public.speakers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  organization_name TEXT,
  email TEXT NOT NULL,
  phone TEXT,
  event_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_date TEXT NOT NULL,
  event_location TEXT,
  event_state TEXT,
  event_mode TEXT NOT NULL DEFAULT 'offline',
  event_duration_min INT,
  expected_audience INT,
  topic_required TEXT,
  additional_requirements TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'Pending Admin Review',
  assigned_admin_id UUID,
  booking_request_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.quotation_request_speakers (
  id TEXT PRIMARY KEY,
  quotation_request_id TEXT NOT NULL REFERENCES public.quotation_requests(id) ON DELETE CASCADE,
  speaker_id UUID NOT NULL REFERENCES public.speakers(id) ON DELETE CASCADE,
  UNIQUE(quotation_request_id, speaker_id)
);

CREATE TABLE IF NOT EXISTS public.quotations (
  id TEXT PRIMARY KEY,
  quotation_number TEXT NOT NULL UNIQUE,
  quotation_request_id TEXT REFERENCES public.quotation_requests(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  speaker_id UUID REFERENCES public.speakers(id) ON DELETE SET NULL,
  booking_request_id UUID,
  event_name TEXT NOT NULL,
  event_type TEXT,
  event_date TEXT,
  event_location TEXT,
  event_mode TEXT,
  speaker_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
  travel_charges NUMERIC(12,2) NOT NULL DEFAULT 0,
  accommodation_charges NUMERIC(12,2) NOT NULL DEFAULT 0,
  other_charges NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_percent NUMERIC(5,2) NOT NULL DEFAULT 18,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  final_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  validity_date TEXT,
  terms TEXT,
  additional_instructions TEXT,
  status TEXT NOT NULL DEFAULT 'Draft',
  sent_at TIMESTAMPTZ,
  viewed_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  customer_note TEXT,
  created_by_id UUID,
  updated_by_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.quotation_items (
  id TEXT PRIMARY KEY,
  quotation_id TEXT NOT NULL REFERENCES public.quotations(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'fee',
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.quotation_status_history (
  id TEXT PRIMARY KEY,
  quotation_id TEXT,
  quotation_request_id TEXT,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT,
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Manual Payment Instructions, Verification History & Attachments
CREATE TABLE IF NOT EXISTS public.payment_instruction_requests (
  id TEXT PRIMARY KEY,
  booking_request_id UUID NOT NULL REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  quotation_id TEXT,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  expected_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  customer_care_email TEXT,
  customer_care_phone TEXT,
  organization_name TEXT,
  accepted_methods TEXT,
  instructions TEXT,
  status TEXT NOT NULL DEFAULT 'SENT',
  email_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_verification_history (
  id TEXT PRIMARY KEY,
  payment_request_id UUID NOT NULL REFERENCES public.payment_requests(id) ON DELETE CASCADE,
  booking_request_id UUID,
  from_status TEXT,
  to_status TEXT NOT NULL,
  amount_received NUMERIC(12,2),
  payment_method TEXT,
  transaction_reference TEXT,
  remarks TEXT,
  actor_id TEXT,
  actor_role TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_attachments (
  id TEXT PRIMARY KEY,
  payment_request_id UUID,
  refund_request_id UUID,
  booking_request_id UUID,
  speaker_id UUID,
  uploaded_by_id UUID,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'payment_proof',
  is_private BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Refund extended tracking & immutable status history
CREATE TABLE IF NOT EXISTS public.refund_status_history (
  id TEXT PRIMARY KEY,
  refund_request_id UUID NOT NULL REFERENCES public.refund_requests(id) ON DELETE CASCADE,
  booking_request_id UUID,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT,
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Email Templates & Persistent Delivery Logs
CREATE TABLE IF NOT EXISTS public.email_templates (
  id TEXT PRIMARY KEY,
  template_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  updated_by_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.email_logs (
  id TEXT PRIMARY KEY,
  template_key TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  recipient_name TEXT,
  subject TEXT NOT NULL,
  body_text TEXT,
  body_html TEXT,
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'QUEUED',
  error_message TEXT,
  attempts INT NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Strict RLS: deny direct anon/authenticated access (server connects via privileged role)
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sub_admin_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotation_request_speakers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotation_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_instruction_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_verification_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
