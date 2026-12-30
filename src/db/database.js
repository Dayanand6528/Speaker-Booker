import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import { ensureEncryptionKeyRegistry } from '../utils/encryption.js';

let dbInstance = null;

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

-- 1. profiles
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  supabase_user_id TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  full_name TEXT NOT NULL,
  phone TEXT,
  avatar_url TEXT,
  business_name TEXT,
  company_name TEXT,
  job_title TEXT,
  organization TEXT,
  bio TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  headline TEXT,
  tagline TEXT,
  website_url TEXT,
  linkedin_url TEXT,
  twitter_url TEXT,
  youtube_url TEXT,
  instagram_url TEXT,
  is_email_verified INTEGER NOT NULL DEFAULT 0,
  is_phone_verified INTEGER NOT NULL DEFAULT 0,
  email_verified_at TEXT,
  phone_verified_at TEXT,
  user_status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. user_roles
CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'CUSTOMER',
  is_active INTEGER NOT NULL DEFAULT 1,
  assigned_by_id TEXT,
  assigned_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE(profile_id, role)
);
CREATE INDEX IF NOT EXISTS idx_user_roles_profile ON user_roles(profile_id);

-- 3. speakers
CREATE TABLE IF NOT EXISTS speakers (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  profile_id TEXT UNIQUE REFERENCES profiles(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL,
  headline TEXT NOT NULL,
  short_bio TEXT NOT NULL,
  long_bio TEXT,
  categories_json TEXT NOT NULL DEFAULT '[]',
  expertise_areas_json TEXT NOT NULL DEFAULT '[]',
  languages_json TEXT NOT NULL DEFAULT '["English"]',
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  verified_at TEXT,
  verification_note TEXT,
  verification_evidence_url TEXT,
  photo_url TEXT,
  hero_image_url TEXT,
  video_url TEXT,
  presentation_topics_json TEXT NOT NULL DEFAULT '[]',
  fee_range_min REAL,
  fee_range_max REAL,
  currency TEXT NOT NULL DEFAULT 'INR',
  city TEXT,
  country TEXT NOT NULL DEFAULT 'India',
  travel_required INTEGER NOT NULL DEFAULT 0,
  speaker_status TEXT NOT NULL DEFAULT 'DRAFT',
  is_public INTEGER NOT NULL DEFAULT 0,
  rating_average REAL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  booking_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_speakers_status_public ON speakers(speaker_status, is_public);
CREATE INDEX IF NOT EXISTS idx_speakers_city ON speakers(city);

-- 4. speaker_categories
CREATE TABLE IF NOT EXISTS speaker_categories (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  icon TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);

-- 5. speaker_category_relations
CREATE TABLE IF NOT EXISTS speaker_category_relations (
  id TEXT PRIMARY KEY,
  speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES speaker_categories(id) ON DELETE CASCADE,
  is_primary INTEGER NOT NULL DEFAULT 0,
  UNIQUE(speaker_id, category_id)
);
CREATE INDEX IF NOT EXISTS idx_scr_category ON speaker_category_relations(category_id);

-- 6. speaker_expertise
CREATE TABLE IF NOT EXISTS speaker_expertise (
  id TEXT PRIMARY KEY,
  speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  description TEXT,
  years_of_experience INTEGER,
  proficiency TEXT NOT NULL DEFAULT 'expert',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(speaker_id, topic)
);
CREATE INDEX IF NOT EXISTS idx_se_speaker ON speaker_expertise(speaker_id);

-- 7. speaker_achievements
CREATE TABLE IF NOT EXISTS speaker_achievements (
  id TEXT PRIMARY KEY,
  speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  issuer TEXT,
  date TEXT,
  evidence_url TEXT,
  is_verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sa_speaker ON speaker_achievements(speaker_id);

-- 8. speaker_media
CREATE TABLE IF NOT EXISTS speaker_media (
  id TEXT PRIMARY KEY,
  speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'video',
  url TEXT NOT NULL,
  thumbnail_url TEXT,
  title TEXT,
  duration_sec INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sm_speaker ON speaker_media(speaker_id);

-- 9. speaker_availability
CREATE TABLE IF NOT EXISTS speaker_availability (
  id TEXT PRIMARY KEY,
  speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  is_available INTEGER NOT NULL DEFAULT 1,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_sav_speaker_date ON speaker_availability(speaker_id, date);

-- 10. booking_requests
CREATE TABLE IF NOT EXISTS booking_requests (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  previous_status TEXT,
  status_changed_at TEXT NOT NULL,
  event_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_date TEXT NOT NULL,
  event_start_time TEXT,
  event_end_time TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  venue_city TEXT,
  venue_address TEXT,
  country TEXT NOT NULL DEFAULT 'India',
  expected_audience INTEGER,
  audience_type TEXT,
  budget_amount REAL,
  currency TEXT NOT NULL DEFAULT 'INR',
  session_duration_min INTEGER,
  language TEXT,
  topic_preferences_json TEXT NOT NULL DEFAULT '[]',
  format TEXT NOT NULL DEFAULT 'keynote',
  notes TEXT,
  preferred_speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
  admin_review_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  selected_speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
  allocation_status TEXT,
  agreed_amount REAL,
  tax_amount REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  final_amount REAL,
  payment_request_id TEXT,
  confirmed_at TEXT,
  confirmed_by_id TEXT,
  confirmation_document_url TEXT,
  invoice_id TEXT,
  contact_name TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  request_source TEXT NOT NULL DEFAULT 'WEBSITE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_br_status ON booking_requests(status);
CREATE INDEX IF NOT EXISTS idx_br_customer ON booking_requests(customer_id);
CREATE INDEX IF NOT EXISTS idx_br_event_date ON booking_requests(event_date);

-- 11. booking_request_requirements
CREATE TABLE IF NOT EXISTS booking_request_requirements (
  id TEXT PRIMARY KEY,
  booking_request_id TEXT NOT NULL REFERENCES booking_requests(id) ON DELETE CASCADE,
  requirement_type TEXT NOT NULL,
  label TEXT NOT NULL,
  value TEXT,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_brr_booking ON booking_request_requirements(booking_request_id);

-- 12. booking_speaker_allocations
CREATE TABLE IF NOT EXISTS booking_speaker_allocations (
  id TEXT PRIMARY KEY,
  booking_request_id TEXT NOT NULL UNIQUE REFERENCES booking_requests(id) ON DELETE CASCADE,
  speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE RESTRICT,
  profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PROPOSED',
  proposed_at TEXT NOT NULL,
  responded_at TEXT,
  response_note TEXT,
  fee_amount REAL,
  session_terms TEXT
);
CREATE INDEX IF NOT EXISTS idx_bsa_speaker ON booking_speaker_allocations(speaker_id);

-- 13. booking_status_history
CREATE TABLE IF NOT EXISTS booking_status_history (
  id TEXT PRIMARY KEY,
  booking_request_id TEXT NOT NULL REFERENCES booking_requests(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_id TEXT,
  reason TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bsh_booking ON booking_status_history(booking_request_id);

-- 14. payment_requests
CREATE TABLE IF NOT EXISTS payment_requests (
  id TEXT PRIMARY KEY,
  booking_request_id TEXT NOT NULL UNIQUE REFERENCES booking_requests(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  method TEXT NOT NULL DEFAULT 'UPI',
  razorpay_order_id TEXT UNIQUE,
  razorpay_key_id TEXT,
  razorpay_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'CREATED',
  invoice_number TEXT NOT NULL UNIQUE,
  invoice_url TEXT,
  notes TEXT,
  is_sandbox INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pr_booking ON payment_requests(booking_request_id);

-- 15. payment_transactions
CREATE TABLE IF NOT EXISTS payment_transactions (
  id TEXT PRIMARY KEY,
  payment_request_id TEXT NOT NULL REFERENCES payment_requests(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  provider_txn_id TEXT,
  provider_order_id TEXT,
  event TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'INITIATED',
  raw_event_json TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  verified INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pt_payment ON payment_transactions(payment_request_id);
CREATE INDEX IF NOT EXISTS idx_pt_txn ON payment_transactions(provider_txn_id);

-- 16. invoices
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  booking_request_id TEXT NOT NULL UNIQUE REFERENCES booking_requests(id) ON DELETE CASCADE,
  number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ISSUED',
  issue_date TEXT NOT NULL,
  due_date TEXT,
  subtotal REAL NOT NULL,
  tax_amount REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  pdf_url TEXT,
  metadata_json TEXT
);

-- 17. refund_requests
CREATE TABLE IF NOT EXISTS refund_requests (
  id TEXT PRIMARY KEY,
  booking_request_id TEXT NOT NULL REFERENCES booking_requests(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  reason TEXT NOT NULL,
  requested_by_id TEXT,
  approved_by_id TEXT,
  approved_at TEXT,
  status TEXT NOT NULL DEFAULT 'REQUESTED',
  provider_refund_id TEXT,
  processed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rr_booking ON refund_requests(booking_request_id);

-- 18. notifications
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  booking_request_id TEXT,
  type TEXT NOT NULL DEFAULT 'GENERAL',
  channel TEXT NOT NULL DEFAULT 'IN_APP',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TEXT,
  sent_at TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_profile ON notifications(profile_id);

-- 19. support_tickets
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  booking_request_id TEXT,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  assigned_to TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_st_status ON support_tickets(status);

-- 20. testimonials
CREATE TABLE IF NOT EXISTS testimonials (
  id TEXT PRIMARY KEY,
  speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
  booking_request_id TEXT,
  customer_name TEXT NOT NULL,
  customer_role TEXT,
  rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
  body TEXT NOT NULL,
  is_published INTEGER NOT NULL DEFAULT 0,
  approved_by_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_published ON testimonials(is_published);

-- 21. admin_activity_logs
CREATE TABLE IF NOT EXISTS admin_activity_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  resource_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aal_resource ON admin_activity_logs(resource);
CREATE INDEX IF NOT EXISTS idx_aal_created ON admin_activity_logs(created_at);

-- 22. platform_settings
CREATE TABLE IF NOT EXISTS platform_settings (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  value_json TEXT NOT NULL,
  description TEXT,
  updated_by_id TEXT,
  updated_at TEXT NOT NULL
);

-- 23. consent_records
CREATE TABLE IF NOT EXISTS consent_records (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  booking_request_id TEXT,
  type TEXT NOT NULL,
  granted INTEGER NOT NULL,
  policy_version TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cr_profile ON consent_records(profile_id);
CREATE INDEX IF NOT EXISTS idx_cr_booking ON consent_records(booking_request_id);
`;

export function getDb(customPath = config.dbPath) {
  if (dbInstance) return dbInstance;
  if (customPath !== ':memory:') {
    fs.mkdirSync(path.dirname(customPath), { recursive: true });
  }
  const db = new DatabaseSync(customPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      db.exec('PRAGMA journal_mode = DELETE;');
    }
    db.exec(SCHEMA_SQL);
    applyMigrations(db);
    dbInstance = db;
    return dbInstance;
  } catch (err) {
    try { db.close(); } catch { /* ignore */ }
    throw err;
  }
}

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function applyMigrations(db) {
  // Profiles: MFA + pending secret + replay guard + token revocation + brute-force lockout + deactivation
  ensureColumn(db, 'profiles', 'mfa_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'profiles', 'mfa_secret', 'TEXT');
  ensureColumn(db, 'profiles', 'mfa_pending_secret', 'TEXT');
  ensureColumn(db, 'profiles', 'mfa_last_step', 'INTEGER');
  ensureColumn(db, 'profiles', 'token_version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'profiles', 'failed_login_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'profiles', 'locked_until', 'TEXT');
  ensureColumn(db, 'profiles', 'deactivated_at', 'TEXT');

  // Revoked JWT JTIs (exact single-session logout invalidation)
  db.exec(`
    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,
      profile_id TEXT,
      expires_at INTEGER NOT NULL,
      revoked_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rt_expires ON revoked_tokens(expires_at);
  `);

  // Speakers: full curated profile + admin-only private notes/contacts + soft delete
  ensureColumn(db, 'speakers', 'is_tedx_speaker', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'speakers', 'tedx_talks', 'TEXT');
  ensureColumn(db, 'speakers', 'years_of_experience', 'INTEGER NOT NULL DEFAULT 10');
  ensureColumn(db, 'speakers', 'education', 'TEXT');
  ensureColumn(db, 'speakers', 'organizations_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'speakers', 'audience_types_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'speakers', 'previous_engagements_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'speakers', 'website_url', 'TEXT');
  ensureColumn(db, 'speakers', 'social_links_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'speakers', 'public_contact_email', 'TEXT');
  ensureColumn(db, 'speakers', 'admin_contact_email', 'TEXT');
  ensureColumn(db, 'speakers', 'admin_contact_phone', 'TEXT');
  ensureColumn(db, 'speakers', 'admin_pricing_notes', 'TEXT');
  ensureColumn(db, 'speakers', 'soft_deleted_at', 'TEXT');
  ensureColumn(db, 'speakers', 'state', 'TEXT');

  // Booking requests: full multi-step brief fields
  ensureColumn(db, 'booking_requests', 'organization_name', 'TEXT');
  ensureColumn(db, 'booking_requests', 'event_description', 'TEXT');
  ensureColumn(db, 'booking_requests', 'alternative_dates', 'TEXT');
  ensureColumn(db, 'booking_requests', 'preferred_time', 'TEXT');
  ensureColumn(db, 'booking_requests', 'event_mode', "TEXT NOT NULL DEFAULT 'offline'");
  ensureColumn(db, 'booking_requests', 'venue_state', 'TEXT');

  // Availability: richer status (AVAILABLE / TENTATIVE / UNAVAILABLE / CONFIRMED)
  ensureColumn(db, 'speaker_availability', 'status', "TEXT NOT NULL DEFAULT 'AVAILABLE'");

  // Payment requests: QR manual UPI UTR reference tracking
  ensureColumn(db, 'payment_requests', 'utr_reference', 'TEXT');
  ensureColumn(db, 'payment_requests', 'utr_submitted_at', 'TEXT');

  // Refunds: 10% post-payment cancellation deduction breakdown
  ensureColumn(db, 'refund_requests', 'gross_amount', 'REAL');
  ensureColumn(db, 'refund_requests', 'cancellation_fee', 'REAL NOT NULL DEFAULT 0');

  // Security, Auth, Controlled Speaker Updates & CMS tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS otp_tokens (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'login_verify',
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      used_at TEXT,
      invalidated_at TEXT,
      expires_at TEXT NOT NULL,
      ip_address TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_otp_identifier ON otp_tokens(identifier, purpose);

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      used_at TEXT,
      expires_at TEXT NOT NULL,
      ip_address TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prt_profile ON password_reset_tokens(profile_id);

    CREATE TABLE IF NOT EXISTS security_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'LOW',
      ip_address TEXT,
      user_id TEXT,
      email TEXT,
      path TEXT,
      details_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_se_created ON security_events(created_at);
    CREATE INDEX IF NOT EXISTS idx_se_type ON security_events(event_type);

    CREATE TABLE IF NOT EXISTS speaker_update_requests (
      id TEXT PRIMARY KEY,
      speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      admin_note TEXT,
      reviewed_by_id TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS site_content (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      section TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_by_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS speaker_applications (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
      speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      headline TEXT NOT NULL,
      short_bio TEXT NOT NULL,
      city TEXT,
      state TEXT,
      categories_json TEXT NOT NULL DEFAULT '[]',
      expertise_areas_json TEXT NOT NULL DEFAULT '[]',
      languages_json TEXT NOT NULL DEFAULT '["English"]',
      years_of_experience INTEGER NOT NULL DEFAULT 0,
      fee_range_min REAL,
      fee_range_max REAL,
      website_url TEXT,
      photo_url TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      admin_note TEXT,
      reviewed_by_id TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sp_app_status ON speaker_applications(status);
  `);

  // Speaker applications: profile picture uploaded during Sign Up (must run after CREATE TABLE)
  ensureColumn(db, 'speaker_applications', 'photo_url', 'TEXT');

  // Speakers: hourly rate, opt-in public payment info, and encrypted private payout credentials
  ensureColumn(db, 'speakers', 'hourly_rate', 'REAL');
  ensureColumn(db, 'speakers', 'public_payment_details', 'TEXT');
  ensureColumn(db, 'speakers', 'show_public_payment_details', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'speakers', 'payout_upi_id', 'TEXT');
  ensureColumn(db, 'speakers', 'payout_account_holder', 'TEXT');
  ensureColumn(db, 'speakers', 'payout_bank_name', 'TEXT');
  ensureColumn(db, 'speakers', 'payout_account_number', 'TEXT');
  ensureColumn(db, 'speakers', 'payout_ifsc', 'TEXT');

  // Admin Availability & Speaker Cancellation Penalty Ledger
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_availability (
      id TEXT PRIMARY KEY,
      admin_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      public_note TEXT,
      note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_admin_avail_date ON admin_availability(date);

    CREATE TABLE IF NOT EXISTS speaker_penalties (
      id TEXT PRIMARY KEY,
      speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
      booking_request_id TEXT NOT NULL REFERENCES booking_requests(id) ON DELETE CASCADE,
      allocation_id TEXT,
      base_charge REAL NOT NULL,
      penalty_percent REAL NOT NULL DEFAULT 10,
      penalty_amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_by_id TEXT,
      resolved_by_id TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sp_penalties_speaker ON speaker_penalties(speaker_id);
    CREATE INDEX IF NOT EXISTS idx_sp_penalties_booking ON speaker_penalties(booking_request_id);
  `);

  // Reversible field-level encryption registry & metadata (stores METHOD + metadata only — NEVER raw keys!)
  db.exec(`
    CREATE TABLE IF NOT EXISTS encryption_key_registry (
      key_id TEXT PRIMARY KEY,
      algorithm TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT 'v1',
      mode TEXT NOT NULL DEFAULT 'GCM',
      is_decryptable INTEGER NOT NULL DEFAULT 1,
      key_length_bits INTEGER NOT NULL DEFAULT 256,
      iv_length_bytes INTEGER NOT NULL DEFAULT 12,
      tag_length_bytes INTEGER NOT NULL DEFAULT 16,
      aad_binding TEXT,
      key_storage TEXT NOT NULL DEFAULT 'ENV:DATA_ENCRYPTION_KEY',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      notes TEXT,
      created_at TEXT NOT NULL,
      rotated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS encryption_metadata (
      id TEXT PRIMARY KEY,
      table_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      column_name TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      key_id TEXT NOT NULL,
      envelope_version TEXT NOT NULL DEFAULT 'v1',
      is_decryptable INTEGER NOT NULL DEFAULT 1,
      purpose TEXT NOT NULL DEFAULT 'pii_at_rest',
      encrypted_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(table_name, record_id, column_name)
    );
    CREATE INDEX IF NOT EXISTS idx_enc_meta_table_col ON encryption_metadata(table_name, column_name);
  `);
  ensureEncryptionKeyRegistry(db);

  // ========================================================================
  // Migration 005: Quotation Workflow, Manual Payments, Refunds, Sub-Admins & Emails
  // ========================================================================
  ensureColumn(db, 'speakers', 'industries_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'speakers', 'awards_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'speakers', 'preferred_formats_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'speakers', 'availability_label', "TEXT NOT NULL DEFAULT 'Available on Request'");
  ensureColumn(db, 'speakers', 'event_modes_json', "TEXT NOT NULL DEFAULT '[\"offline\",\"online\"]'");
  ensureColumn(db, 'speakers', 'is_featured', 'INTEGER NOT NULL DEFAULT 0');

  ensureColumn(db, 'booking_requests', 'request_source', "TEXT NOT NULL DEFAULT 'DIRECT'");
  ensureColumn(db, 'payment_requests', 'quotation_id', 'TEXT');
  ensureColumn(db, 'payment_requests', 'expected_amount', 'REAL');
  ensureColumn(db, 'payment_requests', 'amount_received', 'REAL');
  ensureColumn(db, 'payment_requests', 'payment_date', 'TEXT');
  ensureColumn(db, 'payment_requests', 'transaction_reference', 'TEXT');
  ensureColumn(db, 'payment_requests', 'verified_by_id', 'TEXT');
  ensureColumn(db, 'payment_requests', 'verified_at', 'TEXT');
  ensureColumn(db, 'payment_requests', 'admin_remarks', 'TEXT');
  ensureColumn(db, 'payment_requests', 'proof_url', 'TEXT');

  ensureColumn(db, 'refund_requests', 'payment_id', 'TEXT');
  ensureColumn(db, 'refund_requests', 'requested_amount', 'REAL');
  ensureColumn(db, 'refund_requests', 'approved_amount', 'REAL');
  ensureColumn(db, 'refund_requests', 'refund_txn_ref', 'TEXT');
  ensureColumn(db, 'refund_requests', 'description', 'TEXT');
  ensureColumn(db, 'refund_requests', 'attachment_url', 'TEXT');
  ensureColumn(db, 'refund_requests', 'admin_notes', 'TEXT');
  ensureColumn(db, 'refund_requests', 'assigned_admin_id', 'TEXT');
  ensureColumn(db, 'refund_requests', 'updated_at', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS permissions (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT
    );

    CREATE TABLE IF NOT EXISTS sub_admin_permissions (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      permission_key TEXT NOT NULL REFERENCES permissions(key) ON DELETE CASCADE,
      granted INTEGER NOT NULL DEFAULT 0,
      updated_by_id TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(profile_id, permission_key)
    );
    CREATE INDEX IF NOT EXISTS idx_sap_profile ON sub_admin_permissions(profile_id);

    CREATE TABLE IF NOT EXISTS quotation_requests (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      customer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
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
      event_duration_min INTEGER,
      expected_audience INTEGER,
      topic_required TEXT,
      additional_requirements TEXT,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'Pending Admin Review',
      assigned_admin_id TEXT,
      booking_request_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_qr_customer ON quotation_requests(customer_id);
    CREATE INDEX IF NOT EXISTS idx_qr_status ON quotation_requests(status);

    CREATE TABLE IF NOT EXISTS quotation_request_speakers (
      id TEXT PRIMARY KEY,
      quotation_request_id TEXT NOT NULL REFERENCES quotation_requests(id) ON DELETE CASCADE,
      speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
      UNIQUE(quotation_request_id, speaker_id)
    );

    CREATE TABLE IF NOT EXISTS quotations (
      id TEXT PRIMARY KEY,
      quotation_number TEXT NOT NULL UNIQUE,
      quotation_request_id TEXT REFERENCES quotation_requests(id) ON DELETE SET NULL,
      customer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
      booking_request_id TEXT,
      event_name TEXT NOT NULL,
      event_type TEXT,
      event_date TEXT,
      event_location TEXT,
      event_mode TEXT,
      speaker_fee REAL NOT NULL DEFAULT 0,
      travel_charges REAL NOT NULL DEFAULT 0,
      accommodation_charges REAL NOT NULL DEFAULT 0,
      other_charges REAL NOT NULL DEFAULT 0,
      tax_percent REAL NOT NULL DEFAULT 18,
      tax_amount REAL NOT NULL DEFAULT 0,
      final_amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'INR',
      validity_date TEXT,
      terms TEXT,
      additional_instructions TEXT,
      status TEXT NOT NULL DEFAULT 'Draft',
      sent_at TEXT,
      viewed_at TEXT,
      responded_at TEXT,
      customer_note TEXT,
      created_by_id TEXT,
      updated_by_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_q_customer ON quotations(customer_id);
    CREATE INDEX IF NOT EXISTS idx_q_status ON quotations(status);

    CREATE TABLE IF NOT EXISTS quotation_items (
      id TEXT PRIMARY KEY,
      quotation_id TEXT NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'fee',
      amount REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS quotation_status_history (
      id TEXT PRIMARY KEY,
      quotation_id TEXT,
      quotation_request_id TEXT,
      from_status TEXT,
      to_status TEXT NOT NULL,
      actor_id TEXT,
      actor_role TEXT,
      remarks TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_qsh_qid ON quotation_status_history(quotation_id);
    CREATE INDEX IF NOT EXISTS idx_qsh_qrid ON quotation_status_history(quotation_request_id);

    CREATE TABLE IF NOT EXISTS payment_instruction_requests (
      id TEXT PRIMARY KEY,
      booking_request_id TEXT NOT NULL REFERENCES booking_requests(id) ON DELETE CASCADE,
      quotation_id TEXT,
      customer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      expected_amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'INR',
      customer_care_email TEXT,
      customer_care_phone TEXT,
      organization_name TEXT,
      accepted_methods TEXT,
      instructions TEXT,
      status TEXT NOT NULL DEFAULT 'SENT',
      email_sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_verification_history (
      id TEXT PRIMARY KEY,
      payment_request_id TEXT NOT NULL REFERENCES payment_requests(id) ON DELETE CASCADE,
      booking_request_id TEXT,
      from_status TEXT,
      to_status TEXT NOT NULL,
      amount_received REAL,
      payment_method TEXT,
      transaction_reference TEXT,
      remarks TEXT,
      actor_id TEXT,
      actor_role TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pvh_pr ON payment_verification_history(payment_request_id);

    CREATE TABLE IF NOT EXISTS payment_attachments (
      id TEXT PRIMARY KEY,
      payment_request_id TEXT,
      refund_request_id TEXT,
      booking_request_id TEXT,
      speaker_id TEXT,
      uploaded_by_id TEXT,
      file_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'payment_proof',
      is_private INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refund_status_history (
      id TEXT PRIMARY KEY,
      refund_request_id TEXT NOT NULL REFERENCES refund_requests(id) ON DELETE CASCADE,
      booking_request_id TEXT,
      from_status TEXT,
      to_status TEXT NOT NULL,
      actor_id TEXT,
      actor_role TEXT,
      remarks TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rsh_rr ON refund_status_history(refund_request_id);

    CREATE TABLE IF NOT EXISTS email_templates (
      id TEXT PRIMARY KEY,
      template_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_text TEXT NOT NULL,
      updated_by_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_logs (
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
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_el_status ON email_logs(status);
    CREATE INDEX IF NOT EXISTS idx_el_created ON email_logs(created_at);
  `);
}

export function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function runInTransaction(fn) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error if connection already closed
    }
    throw err;
  }
}

export function nowIso() {
  return new Date().toISOString();
}
