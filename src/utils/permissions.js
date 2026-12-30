import { getDb } from '../db/database.js';
import { AppError } from './http.js';
import { ROLES } from './constants.js';
import { getAuthUser, requireAuth } from '../middleware/auth.js';
import { logSecurityEvent } from './security.js';
import { getClientIp } from './http.js';

export const PERMISSION_DEFINITIONS = [
  { key: 'speakers', name: 'Speaker Management', description: 'Add, edit, publish, unpublish, archive speakers and manage availability.' },
  { key: 'customers', name: 'Customer Management', description: 'View customer profiles and activate or deactivate accounts.' },
  { key: 'quotations', name: 'Quotation Management', description: 'Review quotation requests, draft, edit, send, resend, and cancel quotations.' },
  { key: 'bookings', name: 'Booking Management', description: 'Review, coordinate, update status, confirm, complete, or cancel bookings.' },
  { key: 'payments', name: 'Payment Verification', description: 'Review payment proofs and manually verify payment status.' },
  { key: 'refunds', name: 'Refund Management', description: 'Review, approve, reject, record, and complete manual refunds.' },
  { key: 'emails', name: 'Email & Notifications', description: 'Inspect email delivery logs, retry failed emails, and edit templates.' },
  { key: 'reports', name: 'Reports & Records', description: 'View operational reports, activity logs, and export CSV records.' },
];

export const ALL_PERMISSION_KEYS = PERMISSION_DEFINITIONS.map((p) => p.key);

export function isSuperAdmin(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes(ROLES.SUPER_ADMIN));
}

export function isAnyAdmin(user) {
  return Boolean(
    user && Array.isArray(user.roles) && (user.roles.includes(ROLES.SUPER_ADMIN) || user.roles.includes(ROLES.SUB_ADMIN))
  );
}

export function loadUserPermissions(profileId, roles = []) {
  if (roles.includes(ROLES.SUPER_ADMIN)) {
    return [...ALL_PERMISSION_KEYS];
  }
  if (!roles.includes(ROLES.SUB_ADMIN)) {
    return [];
  }
  const db = getDb();
  const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sub_admin_permissions'").get();
  if (!hasTable) return [];
  return db
    .prepare('SELECT permission_key FROM sub_admin_permissions WHERE profile_id = ? AND granted = 1')
    .all(profileId)
    .map((r) => r.permission_key);
}

export function hasPermission(user, permKey) {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  if (!isAnyAdmin(user)) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : loadUserPermissions(user.id, user.roles);
  return perms.includes(permKey);
}

export function requirePermission(req, permKey) {
  const user = requireAuth(req);
  if (isSuperAdmin(user)) return user;
  if (!isAnyAdmin(user)) {
    logSecurityEvent(getDb(), {
      eventType: 'UNAUTHORIZED_ADMIN_ACCESS_ATTEMPT',
      severity: 'HIGH',
      ipAddress: getClientIp(req),
      userId: user.id,
      email: user.email,
      path: req.url || null,
      details: { requiredPermission: permKey, roles: user.roles },
    });
    throw new AppError(403, 'Administrator access required');
  }
  const perms = Array.isArray(user.permissions) ? user.permissions : loadUserPermissions(user.id, user.roles);
  if (!perms.includes(permKey)) {
    logSecurityEvent(getDb(), {
      eventType: 'SUB_ADMIN_PERMISSION_DENIED',
      severity: 'MEDIUM',
      ipAddress: getClientIp(req),
      userId: user.id,
      email: user.email,
      path: req.url || null,
      details: { requiredPermission: permKey, actualPermissions: perms },
    });
    throw new AppError(403, `Permission denied: "${permKey}" module is not assigned to your account.`);
  }
  return user;
}

export function requireAnyAdmin(req) {
  const user = requireAuth(req);
  if (!isAnyAdmin(user)) {
    throw new AppError(403, 'Administrator access required');
  }
  return user;
}

export function getAuthUserWithPermissions(req) {
  const user = getAuthUser(req);
  if (!user) return null;
  if (!Array.isArray(user.permissions)) {
    user.permissions = loadUserPermissions(user.id, user.roles);
  }
  return user;
}
