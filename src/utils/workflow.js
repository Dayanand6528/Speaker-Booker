import { nowIso } from '../db/database.js';
import { uuid } from './crypto.js';
import { ALLOWED_BOOKING_TRANSITIONS, NOTIFICATION_TYPE } from './constants.js';
import { AppError } from './http.js';

export function logAdminActivity(db, { actorId = null, actorRole = null, action, resource, resourceId = null, before = null, after = null, ipAddress = null, userAgent = null }) {
  db.prepare(`
    INSERT INTO admin_activity_logs (id, actor_id, actor_role, action, resource, resource_id, before_json, after_json, ip_address, user_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuid(),
    actorId,
    actorRole,
    action,
    resource,
    resourceId,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
    ipAddress,
    userAgent,
    nowIso()
  );
}

export function createNotification(db, { profileId, bookingRequestId = null, type = NOTIFICATION_TYPE.GENERAL, channel = 'IN_APP', title, body, metadata = null }) {
  if (!profileId) return;
  const now = nowIso();
  db.prepare(`
    INSERT INTO notifications (id, profile_id, booking_request_id, type, channel, title, body, sent_at, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uuid(), profileId, bookingRequestId, type, channel, title, body, now, metadata ? JSON.stringify(metadata) : null, now);
}

export function notifyAdmins(db, payload, { permission = null } = {}) {
  const admins = db.prepare(`
    SELECT DISTINCT profile_id FROM user_roles WHERE role = 'SUPER_ADMIN' AND is_active = 1
  `).all();
  const recipients = new Set(admins.map((r) => r.profile_id));
  if (permission) {
    const hasTbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sub_admin_permissions'").get();
    if (hasTbl) {
      db.prepare(`
        SELECT DISTINCT ur.profile_id
        FROM user_roles ur
        JOIN sub_admin_permissions sp ON sp.profile_id = ur.profile_id
        WHERE ur.role = 'SUB_ADMIN' AND ur.is_active = 1 AND sp.permission_key = ? AND sp.granted = 1
      `).all(permission).forEach((r) => recipients.add(r.profile_id));
    }
  }
  for (const profileId of recipients) {
    createNotification(db, { ...payload, profileId });
  }
}

export function assertValidTransition(fromStatus, toStatus) {
  if (fromStatus === toStatus) return;
  const allowed = ALLOWED_BOOKING_TRANSITIONS[fromStatus] || [];
  if (!allowed.includes(toStatus)) {
    throw new AppError(400, `Invalid booking status transition: ${fromStatus} -> ${toStatus}`);
  }
}

export function recordStatusHistory(db, { bookingRequestId, fromStatus = null, toStatus, actorRole, actorId = null, reason = null, metadata = null }) {
  db.prepare(`
    INSERT INTO booking_status_history (id, booking_request_id, from_status, to_status, actor_role, actor_id, reason, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuid(),
    bookingRequestId,
    fromStatus,
    toStatus,
    actorRole,
    actorId,
    reason,
    metadata ? JSON.stringify(metadata) : null,
    nowIso()
  );
}
