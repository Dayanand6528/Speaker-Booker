import { getDb, runInTransaction, nowIso } from '../db/database.js';
import { AppError, sendJson, readJsonBody, getClientIp } from '../utils/http.js';
import { optionalString, requireEmail, requireEnum, requireString } from '../utils/validators.js';
import { deterministicUuid, hashPassword, uuid } from '../utils/crypto.js';
import { assertStrongPassword } from '../utils/security.js';
import { requireRole } from '../middleware/auth.js';
import { ROLES, USER_STATUS } from '../utils/constants.js';
import { ALL_PERMISSION_KEYS, PERMISSION_DEFINITIONS, requirePermission } from '../utils/permissions.js';
import { logAdminActivity } from '../utils/workflow.js';
import { getPlatformCareSettings, retryEmailLog } from '../utils/email-service.js';

function csvCell(val) {
  const s = String(val ?? '');
  // Neutralize CSV formula injection (Excel/Sheets)
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function toCsv(headers, rows) {
  const headLine = headers.map(([label]) => csvCell(label)).join(',');
  const bodyLines = rows.map((row) => headers.map(([, key]) => csvCell(row[key])).join(','));
  return [headLine, ...bodyLines].join('\r\n');
}

export function registerSubAdminRoutes(router) {
  // Public Customer-Care Contact info (no private secrets or bank details!)
  router.get('/api/contact-info', async (_req, res) => {
    const care = getPlatformCareSettings(getDb());
    sendJson(res, 200, {
      success: true,
      contact: {
        organizationName: care.organizationName,
        customerCareEmail: care.customerCareEmail,
        customerCarePhone: care.customerCarePhone,
        supportHours: care.supportHours,
        officeCity: care.officeCity,
        acceptedPaymentMethods: care.acceptedPaymentMethods,
      },
    });
  });

  // Super Admin ONLY: list permission catalog & all Sub-Admin accounts
  router.get('/api/admin/sub-admins', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();

    const rows = db.prepare(`
      SELECT p.id, p.email, p.full_name AS fullName, p.job_title AS jobTitle,
             p.user_status AS userStatus, p.last_login_at AS lastLoginAt, p.created_at AS createdAt
      FROM profiles p
      JOIN user_roles ur ON ur.profile_id = p.id
      WHERE ur.role = 'SUB_ADMIN' AND ur.is_active = 1
      ORDER BY p.created_at ASC
    `).all();

    const subAdmins = rows.map((r) => {
      const perms = db.prepare('SELECT permission_key FROM sub_admin_permissions WHERE profile_id = ? AND granted = 1')
        .all(r.id)
        .map((x) => x.permission_key);
      return { ...r, permissions: perms };
    });

    sendJson(res, 200, {
      success: true,
      permissionDefinitions: PERMISSION_DEFINITIONS,
      subAdmins,
    });
  });

  // Super Admin ONLY: create a new Sub-Admin account
  router.post('/api/admin/sub-admins', async (req, res) => {
    const superAdmin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const fullName = requireString(body.fullName, 'fullName', { min: 2, max: 120 });
    const email = requireEmail(body.email);
    const password = assertStrongPassword(requireString(body.password, 'password', { min: 8, max: 128 }), { minLength: 8 });
    const jobTitle = optionalString(body.jobTitle, 'jobTitle', 120) || 'Sub-Admin Coordinator';
    const selectedPerms = Array.isArray(body.permissions)
      ? body.permissions.filter((k) => ALL_PERMISSION_KEYS.includes(k))
      : [];

    const db = getDb();
    const existing = db.prepare('SELECT id FROM profiles WHERE email = ?').get(email);
    if (existing) throw new AppError(409, 'An account with this email already exists.');

    const id = uuid();
    const now = nowIso();
    runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO profiles (
          id, email, password_hash, full_name, job_title, company_name, organization,
          is_email_verified, user_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'Speaker Booker', 'Speaker Booker Bureau', 1, 'ACTIVE', ?, ?)
      `).run(id, email, hashPassword(password), fullName, jobTitle, now, now);

      tx.prepare(`
        INSERT INTO user_roles (id, profile_id, role, is_active, assigned_by_id, assigned_at)
        VALUES (?, ?, 'SUB_ADMIN', 1, ?, ?)
      `).run(uuid(), id, superAdmin.id, now);

      for (const p of PERMISSION_DEFINITIONS) {
        tx.prepare(`
          INSERT INTO sub_admin_permissions (id, profile_id, permission_key, granted, updated_by_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(uuid(), id, p.key, selectedPerms.includes(p.key) ? 1 : 0, superAdmin.id, now);
      }

      logAdminActivity(tx, {
        actorId: superAdmin.id,
        actorRole: superAdmin.role,
        action: 'SUB_ADMIN_CREATED',
        resource: 'sub_admin',
        resourceId: id,
        after: { fullName, email, permissions: selectedPerms },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 201, {
      success: true,
      subAdmin: { id, email, fullName, jobTitle, userStatus: 'ACTIVE', permissions: selectedPerms },
    });
  });

  // Super Admin ONLY: edit Sub-Admin name, email, active/deactivated status, password, and permissions
  router.patch('/api/admin/sub-admins/:id', async (req, res, { params }) => {
    const superAdmin = requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    const target = db.prepare('SELECT id, email, full_name, job_title, user_status FROM profiles WHERE id = ?').get(params.id);
    if (!target) throw new AppError(404, 'Sub-admin account not found');

    const targetRoles = db.prepare('SELECT role FROM user_roles WHERE profile_id = ? AND is_active = 1').all(target.id).map((r) => r.role);
    // Security rule: never allow modifying a SUPER_ADMIN via sub-admin endpoint
    if (targetRoles.includes(ROLES.SUPER_ADMIN)) {
      throw new AppError(403, 'Primary Super Admin accounts cannot be modified through Sub-Admin Management.');
    }
    if (!targetRoles.includes(ROLES.SUB_ADMIN)) {
      throw new AppError(400, 'Target user is not a Sub-Admin account.');
    }

    const body = await readJsonBody(req);
    const fullName = body.fullName !== undefined ? requireString(body.fullName, 'fullName', { min: 2, max: 120 }) : target.full_name;
    const email = body.email !== undefined ? requireEmail(body.email) : target.email;
    const jobTitle = body.jobTitle !== undefined ? (optionalString(body.jobTitle, 'jobTitle', 120) || target.job_title) : target.job_title;
    const userStatus = body.userStatus !== undefined ? requireEnum(body.userStatus, USER_STATUS, 'userStatus') : target.user_status;
    const newPassword = body.password ? assertStrongPassword(requireString(body.password, 'password', { min: 8, max: 128 }), { minLength: 8 }) : null;

    if (email !== target.email) {
      const taken = db.prepare('SELECT id FROM profiles WHERE email = ? AND id != ?').get(email, target.id);
      if (taken) throw new AppError(409, 'Email address is already in use.');
    }

    const now = nowIso();
    runInTransaction((tx) => {
      const revokeTokens = userStatus !== 'ACTIVE' || Boolean(newPassword);
      tx.prepare(`
        UPDATE profiles
        SET full_name = ?, email = ?, job_title = ?, user_status = ?,
            password_hash = COALESCE(?, password_hash),
            token_version = COALESCE(token_version, 1) + CASE WHEN ? THEN 1 ELSE 0 END,
            updated_at = ?
        WHERE id = ?
      `).run(fullName, email, jobTitle, userStatus, newPassword ? hashPassword(newPassword) : null, revokeTokens ? 1 : 0, now, target.id);

      if (Array.isArray(body.permissions)) {
        const grantedKeys = new Set(body.permissions.filter((k) => ALL_PERMISSION_KEYS.includes(k)));
        for (const p of PERMISSION_DEFINITIONS) {
          const id = deterministicUuid(`subperm:${target.id}:${p.key}`);
          tx.prepare(`
            INSERT INTO sub_admin_permissions (id, profile_id, permission_key, granted, updated_by_id, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(profile_id, permission_key) DO UPDATE SET granted = excluded.granted, updated_by_id = excluded.updated_by_id, updated_at = excluded.updated_at
          `).run(id, target.id, p.key, grantedKeys.has(p.key) ? 1 : 0, superAdmin.id, now);
        }
      }

      logAdminActivity(tx, {
        actorId: superAdmin.id,
        actorRole: superAdmin.role,
        action: 'SUB_ADMIN_UPDATED',
        resource: 'sub_admin',
        resourceId: target.id,
        before: { fullName: target.full_name, email: target.email, userStatus: target.user_status },
        after: { fullName, email, userStatus, passwordChanged: Boolean(newPassword), permissionsUpdated: Array.isArray(body.permissions) },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    const perms = db.prepare('SELECT permission_key FROM sub_admin_permissions WHERE profile_id = ? AND granted = 1').all(target.id).map((x) => x.permission_key);
    sendJson(res, 200, {
      success: true,
      subAdmin: { id: target.id, email, fullName, jobTitle, userStatus, permissions: perms },
    });
  });

  // Email Logs & Templates (requires 'emails' permission)
  router.get('/api/admin/emails', async (req, res, { query }) => {
    requirePermission(req, 'emails');
    const db = getDb();
    const statusFilter = query.get('status')?.trim().toUpperCase() || '';
    const logs = statusFilter
      ? db.prepare('SELECT id, template_key AS templateKey, recipient_email AS recipientEmail, recipient_name AS recipientName, subject, reference_type AS referenceType, reference_id AS referenceId, status, error_message AS errorMessage, attempts, sent_at AS sentAt, created_at AS createdAt FROM email_logs WHERE status = ? ORDER BY created_at DESC LIMIT 100').all(statusFilter)
      : db.prepare('SELECT id, template_key AS templateKey, recipient_email AS recipientEmail, recipient_name AS recipientName, subject, reference_type AS referenceType, reference_id AS referenceId, status, error_message AS errorMessage, attempts, sent_at AS sentAt, created_at AS createdAt FROM email_logs ORDER BY created_at DESC LIMIT 100').all();
    sendJson(res, 200, { success: true, emails: logs });
  });

  router.post('/api/admin/emails/:id/retry', async (req, res, { params }) => {
    const admin = requirePermission(req, 'emails');
    const db = getDb();
    const updated = await retryEmailLog(params.id, db);
    if (!updated) throw new AppError(404, 'Email log record not found');
    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'EMAIL_RETRIED',
      resource: 'email_log',
      resourceId: params.id,
      after: { status: updated.status, attempts: updated.attempts },
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });
    sendJson(res, 200, { success: true, email: updated });
  });

  router.get('/api/admin/email-templates', async (req, res) => {
    requirePermission(req, 'emails');
    const db = getDb();
    const templates = db.prepare('SELECT id, template_key AS templateKey, name, subject, body_text AS bodyText, updated_at AS updatedAt FROM email_templates ORDER BY name ASC').all();
    sendJson(res, 200, { success: true, templates });
  });

  router.put('/api/admin/email-templates/:key', async (req, res, { params }) => {
    const admin = requirePermission(req, 'emails');
    const body = await readJsonBody(req);
    const subject = requireString(body.subject, 'subject', { min: 3, max: 240 });
    const bodyText = requireString(body.bodyText, 'bodyText', { min: 5, max: 4000 });
    const db = getDb();
    const existing = db.prepare('SELECT id FROM email_templates WHERE template_key = ?').get(params.key);
    if (!existing) throw new AppError(404, 'Template not found');
    const now = nowIso();
    db.prepare('UPDATE email_templates SET subject = ?, body_text = ?, updated_by_id = ?, updated_at = ? WHERE template_key = ?')
      .run(subject, bodyText, admin.id, now, params.key);
    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'EMAIL_TEMPLATE_UPDATED',
      resource: 'email_template',
      resourceId: params.key,
      after: { subject },
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });
    sendJson(res, 200, { success: true, templateKey: params.key, subject, bodyText, updatedAt: now });
  });

  // Operational Reports CSV Export (requires 'reports' permission)
  router.get('/api/admin/reports/export', async (req, res, { query }) => {
    requirePermission(req, 'reports');
    const type = requireEnum(query.get('type') || 'quotations', ['speakers', 'quotation-requests', 'quotations', 'bookings', 'payments', 'refunds'], 'type');
    const db = getDb();

    let csv = '';
    if (type === 'speakers') {
      const rows = db.prepare('SELECT display_name, headline, city, state, speaker_status, verification_status, years_of_experience, is_public FROM speakers WHERE soft_deleted_at IS NULL ORDER BY display_name ASC').all();
      csv = toCsv([['Name', 'display_name'], ['Headline', 'headline'], ['City', 'city'], ['State', 'state'], ['Status', 'speaker_status'], ['Verification', 'verification_status'], ['Experience (Yrs)', 'years_of_experience'], ['Public', 'is_public']], rows);
    } else if (type === 'quotation-requests') {
      const rows = db.prepare('SELECT reference, customer_name, organization_name, email, event_name, event_date, event_location, status, created_at FROM quotation_requests ORDER BY created_at DESC').all();
      csv = toCsv([['Reference', 'reference'], ['Customer', 'customer_name'], ['Organization', 'organization_name'], ['Email', 'email'], ['Event', 'event_name'], ['Date', 'event_date'], ['Location', 'event_location'], ['Status', 'status'], ['Created', 'created_at']], rows);
    } else if (type === 'quotations') {
      const rows = db.prepare('SELECT quotation_number, event_name, speaker_fee, travel_charges, accommodation_charges, other_charges, tax_amount, final_amount, status, validity_date, sent_at FROM quotations ORDER BY created_at DESC').all();
      csv = toCsv([['Quotation #', 'quotation_number'], ['Event', 'event_name'], ['Speaker Fee', 'speaker_fee'], ['Travel', 'travel_charges'], ['Accommodation', 'accommodation_charges'], ['Other', 'other_charges'], ['Tax', 'tax_amount'], ['Total INR', 'final_amount'], ['Status', 'status'], ['Valid Until', 'validity_date'], ['Sent At', 'sent_at']], rows);
    } else if (type === 'bookings') {
      const rows = db.prepare('SELECT reference, event_name, event_date, venue_city, status, final_amount, created_at FROM booking_requests ORDER BY created_at DESC').all();
      csv = toCsv([['Reference', 'reference'], ['Event', 'event_name'], ['Date', 'event_date'], ['City', 'venue_city'], ['Status', 'status'], ['Amount INR', 'final_amount'], ['Created', 'created_at']], rows);
    } else if (type === 'payments') {
      const rows = db.prepare(`SELECT p.invoice_number, b.reference AS booking_ref, pr.full_name AS customer, p.amount, p.amount_received, p.method, p.status, p.verified_at FROM payment_requests p JOIN booking_requests b ON b.id = p.booking_request_id JOIN profiles pr ON pr.id = b.customer_id ORDER BY p.created_at DESC`).all();
      csv = toCsv([['Invoice', 'invoice_number'], ['Booking', 'booking_ref'], ['Customer', 'customer'], ['Expected INR', 'amount'], ['Received INR', 'amount_received'], ['Method', 'method'], ['Status', 'status'], ['Verified At', 'verified_at']], rows);
    } else {
      const rows = db.prepare(`SELECT r.id, b.reference AS booking_ref, r.gross_amount, r.requested_amount, r.approved_amount, r.amount, r.status, r.reason, r.refund_txn_ref, r.created_at FROM refund_requests r JOIN booking_requests b ON b.id = r.booking_request_id ORDER BY r.created_at DESC`).all();
      csv = toCsv([['Refund ID', 'id'], ['Booking', 'booking_ref'], ['Gross INR', 'gross_amount'], ['Requested INR', 'requested_amount'], ['Approved INR', 'approved_amount'], ['Refunded INR', 'amount'], ['Status', 'status'], ['Reason', 'reason'], ['Txn Ref', 'refund_txn_ref'], ['Created', 'created_at']], rows);
    }

    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="speaker-booker-${type}.csv"`,
      'Cache-Control': 'private, no-store',
    });
    res.end(csv);
  });
}
