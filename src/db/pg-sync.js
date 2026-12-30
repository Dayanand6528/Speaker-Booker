import { config } from '../config.js';
import { getDb, nowIso } from './database.js';
import { seedDatabase, ensurePlatformSeedData } from './seed.js';
import { pgQuery, pgTransaction, resolvePgConfig } from './pg-client.js';
import { AppError } from '../utils/http.js';
import { logSecurityEvent } from '../utils/security.js';

// All persistent tables replicated row-by-row to Supabase PostgreSQL public.app_records
// (with real-time dual mirror into public.profiles & public.user_roles).
export const SYNC_TABLES = {
  profiles: 'id',
  user_roles: 'id',
  revoked_tokens: 'jti',
  speakers: 'id',
  speaker_categories: 'id',
  speaker_category_relations: 'id',
  speaker_expertise: 'id',
  speaker_achievements: 'id',
  speaker_media: 'id',
  speaker_availability: 'id',
  speaker_applications: 'id',
  speaker_update_requests: 'id',
  speaker_penalties: 'id',
  admin_availability: 'id',
  booking_requests: 'id',
  booking_request_requirements: 'id',
  booking_speaker_allocations: 'id',
  booking_status_history: 'id',
  payment_requests: 'id',
  payment_transactions: 'id',
  invoices: 'id',
  refund_requests: 'id',
  notifications: 'id',
  support_tickets: 'id',
  testimonials: 'id',
  admin_activity_logs: 'id',
  platform_settings: 'id',
  consent_records: 'id',
  otp_tokens: 'id',
  password_reset_tokens: 'id',
  security_events: 'id',
  site_content: 'id',
  encryption_key_registry: 'key_id',
  encryption_metadata: 'id',
  permissions: 'key',
  sub_admin_permissions: 'id',
  quotation_requests: 'id',
  quotation_request_speakers: 'id',
  quotations: 'id',
  quotation_items: 'id',
  quotation_status_history: 'id',
  payment_instruction_requests: 'id',
  payment_verification_history: 'id',
  payment_attachments: 'id',
  refund_status_history: 'id',
  email_templates: 'id',
  email_logs: 'id',
};

const TABLE_NAMES = Object.keys(SYNC_TABLES);
const columnsCache = new Map();

export function isPgSyncEnabled() {
  if (config.disablePgSync) return false;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return false;
  if (config.dbPath === ':memory:') return false;
  return Boolean(resolvePgConfig());
}

function getTableColumns(db, table) {
  let cols = columnsCache.get(table);
  if (!cols) {
    cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    columnsCache.set(table, cols);
  }
  return cols;
}

export function installSyncTriggers(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _sync_control (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    INSERT OR IGNORE INTO _sync_control (key, value) VALUES ('applying', '0');
    INSERT OR IGNORE INTO _sync_control (key, value) VALUES ('last_seq', '0');
    INSERT OR IGNORE INTO _sync_control (key, value) VALUES ('allow_profile_delete_id', '');

    CREATE TABLE IF NOT EXISTS _sync_outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      op TEXT NOT NULL,
      allow_profile_delete INTEGER NOT NULL DEFAULT 0
    );
  `);

  for (const [table, pk] of Object.entries(SYNC_TABLES)) {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
    if (!exists) continue;
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS _trg_sync_ins_${table}
      AFTER INSERT ON ${table}
      WHEN (SELECT value FROM _sync_control WHERE key = 'applying') = '0'
      BEGIN
        INSERT INTO _sync_outbox (table_name, row_id, op, allow_profile_delete)
        VALUES ('${table}', CAST(NEW.${pk} AS TEXT), 'UPSERT', 0);
      END;

      CREATE TRIGGER IF NOT EXISTS _trg_sync_upd_${table}
      AFTER UPDATE ON ${table}
      WHEN (SELECT value FROM _sync_control WHERE key = 'applying') = '0'
      BEGIN
        INSERT INTO _sync_outbox (table_name, row_id, op, allow_profile_delete)
        VALUES ('${table}', CAST(NEW.${pk} AS TEXT), 'UPSERT', 0);
      END;

      CREATE TRIGGER IF NOT EXISTS _trg_sync_del_${table}
      AFTER DELETE ON ${table}
      WHEN (SELECT value FROM _sync_control WHERE key = 'applying') = '0'
      BEGIN
        INSERT INTO _sync_outbox (table_name, row_id, op, allow_profile_delete)
        VALUES (
          '${table}',
          CAST(OLD.${pk} AS TEXT),
          'DELETE',
          ${table === 'profiles' ? "CASE WHEN (SELECT value FROM _sync_control WHERE key = 'allow_profile_delete_id') = CAST(OLD.id AS TEXT) THEN 1 ELSE 0 END" : '0'}
        );
      END;
    `);
  }
}

export function allowOwnerProfileDelete(tx, profileId) {
  const hasCtrl = tx.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_sync_control'").get();
  if (!hasCtrl) return;
  tx.prepare("UPDATE _sync_control SET value = ? WHERE key = 'allow_profile_delete_id'").run(String(profileId));
}

export function clearOwnerProfileDelete(tx) {
  const hasCtrl = tx.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_sync_control'").get();
  if (!hasCtrl) return;
  tx.prepare("UPDATE _sync_control SET value = '' WHERE key = 'allow_profile_delete_id'").run();
}

function getLastSeq(db) {
  const row = db.prepare("SELECT value FROM _sync_control WHERE key = 'last_seq'").get();
  return Number(row?.value || 0);
}

function setLastSeq(db, seq) {
  db.prepare("UPDATE _sync_control SET value = ? WHERE key = 'last_seq'").run(String(seq));
}

function setApplying(db, flag) {
  db.prepare("UPDATE _sync_control SET value = ? WHERE key = 'applying'").run(flag ? '1' : '0');
}

function applyPulledRows(db, rows) {
  if (!rows.length) return 0;
  let maxSeq = getLastSeq(db);
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  setApplying(db, true);
  try {
    for (const r of rows) {
      const table = r.table_name;
      const pk = SYNC_TABLES[table];
      const seq = Number(r.sync_seq || 0);
      if (seq > maxSeq) maxSeq = seq;
      if (!pk) continue;

      if (r.op === 'DELETE') {
        db.prepare(`DELETE FROM ${table} WHERE ${pk} = ?`).run(r.row_id);
        continue;
      }

      const data = r.data_json && typeof r.data_json === 'object' ? r.data_json : null;
      if (!data) continue;
      const validCols = getTableColumns(db, table);
      const cols = Object.keys(data).filter((c) => validCols.includes(c));
      if (!cols.length) continue;

      const placeholders = cols.map(() => '?').join(', ');
      const values = cols.map((c) => (data[c] === undefined ? null : data[c]));
      db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`).run(...values);
    }
    setLastSeq(db, maxSeq);
    setApplying(db, false);
    db.exec('COMMIT;');
  } catch (err) {
    try { setApplying(db, false); } catch { /* ignore */ }
    try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  return rows.length;
}

let inFlightPull = null;
let bootstrapped = false;
let inFlightBootstrap = null;
let syncAvailable = false;

export function isPgSyncActive() {
  return isPgSyncEnabled() && syncAvailable;
}

export async function pullSyncDelta() {
  if (!isPgSyncEnabled()) return 0;
  if (inFlightPull) return inFlightPull;

  inFlightPull = (async () => {
    const db = getDb();
    let total = 0;
    while (true) {
      const lastSeq = getLastSeq(db);
      const { rows } = await pgQuery(
        `SELECT table_name, row_id, op, data_json, sync_seq
         FROM public.app_records
         WHERE sync_seq > $1
         ORDER BY sync_seq ASC
         LIMIT 2000`,
        [lastSeq]
      );
      if (!rows.length) break;
      total += applyPulledRows(db, rows);
      if (rows.length < 2000) break;
    }
    return total;
  })();

  try {
    return await inFlightPull;
  } finally {
    inFlightPull = null;
  }
}

async function mirrorProfileToRelational(q, data) {
  if (!data || !data.id || !data.email) return;
  await q(
    `INSERT INTO public.profiles (
      id, email, password_hash, full_name, phone, avatar_url, business_name, company_name,
      job_title, organization, bio, timezone, headline, tagline, website_url, linkedin_url,
      twitter_url, youtube_url, instagram_url, is_email_verified, is_phone_verified,
      mfa_enabled, mfa_secret, mfa_pending_secret, mfa_last_step, token_version,
      failed_login_count, locked_until, user_status, deactivated_at, last_login_at,
      created_at, updated_at
    ) VALUES (
      $1::uuid, $2, $3, $4, $5, $6, $7, $8,
      $9, $10, $11, COALESCE($12, 'Asia/Kolkata'), $13, $14, $15, $16,
      $17, $18, $19, COALESCE($20::boolean, false), COALESCE($21::boolean, false),
      COALESCE($22::boolean, false), $23, $24, $25::bigint, COALESCE($26::int, 1),
      COALESCE($27::int, 0), $28::timestamptz, COALESCE($29, 'ACTIVE'), $30::timestamptz, $31::timestamptz,
      COALESCE($32::timestamptz, now()), COALESCE($33::timestamptz, now())
    )
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      password_hash = EXCLUDED.password_hash,
      full_name = EXCLUDED.full_name,
      phone = EXCLUDED.phone,
      avatar_url = EXCLUDED.avatar_url,
      business_name = EXCLUDED.business_name,
      company_name = EXCLUDED.company_name,
      job_title = EXCLUDED.job_title,
      organization = EXCLUDED.organization,
      bio = EXCLUDED.bio,
      timezone = EXCLUDED.timezone,
      headline = EXCLUDED.headline,
      tagline = EXCLUDED.tagline,
      website_url = EXCLUDED.website_url,
      linkedin_url = EXCLUDED.linkedin_url,
      twitter_url = EXCLUDED.twitter_url,
      youtube_url = EXCLUDED.youtube_url,
      instagram_url = EXCLUDED.instagram_url,
      is_email_verified = EXCLUDED.is_email_verified,
      is_phone_verified = EXCLUDED.is_phone_verified,
      mfa_enabled = EXCLUDED.mfa_enabled,
      mfa_secret = EXCLUDED.mfa_secret,
      mfa_pending_secret = EXCLUDED.mfa_pending_secret,
      mfa_last_step = EXCLUDED.mfa_last_step,
      token_version = EXCLUDED.token_version,
      failed_login_count = EXCLUDED.failed_login_count,
      locked_until = EXCLUDED.locked_until,
      user_status = EXCLUDED.user_status,
      deactivated_at = EXCLUDED.deactivated_at,
      last_login_at = EXCLUDED.last_login_at,
      updated_at = EXCLUDED.updated_at`,
    [
      data.id, data.email, data.password_hash ?? null, data.full_name || 'User', data.phone ?? null,
      data.avatar_url ?? null, data.business_name ?? null, data.company_name ?? null,
      data.job_title ?? null, data.organization ?? null, data.bio ?? null, data.timezone ?? 'Asia/Kolkata',
      data.headline ?? null, data.tagline ?? null, data.website_url ?? null, data.linkedin_url ?? null,
      data.twitter_url ?? null, data.youtube_url ?? null, data.instagram_url ?? null,
      Boolean(data.is_email_verified), Boolean(data.is_phone_verified),
      Boolean(data.mfa_enabled), data.mfa_secret ?? null, data.mfa_pending_secret ?? null,
      data.mfa_last_step ?? null, data.token_version ?? 1,
      data.failed_login_count ?? 0, data.locked_until ?? null,
      data.user_status || 'ACTIVE', data.deactivated_at ?? null, data.last_login_at ?? null,
      data.created_at ?? nowIso(), data.updated_at ?? nowIso(),
    ]
  );
}

async function mirrorUserRoleToRelational(q, data) {
  if (!data || !data.id || !data.profile_id || !data.role) return;
  await q(
    `INSERT INTO public.user_roles (id, profile_id, role, is_active, assigned_by_id, assigned_at, revoked_at)
     VALUES ($1::uuid, $2::uuid, $3, COALESCE($4::boolean, true), $5::uuid, COALESCE($6::timestamptz, now()), $7::timestamptz)
     ON CONFLICT (id) DO UPDATE SET
       is_active = EXCLUDED.is_active,
       assigned_by_id = EXCLUDED.assigned_by_id,
       revoked_at = EXCLUDED.revoked_at`,
    [
      data.id, data.profile_id, data.role, Boolean(data.is_active),
      data.assigned_by_id ?? null, data.assigned_at ?? nowIso(), data.revoked_at ?? null,
    ]
  );
}

let inFlightFlush = Promise.resolve();

export async function flushSyncOutbox({ conflictMode = 'upsert' } = {}) {
  if (!isPgSyncEnabled()) return { flushed: 0 };

  const task = async () => {
    const db = getDb();
    const outboxRows = db.prepare(
      'SELECT seq, table_name, row_id, op, allow_profile_delete FROM _sync_outbox ORDER BY seq ASC'
    ).all();
    if (!outboxRows.length) return { flushed: 0 };

    const maxSeq = outboxRows[outboxRows.length - 1].seq;
    // Collapse duplicates per (table_name, row_id), keeping latest op and preserving allow_profile_delete
    const latest = new Map();
    for (const row of outboxRows) {
      const key = `${row.table_name}:${row.row_id}`;
      const prev = latest.get(key);
      latest.set(key, {
        table_name: row.table_name,
        row_id: row.row_id,
        op: row.op,
        allow_profile_delete: Boolean(prev?.allow_profile_delete || row.allow_profile_delete),
      });
    }

    const mutations = [];
    for (const entry of latest.values()) {
      const pk = SYNC_TABLES[entry.table_name];
      if (!pk) continue;

      if (entry.op === 'DELETE') {
        if (entry.table_name === 'profiles' && !entry.allow_profile_delete) {
          logSecurityEvent(db, {
            eventType: 'UNAUTHORIZED_PROFILE_DELETE_BLOCKED',
            severity: 'CRITICAL',
            details: { rowId: entry.row_id },
          });
          continue;
        }
        mutations.push({ ...entry, data: null });
      } else {
        const current = db.prepare(`SELECT * FROM ${entry.table_name} WHERE ${pk} = ?`).get(entry.row_id);
        if (!current) continue;
        mutations.push({ ...entry, data: { ...current } });
      }
    }

    if (!mutations.length) {
      db.prepare('DELETE FROM _sync_outbox WHERE seq <= ?').run(maxSeq);
      return { flushed: 0 };
    }

    // Order profile upserts before user_roles for FK satisfaction in public.*
    mutations.sort((a, b) => {
      const rank = (m) => {
        if (m.op === 'DELETE' && m.table_name === 'user_roles') return 0;
        if (m.op === 'DELETE' && m.table_name === 'profiles') return 9;
        if (m.table_name === 'profiles') return 1;
        if (m.table_name === 'user_roles') return 2;
        return 3;
      };
      return rank(a) - rank(b);
    });

    try {
      await pgTransaction(async (q) => {
        for (const m of mutations) {
          if (conflictMode === 'ignore') {
            await q(
              `INSERT INTO public.app_records (table_name, row_id, op, data_json, sync_seq, updated_at)
               VALUES ($1, $2, $3, $4::jsonb, nextval(pg_get_serial_sequence('public.app_records', 'sync_seq')), now())
               ON CONFLICT (table_name, row_id) DO NOTHING`,
              [m.table_name, m.row_id, m.op, m.data]
            );
          } else {
            await q(
              `INSERT INTO public.app_records (table_name, row_id, op, data_json, sync_seq, updated_at)
               VALUES ($1, $2, $3, $4::jsonb, nextval(pg_get_serial_sequence('public.app_records', 'sync_seq')), now())
               ON CONFLICT (table_name, row_id) DO UPDATE SET
                 op = EXCLUDED.op,
                 data_json = EXCLUDED.data_json,
                 sync_seq = nextval(pg_get_serial_sequence('public.app_records', 'sync_seq')),
                 updated_at = now()`,
              [m.table_name, m.row_id, m.op, m.data]
            );
          }

          if (m.table_name === 'profiles') {
            if (m.op === 'DELETE' && m.allow_profile_delete) {
              await q('DELETE FROM public.profiles WHERE id = $1::uuid', [m.row_id]).catch(() => {});
            } else if (m.op === 'UPSERT' && m.data) {
              await mirrorProfileToRelational(q, m.data);
            }
          } else if (m.table_name === 'user_roles') {
            if (m.op === 'DELETE') {
              await q('DELETE FROM public.user_roles WHERE id = $1::uuid', [m.row_id]).catch(() => {});
            } else if (m.op === 'UPSERT' && m.data) {
              await mirrorUserRoleToRelational(q, m.data);
            }
          }
        }
      });

      db.prepare('DELETE FROM _sync_outbox WHERE seq <= ?').run(maxSeq);
      return { flushed: mutations.length };
    } catch (err) {
      if (err?.code === '23505') {
        // Unique constraint race (e.g. two containers registered the exact same email simultaneously)
        db.exec('PRAGMA foreign_keys = OFF;');
        db.exec('BEGIN IMMEDIATE;');
        setApplying(db, true);
        try {
          for (const m of mutations) {
            if (
              m.op === 'UPSERT' &&
              ['profiles', 'user_roles', 'consent_records', 'speaker_applications', 'speakers'].includes(m.table_name)
            ) {
              const pk = SYNC_TABLES[m.table_name];
              db.prepare(`DELETE FROM ${m.table_name} WHERE ${pk} = ?`).run(m.row_id);
            }
          }
          db.prepare('DELETE FROM _sync_outbox WHERE seq <= ?').run(maxSeq);
          setApplying(db, false);
          db.exec('COMMIT;');
        } catch {
          try { setApplying(db, false); } catch { /* ignore */ }
          try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        } finally {
          db.exec('PRAGMA foreign_keys = ON;');
        }
        await pullSyncDelta().catch(() => {});
        throw new AppError(409, 'An account with this email already exists');
      }
      throw err;
    }
  };

  const run = inFlightFlush.then(task, task);
  inFlightFlush = run.then(() => undefined, () => undefined);
  return run;
}

export function clearPendingOutbox() {
  if (!isPgSyncEnabled()) return;
  try {
    getDb().exec('DELETE FROM _sync_outbox;');
  } catch { /* ignore */ }
}

export async function ensurePgReady() {
  if (!isPgSyncEnabled()) return false;
  if (bootstrapped) return true;
  if (inFlightBootstrap) return inFlightBootstrap;

  inFlightBootstrap = (async () => {
    const db = getDb();
    installSyncTriggers(db);
    await pullSyncDelta();

    // Check whether Postgres already holds any profiles (never re-seed or overwrite real user IDs!)
    const { rows } = await pgQuery(
      "SELECT COUNT(*)::int AS cnt FROM public.app_records WHERE table_name = 'profiles' AND op = 'UPSERT'"
    );
    const pgProfileCount = Number(rows[0]?.cnt || 0);
    const localProfileCount = db.prepare('SELECT COUNT(*) AS c FROM profiles').get().c;

    if (pgProfileCount === 0 && localProfileCount > 0) {
      // Existing local DB has accounts not yet replicated to Postgres — push them safely (additive only!)
      db.exec('DELETE FROM _sync_outbox;');
      for (const [table, pk] of Object.entries(SYNC_TABLES)) {
        const allRows = db.prepare(`SELECT ${pk} AS rid FROM ${table}`).all();
        const ins = db.prepare("INSERT INTO _sync_outbox (table_name, row_id, op, allow_profile_delete) VALUES (?, ?, 'UPSERT', 0)");
        for (const row of allRows) {
          ins.run(table, String(row.rid));
        }
      }
      await flushSyncOutbox({ conflictMode: 'ignore' });
    } else if (pgProfileCount === 0 && localProfileCount === 0 && config.autoSeed) {
      seedDatabase({ force: false });
      await flushSyncOutbox({ conflictMode: 'ignore' });
      await pullSyncDelta();
    } else {
      // Ensure additive platform seed records (permissions, 17 email templates, 3 sub-admins, care settings)
      ensurePlatformSeedData(db);
      const pendingOutbox = db.prepare('SELECT COUNT(*) AS c FROM _sync_outbox').get().c;
      if (pendingOutbox > 0) {
        await flushSyncOutbox({ conflictMode: 'ignore' });
        await pullSyncDelta();
      }
    }

    syncAvailable = true;
    bootstrapped = true;
    return true;
  })();

  try {
    return await inFlightBootstrap;
  } finally {
    inFlightBootstrap = null;
  }
}

export function getSyncTableNames() {
  return [...TABLE_NAMES];
}
