import { config } from '../config.js';
import { getDb } from '../db/database.js';
import { verifyJwt } from '../utils/crypto.js';
import { AppError, getClientIp, parseCookies } from '../utils/http.js';
import { logSecurityEvent } from '../utils/security.js';
import { decryptField } from '../utils/encryption.js';
import { PERMISSION_DEFINITIONS } from '../utils/permissions.js';

export const AUTH_COOKIE_NAME = 'sb_auth_token';

export function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[AUTH_COOKIE_NAME] || null;
}

export function loadUserProfile(profileId) {
  const db = getDb();
  const profile = db.prepare(`
    SELECT
      id, email, full_name, phone, avatar_url, business_name, company_name,
      job_title, organization, bio, timezone, headline, user_status,
      is_email_verified, mfa_enabled, token_version, last_login_at, created_at, updated_at
    FROM profiles
    WHERE id = ?
  `).get(profileId);
  if (!profile) return null;

  const roles = db.prepare(`
    SELECT role FROM user_roles WHERE profile_id = ? AND is_active = 1
  `).all(profileId).map((r) => r.role);

  const speaker = db.prepare(`
    SELECT id, slug, display_name, speaker_status, verification_status, is_public
    FROM speakers
    WHERE profile_id = ?
  `).get(profileId);

  const unreadNotifications = db.prepare(`
    SELECT COUNT(*) AS count FROM notifications WHERE profile_id = ? AND read_at IS NULL
  `).get(profileId).count;

  const primaryRole = roles.includes('SUPER_ADMIN')
    ? 'SUPER_ADMIN'
    : roles.includes('SUB_ADMIN')
      ? 'SUB_ADMIN'
      : roles.includes('SPEAKER')
        ? 'SPEAKER'
        : roles[0] || 'CUSTOMER';

  let permissions = [];
  if (roles.includes('SUPER_ADMIN')) {
    permissions = PERMISSION_DEFINITIONS.map((p) => p.key);
  } else if (roles.includes('SUB_ADMIN')) {
    const hasPermTbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sub_admin_permissions'").get();
    if (hasPermTbl) {
      permissions = db.prepare('SELECT permission_key FROM sub_admin_permissions WHERE profile_id = ? AND granted = 1').all(profileId).map((r) => r.permission_key);
    }
  }

  return {
    id: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    phone: decryptField(profile.phone, { table: 'profiles', column: 'phone' }),
    avatarUrl: profile.avatar_url,
    businessName: profile.business_name,
    companyName: profile.company_name,
    jobTitle: profile.job_title,
    organization: profile.organization,
    bio: profile.bio,
    timezone: profile.timezone,
    headline: profile.headline,
    userStatus: profile.user_status,
    isEmailVerified: Boolean(profile.is_email_verified),
    mfaEnabled: Boolean(profile.mfa_enabled),
    tokenVersion: profile.token_version || 1,
    lastLoginAt: profile.last_login_at,
    createdAt: profile.created_at,
    roles,
    role: primaryRole,
    permissions,
    speaker: speaker
      ? {
          id: speaker.id,
          slug: speaker.slug,
          displayName: speaker.display_name,
          status: speaker.speaker_status,
          verificationStatus: speaker.verification_status,
          isPublic: Boolean(speaker.is_public),
        }
      : null,
    unreadNotifications,
  };
}

export function getAuthUser(req) {
  const token = extractToken(req);
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload || !payload.sub) return null;
  const db = getDb();
  if (payload.jti) {
    const revoked = db.prepare('SELECT jti FROM revoked_tokens WHERE jti = ?').get(payload.jti);
    if (revoked) return null;
  }
  const user = loadUserProfile(payload.sub);
  if (!user || user.userStatus !== 'ACTIVE') return null;
  const tokenVer = Number.isInteger(payload.ver) ? payload.ver : 1;
  if (tokenVer !== user.tokenVersion) return null;
  return user;
}

export function requireAuth(req) {
  const user = getAuthUser(req);
  if (!user) {
    throw new AppError(401, 'Authentication required');
  }
  return user;
}

export function hasRole(user, role) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes(role));
}

export function requireRole(req, allowedRoles) {
  const user = requireAuth(req);
  const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  const matched = roles.some((r) => user.roles.includes(r));
  if (!matched) {
    logSecurityEvent(getDb(), {
      eventType: 'UNAUTHORIZED_ADMIN_ACCESS_ATTEMPT',
      severity: 'HIGH',
      ipAddress: getClientIp(req),
      userId: user.id,
      email: user.email,
      path: req.url || null,
      details: { requiredRoles: roles, actualRoles: user.roles },
    });
    throw new AppError(403, 'Insufficient permissions for this action');
  }
  // Optional Admin IP Allowlist defense-in-depth (configured via ADMIN_IP_ALLOWLIST in .env)
  if (roles.includes('SUPER_ADMIN') && config.adminIpAllowlist.length > 0) {
    const ip = getClientIp(req);
    if (!config.adminIpAllowlist.includes(ip)) {
      logSecurityEvent(getDb(), {
        eventType: 'ADMIN_IP_BLOCKED',
        severity: 'CRITICAL',
        ipAddress: ip,
        userId: user.id,
        email: user.email,
        path: req.url || null,
      });
      throw new AppError(403, 'Admin access restricted from this IP address');
    }
  }
  return user;
}

export function getAdminProfileIds() {
  const db = getDb();
  return db.prepare(`
    SELECT DISTINCT profile_id FROM user_roles WHERE role = 'SUPER_ADMIN' AND is_active = 1
  `).all().map((r) => r.profile_id);
}
