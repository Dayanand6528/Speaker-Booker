-- ============================================================================
-- Migration 002: Reversible Field-Level Encryption Metadata & Schema Sync
-- ============================================================================
-- NOTE: Raw encryption keys (DATA_ENCRYPTION_KEY) are NEVER stored in the DB.
-- Only encryption method metadata, key IDs, and per-field envelopes
-- (enc:v1:aes-256-gcm:<keyId>:<iv>:<authTag>:<ciphertext>) are stored here.

CREATE TABLE IF NOT EXISTS public.encryption_key_registry (
  key_id TEXT PRIMARY KEY,
  algorithm TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT 'v1',
  mode TEXT NOT NULL DEFAULT 'GCM',
  is_decryptable BOOLEAN NOT NULL DEFAULT true,
  key_length_bits INT NOT NULL DEFAULT 256,
  iv_length_bytes INT NOT NULL DEFAULT 12,
  tag_length_bytes INT NOT NULL DEFAULT 16,
  aad_binding TEXT,
  key_storage TEXT NOT NULL DEFAULT 'ENV:DATA_ENCRYPTION_KEY',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ROTATED', 'RETIRED')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  rotated_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.encryption_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_name TEXT NOT NULL,
  record_id TEXT NOT NULL,
  column_name TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  key_id TEXT NOT NULL REFERENCES public.encryption_key_registry(key_id) ON DELETE RESTRICT,
  envelope_version TEXT NOT NULL DEFAULT 'v1',
  is_decryptable BOOLEAN NOT NULL DEFAULT true,
  purpose TEXT NOT NULL DEFAULT 'pii_at_rest',
  encrypted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(table_name, record_id, column_name)
);

CREATE INDEX IF NOT EXISTS idx_enc_meta_table_col ON public.encryption_metadata(table_name, column_name);

-- Strictly Admin-only via RLS
ALTER TABLE public.encryption_key_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.encryption_metadata ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS enc_registry_admin_only ON public.encryption_key_registry;
CREATE POLICY enc_registry_admin_only ON public.encryption_key_registry
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS enc_metadata_admin_only ON public.encryption_metadata;
CREATE POLICY enc_metadata_admin_only ON public.encryption_metadata
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Seed encryption method documentation rows (no secrets stored!)
INSERT INTO public.encryption_key_registry (
  key_id, algorithm, version, mode, is_decryptable, key_length_bits,
  iv_length_bytes, tag_length_bytes, aad_binding, key_storage, status, notes
) VALUES
  ('k1', 'AES-256-GCM', 'v1', 'GCM', true, 256, 12, 16, 'table:column', 'ENV:DATA_ENCRYPTION_KEY', 'ACTIVE',
   'Reversible authenticated encryption for sensitive PII, MFA secrets, private Admin contacts/pricing, addresses, and payment UTR references. Master key lives strictly outside the database.'),
  ('hash-scrypt', 'SCRYPT', 'v1', 'KDF', false, 512, 16, 0, 'random-salt-per-record', 'DB:PER_RECORD_SALT', 'ACTIVE',
   'One-way password hashing (passwords are intentionally NOT decryptable).'),
  ('hash-sha256-otp', 'SHA-256-SALTED', 'v1', 'HASH', false, 256, 16, 0, 'random-salt-per-token', 'DB:PER_RECORD_SALT', 'ACTIVE',
   'One-way salted hashing for single-use OTP codes and password reset tokens.')
ON CONFLICT (key_id) DO NOTHING;
