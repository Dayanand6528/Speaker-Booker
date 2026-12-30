import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getDb, nowIso, runInTransaction } from '../db/database.js';
import { isPgSyncActive } from '../db/pg-sync.js';
import { AppError, getClientIp, sendJson, readJsonBody } from '../utils/http.js';
import { checkRateLimit } from '../utils/security.js';
import { requireString, optionalString, requireEnum, parseJsonSafe } from '../utils/validators.js';
import { getAuthUser, hasRole, requireRole } from '../middleware/auth.js';
import { requirePermission } from '../utils/permissions.js';
import { NOTIFICATION_TYPE, ROLES, USER_STATUS } from '../utils/constants.js';
import { createNotification, logAdminActivity } from '../utils/workflow.js';
import { getEmailProviderStatus } from '../utils/mailer.js';
import { decryptField, ENCRYPTION_ALGORITHM_LABEL, getEncryptionStatusSummary } from '../utils/encryption.js';
import { slugify, uuid } from '../utils/crypto.js';

export function registerAdminRoutes(router) {
  router.get('/api/health', async (_req, res) => {
    const db = getDb();
    const speakers = db.prepare('SELECT COUNT(*) AS c FROM speakers WHERE soft_deleted_at IS NULL').get().c;
    const bookings = db.prepare('SELECT COUNT(*) AS c FROM booking_requests').get().c;
    sendJson(res, 200, {
      status: 'ok',
      runtime: `Node.js ${process.version}`,
      database: isPgSyncActive() ? 'supabase-postgres' : 'sqlite',
      pgSynced: isPgSyncActive(),
      razorpayMode: config.isRazorpayLive ? 'live' : 'sandbox',
      supabaseConfigured: config.isSupabaseConfigured,
      supabaseProjectRef: config.supabaseProjectRef,
      postgresConfigured: config.isPostgresConfigured,
      encryptionAlgorithm: ENCRYPTION_ALGORITHM_LABEL,
      encryptionKeyId: config.dataEncryptionKeyId,
      redisConfigured: config.isRedisConfigured,
      redisCloudApiConfigured: config.isRedisCloudApiConfigured,
      speakers,
      bookings,
      timestamp: nowIso(),
    });
  });

  // Public site content (FAQs, announcements); Admin may pass ?all=true to see inactive items
  router.get('/api/content', async (req, res, { query }) => {
    const db = getDb();
    const section = query.get('section')?.trim() || '';
    const isAdmin = hasRole(getAuthUser(req), ROLES.SUPER_ADMIN);
    const includeAll = isAdmin && query.get('all') === 'true';
    const activeClause = includeAll ? '1 = 1' : 'is_active = 1';
    const rows = section
      ? db.prepare(`SELECT id, slug, section, title, body, is_active AS isActive, sort_order AS sortOrder FROM site_content WHERE ${activeClause} AND section = ? ORDER BY sort_order ASC`).all(section)
      : db.prepare(`SELECT id, slug, section, title, body, is_active AS isActive, sort_order AS sortOrder FROM site_content WHERE ${activeClause} ORDER BY section ASC, sort_order ASC`).all();
    sendJson(res, 200, { content: rows.map((r) => ({ ...r, isActive: Boolean(r.isActive) })) });
  });

  router.post('/api/admin/content', async (req, res) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const section = requireEnum(body.section, ['faq', 'announcement', 'highlight'], 'section');
    const title = requireString(body.title, 'title', { min: 3, max: 200 });
    const text = requireString(body.body, 'body', { min: 5, max: 2000 });
    const db = getDb();
    const id = uuid();
    const slug = `${section}-${slugify(title)}-${id.slice(0, 4)}`;
    const now = nowIso();
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM site_content WHERE section = ?').get(section).m;
    db.prepare(`INSERT INTO site_content (id, slug, section, title, body, is_active, sort_order, updated_by_id, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(
      id, slug, section, title, text, maxOrder + 1, admin.id, now
    );
    logAdminActivity(db, { actorId: admin.id, actorRole: admin.role, action: 'CONTENT_CREATED', resource: 'site_content', resourceId: id, after: { section, title } });
    sendJson(res, 201, { success: true, item: { id, slug, section, title, body: text, isActive: true } });
  });

  router.patch('/api/admin/content/:id', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const db = getDb();
    const existing = db.prepare('SELECT * FROM site_content WHERE id = ?').get(params.id);
    if (!existing) throw new AppError(404, 'Content item not found');

    const section = body.section !== undefined ? requireEnum(body.section, ['faq', 'announcement', 'highlight'], 'section') : existing.section;
    const title = body.title !== undefined ? requireString(body.title, 'title', { min: 3, max: 200 }) : existing.title;
    const text = body.body !== undefined ? requireString(body.body, 'body', { min: 5, max: 2000 }) : existing.body;
    const isActive = body.isActive === undefined ? existing.is_active : body.isActive ? 1 : 0;
    const now = nowIso();

    db.prepare(`UPDATE site_content SET section = ?, title = ?, body = ?, is_active = ?, updated_by_id = ?, updated_at = ? WHERE id = ?`).run(
      section, title, text, isActive, admin.id, now, params.id
    );
    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'CONTENT_UPDATED',
      resource: 'site_content',
      resourceId: params.id,
      before: { title: existing.title, isActive: Boolean(existing.is_active) },
      after: { section, title, isActive: Boolean(isActive) },
    });
    sendJson(res, 200, { success: true, item: { id: params.id, slug: existing.slug, section, title, body: text, isActive: Boolean(isActive), updatedAt: now } });
  });

  // Admin/Sub-Admin: secure speaker portrait image upload (validates PNG/JPEG/WebP magic bytes, max 3 MB)
  router.post('/api/admin/upload', async (req, res) => {
    const admin = requirePermission(req, 'speakers');
    checkRateLimit(`upload:${admin.id}`, { max: 30, windowMs: 10 * 60_000, db: getDb(), ip: getClientIp(req), userId: admin.id, path: '/api/admin/upload' });
    const body = await readJsonBody(req, 5 * 1024 * 1024);
    const dataUrl = requireString(body.dataUrl, 'dataUrl', { min: 30, max: 5 * 1024 * 1024 });
    const match = dataUrl.match(/^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw new AppError(400, 'Only base64 PNG, JPEG, or WebP images are supported');
    }
    const mime = match[1];
    const buffer = Buffer.from(match[3], 'base64');
    if (buffer.length > 3 * 1024 * 1024) {
      throw new AppError(413, 'Image exceeds 3 MB limit');
    }

    // Verify true magic bytes (never trust declared MIME type alone)
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isWebp = buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
    if ((mime === 'image/png' && !isPng) || (mime === 'image/jpeg' && !isJpeg) || (mime === 'image/webp' && !isWebp)) {
      throw new AppError(400, 'Uploaded file content does not match its declared image format');
    }

    const ext = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '.webp';
    const uploadDir = config.uploadsDir;
    fs.mkdirSync(uploadDir, { recursive: true });
    const filename = `speaker-${uuid()}${ext}`;
    fs.writeFileSync(path.join(uploadDir, filename), buffer);

    const url = `/uploads/${filename}`;
    logAdminActivity(getDb(), {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'SPEAKER_PHOTO_UPLOADED',
      resource: 'media',
      resourceId: filename,
      after: { url, bytes: buffer.length, mime },
    });
    sendJson(res, 201, { success: true, url });
  });

  router.delete('/api/admin/content/:id', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    db.prepare('DELETE FROM site_content WHERE id = ?').run(params.id);
    logAdminActivity(db, { actorId: admin.id, actorRole: admin.role, action: 'CONTENT_DELETED', resource: 'site_content', resourceId: params.id });
    sendJson(res, 200, { success: true });
  });

  router.get('/api/admin/settings', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    const rows = db.prepare('SELECT key, value_json AS valueJson, description, updated_at AS updatedAt FROM platform_settings ORDER BY key ASC').all();
    sendJson(res, 200, {
      settings: rows.map((r) => ({
        key: r.key,
        value: parseJsonSafe(r.valueJson, r.valueJson),
        description: r.description,
        updatedAt: r.updatedAt,
      })),
    });
  });

  router.put('/api/admin/settings', async (req, res) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const db = getDb();
    const now = nowIso();

    if (body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)) {
      const updated = {};
      runInTransaction((tx) => {
        for (const [k, v] of Object.entries(body.settings)) {
          const safeKey = String(k).trim().slice(0, 120);
          if (!/^[a-z0-9_]+$/i.test(safeKey)) continue;
          const existing = tx.prepare('SELECT id FROM platform_settings WHERE key = ?').get(safeKey);
          if (existing) {
            tx.prepare('UPDATE platform_settings SET value_json = ?, updated_by_id = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(v), admin.id, now, safeKey);
          } else {
            tx.prepare('INSERT INTO platform_settings (id, key, value_json, description, updated_by_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(uuid(), safeKey, JSON.stringify(v), null, admin.id, now);
          }
          updated[safeKey] = v;
        }
        logAdminActivity(tx, { actorId: admin.id, actorRole: admin.role, action: 'SETTINGS_BATCH_UPDATED', resource: 'platform_setting', resourceId: 'batch', after: updated });
      });
      sendJson(res, 200, { success: true, settings: updated, updatedAt: now });
      return;
    }

    const key = requireString(body.key, 'key', { min: 2, max: 120 });
    if (body.value === undefined) throw new AppError(400, 'value is required');
    const description = optionalString(body.description, 'description', 400);

    const existing = db.prepare('SELECT id FROM platform_settings WHERE key = ?').get(key);
    if (existing) {
      db.prepare('UPDATE platform_settings SET value_json = ?, description = COALESCE(?, description), updated_by_id = ?, updated_at = ? WHERE key = ?').run(
        JSON.stringify(body.value), description, admin.id, now, key
      );
    } else {
      db.prepare('INSERT INTO platform_settings (id, key, value_json, description, updated_by_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        uuid(), key, JSON.stringify(body.value), description, admin.id, now
      );
    }

    logAdminActivity(db, { actorId: admin.id, actorRole: admin.role, action: 'SETTING_UPDATED', resource: 'platform_setting', resourceId: key, after: { key, value: body.value } });
    sendJson(res, 200, { success: true, key, value: body.value, updatedAt: now });
  });

  router.get('/api/admin/users', async (req, res) => {
    requirePermission(req, 'customers');
    const db = getDb();
    const rows = db.prepare(`
      SELECT
        p.id, p.email, p.full_name AS fullName, p.company_name AS companyName,
        p.user_status AS userStatus, p.is_email_verified AS isEmailVerified,
        p.mfa_enabled AS mfaEnabled, p.failed_login_count AS failedLoginCount,
        p.last_login_at AS lastLoginAt, p.created_at AS createdAt,
        GROUP_CONCAT(ur.role) AS rolesCsv
      FROM profiles p
      LEFT JOIN user_roles ur ON ur.profile_id = p.id AND ur.is_active = 1
      GROUP BY p.id
      ORDER BY p.created_at DESC
    `).all().map((r) => ({
      id: r.id,
      email: r.email,
      fullName: r.fullName,
      companyName: r.companyName,
      userStatus: r.userStatus,
      isEmailVerified: Boolean(r.isEmailVerified),
      mfaEnabled: Boolean(r.mfaEnabled),
      failedLoginCount: r.failedLoginCount || 0,
      lastLoginAt: r.lastLoginAt,
      createdAt: r.createdAt,
      roles: r.rolesCsv ? r.rolesCsv.split(',') : [],
    }));
    sendJson(res, 200, { users: rows });
  });

  router.patch('/api/admin/users/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'customers');
    if (params.id === admin.id) {
      throw new AppError(400, 'Cannot modify your own Admin account status');
    }
    const body = await readJsonBody(req);
    const status = requireEnum(body.userStatus, USER_STATUS, 'userStatus');
    const db = getDb();
    const row = db.prepare('SELECT id, email, user_status FROM profiles WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'User not found');
    const targetRoles = db.prepare('SELECT role FROM user_roles WHERE profile_id = ? AND is_active = 1').all(params.id).map((r) => r.role);
    if (targetRoles.includes(ROLES.SUPER_ADMIN) && !admin.roles.includes(ROLES.SUPER_ADMIN)) {
      throw new AppError(403, 'Sub-admins cannot modify the primary Super Admin account.');
    }
    if (row.user_status === 'DELETED') {
      throw new AppError(400, 'This account was permanently deleted by its owner and cannot be reactivated.');
    }

    db.prepare('UPDATE profiles SET user_status = ?, token_version = COALESCE(token_version, 1) + CASE WHEN ? != \'ACTIVE\' THEN 1 ELSE 0 END, locked_until = NULL, failed_login_count = 0, updated_at = ? WHERE id = ?').run(status, status, nowIso(), params.id);
    logAdminActivity(db, { actorId: admin.id, actorRole: admin.role, action: 'USER_STATUS_UPDATED', resource: 'profile', resourceId: params.id, before: { userStatus: row.user_status }, after: { userStatus: status } });
    sendJson(res, 200, { success: true, userStatus: status });
  });

  // Admin: Gmail / Brevo SMTP configuration status (never exposes password)
  router.get('/api/admin/email-status', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    sendJson(res, 200, { email: getEmailProviderStatus() });
  });

  // Admin: Speaker post-approval cancellation penalties (10% fine ledger)
  router.get('/api/admin/speaker-penalties', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    const penalties = db.prepare(`
      SELECT p.id, p.speaker_id AS speakerId, p.booking_request_id AS bookingRequestId,
             p.base_charge AS baseCharge, p.penalty_percent AS penaltyPercent,
             p.penalty_amount AS penaltyAmount, p.currency, p.reason, p.status,
             p.resolved_at AS resolvedAt, p.created_at AS createdAt,
             s.display_name AS speakerName, b.reference AS bookingReference, b.event_name AS eventName
      FROM speaker_penalties p
      JOIN speakers s ON s.id = p.speaker_id
      JOIN booking_requests b ON b.id = p.booking_request_id
      ORDER BY p.created_at DESC
    `).all();
    sendJson(res, 200, { success: true, penalties });
  });

  router.patch('/api/admin/speaker-penalties/:id', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const nextStatus = requireEnum(body.status, ['PENDING', 'PAID', 'WAIVED'], 'status');
    const db = getDb();
    const existing = db.prepare('SELECT * FROM speaker_penalties WHERE id = ?').get(params.id);
    if (!existing) throw new AppError(404, 'Penalty record not found');
    const now = nowIso();
    const resolvedAt = ['PAID', 'WAIVED'].includes(nextStatus) ? now : null;
    db.prepare('UPDATE speaker_penalties SET status = ?, resolved_by_id = ?, resolved_at = ?, updated_at = ? WHERE id = ?')
      .run(nextStatus, resolvedAt ? admin.id : null, resolvedAt, now, params.id);
    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'SPEAKER_PENALTY_UPDATED',
      resource: 'speaker_penalty',
      resourceId: params.id,
      before: { status: existing.status },
      after: { status: nextStatus, penaltyAmount: existing.penalty_amount },
    });
    sendJson(res, 200, { success: true, status: nextStatus, resolvedAt });
  });

  // Admin: Field-level encryption metadata & method registry (NEVER returns raw master key!)
  router.get('/api/admin/encryption-status', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    sendJson(res, 200, {
      encryption: getEncryptionStatusSummary(db),
      supabase: {
        configured: config.isSupabaseConfigured,
        projectRef: config.supabaseProjectRef,
        url: config.supabaseUrl || null,
        postgresConfigured: config.isPostgresConfigured,
      },
    });
  });

  // Security Center logs (Admin ONLY — never exposed to ordinary users)
  router.get('/api/admin/security-events', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    const events = db.prepare(`
      SELECT id, event_type AS eventType, severity, ip_address AS ipAddress,
             user_id AS userId, email, path, details_json AS detailsJson, created_at AS createdAt
      FROM security_events
      ORDER BY created_at DESC
      LIMIT 80
    `).all().map((e) => ({ ...e, details: parseJsonSafe(e.detailsJson, null) }));
    sendJson(res, 200, { events });
  });

  // Admin: list pending / reviewed speaker applications
  router.get('/api/admin/speaker-applications', async (req, res, { query }) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    const statusFilter = query.get('status')?.trim().toUpperCase() || '';
    const rows = statusFilter && ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)
      ? db.prepare(`
          SELECT a.*, p.user_status AS accountStatus, p.is_email_verified AS isEmailVerified
          FROM speaker_applications a
          JOIN profiles p ON p.id = a.profile_id
          WHERE a.status = ?
          ORDER BY a.created_at DESC
        `).all(statusFilter)
      : db.prepare(`
          SELECT a.*, p.user_status AS accountStatus, p.is_email_verified AS isEmailVerified
          FROM speaker_applications a
          JOIN profiles p ON p.id = a.profile_id
          ORDER BY CASE WHEN a.status = 'PENDING' THEN 0 ELSE 1 END, a.created_at DESC
        `).all();

    sendJson(res, 200, {
      applications: rows.map((r) => ({
        id: r.id,
        profileId: r.profile_id,
        speakerId: r.speaker_id,
        fullName: r.full_name,
        email: r.email,
        phone: decryptField(r.phone, { table: 'speaker_applications', column: 'phone' }),
        photoUrl: r.photo_url || null,
        headline: r.headline,
        shortBio: r.short_bio,
        city: r.city,
        state: r.state,
        categories: parseJsonSafe(r.categories_json, []),
        expertiseAreas: parseJsonSafe(r.expertise_areas_json, []),
        languages: parseJsonSafe(r.languages_json, []),
        yearsOfExperience: r.years_of_experience || 0,
        feeRangeMin: r.fee_range_min,
        feeRangeMax: r.fee_range_max,
        websiteUrl: r.website_url,
        status: r.status,
        accountStatus: r.accountStatus,
        isEmailVerified: Boolean(r.isEmailVerified),
        adminNote: r.admin_note,
        reviewedAt: r.reviewed_at,
        createdAt: r.created_at,
      })),
    });
  });

  // Admin: approve or reject a speaker application (activates account & SPEAKER role on approve)
  router.post('/api/admin/speaker-applications/:id/review', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const decision = requireEnum(body.decision, ['APPROVED', 'REJECTED'], 'decision');
    const adminNote = optionalString(body.adminNote, 'adminNote', 1000);
    const publishNow = body.publishNow !== false;

    const db = getDb();
    const appRow = db.prepare('SELECT * FROM speaker_applications WHERE id = ?').get(params.id);
    if (!appRow) throw new AppError(404, 'Speaker application not found');
    if (appRow.status !== 'PENDING') {
      throw new AppError(400, `Application has already been ${appRow.status.toLowerCase()}`);
    }

    const now = nowIso();
    runInTransaction((tx) => {
      tx.prepare(`
        UPDATE speaker_applications
        SET status = ?, admin_note = ?, reviewed_by_id = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(decision, adminNote, admin.id, now, now, params.id);

      if (decision === 'APPROVED') {
        tx.prepare(`UPDATE profiles SET user_status = 'ACTIVE', updated_at = ? WHERE id = ?`).run(now, appRow.profile_id);
        tx.prepare(`
          INSERT INTO user_roles (id, profile_id, role, is_active, assigned_by_id, assigned_at)
          VALUES (?, ?, ?, 1, ?, ?)
          ON CONFLICT(profile_id, role) DO UPDATE SET is_active = 1, assigned_by_id = excluded.assigned_by_id, revoked_at = NULL
        `).run(uuid(), appRow.profile_id, ROLES.SPEAKER, admin.id, now);

        if (appRow.speaker_id) {
          tx.prepare(`
            UPDATE speakers
            SET verification_status = 'VERIFIED', verified_at = ?, verification_note = ?,
                speaker_status = 'ACTIVE', is_public = ?, updated_at = ?
            WHERE id = ?
          `).run(now, adminNote || 'Application approved by Admin.', publishNow ? 1 : 0, now, appRow.speaker_id);

          const cats = parseJsonSafe(appRow.categories_json, []);
          cats.forEach((code, idx) => {
            const cat = tx.prepare('SELECT id FROM speaker_categories WHERE code = ? OR slug = ?').get(code, code);
            if (cat) {
              tx.prepare(`INSERT OR IGNORE INTO speaker_category_relations (id, speaker_id, category_id, is_primary) VALUES (?, ?, ?, ?)`).run(uuid(), appRow.speaker_id, cat.id, idx === 0 ? 1 : 0);
            }
          });
          const exp = parseJsonSafe(appRow.expertise_areas_json, []);
          exp.forEach((topic, idx) => {
            tx.prepare(`INSERT OR IGNORE INTO speaker_expertise (id, speaker_id, topic, proficiency, sort_order) VALUES (?, ?, ?, 'expert', ?)`).run(uuid(), appRow.speaker_id, topic, idx + 1);
          });
        }

        createNotification(tx, {
          profileId: appRow.profile_id,
          type: NOTIFICATION_TYPE.GENERAL,
          title: 'Speaker application approved!',
          body: `Welcome to Speaker Booker! Your speaker account is now active${publishNow ? ' and published in the directory' : ''}.`,
        });
      } else {
        tx.prepare(`UPDATE profiles SET user_status = 'REJECTED', token_version = COALESCE(token_version, 1) + 1, updated_at = ? WHERE id = ?`).run(now, appRow.profile_id);
        tx.prepare(`UPDATE user_roles SET is_active = 0, revoked_at = ? WHERE profile_id = ? AND role = ?`).run(now, appRow.profile_id, ROLES.SPEAKER);
        if (appRow.speaker_id) {
          tx.prepare(`UPDATE speakers SET verification_status = 'REJECTED', speaker_status = 'INACTIVE', is_public = 0, updated_at = ? WHERE id = ?`).run(now, appRow.speaker_id);
        }
      }

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: `SPEAKER_APPLICATION_${decision}`,
        resource: 'speaker_application',
        resourceId: params.id,
        after: { fullName: appRow.full_name, email: appRow.email, decision, publishNow: decision === 'APPROVED' ? publishNow : false, adminNote },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 200, { success: true, status: decision, publishNow: decision === 'APPROVED' ? publishNow : false });
  });
}
