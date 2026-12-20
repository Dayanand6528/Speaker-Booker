import crypto from 'node:crypto';
import net from 'node:net';
import { config } from '../config.js';
import { nowIso } from '../db/database.js';
import { uuid } from './crypto.js';
import { AppError } from './http.js';

// Sliding-window rate limiter buckets (in-memory for single-node local runtime;
// swap with Redis INCR/PEXPIRE when REDIS_URL is connected in multi-instance deployments).
const buckets = new Map();

export function resetRateLimits() {
  buckets.clear();
}

export function checkRateLimit(key, { max = 60, windowMs = 60_000, db = null, ip = null, path = null, userId = null } = {}) {
  if (config.disableRateLimit) return { allowed: true, remaining: max };
  const now = Date.now();
  const cutoff = now - windowMs;
  let hits = buckets.get(key);
  if (!hits) {
    hits = [];
    buckets.set(key, hits);
  }
  while (hits.length && hits[0] <= cutoff) hits.shift();

  if (hits.length >= max) {
    const retryAfterSec = Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000));
    if (db) {
      logSecurityEvent(db, {
        eventType: 'RATE_LIMIT_EXCEEDED',
        severity: 'MEDIUM',
        ipAddress: ip,
        userId,
        path,
        details: { key, max, windowMs, retryAfterSec },
      });
    }
    throw new AppError(429, `Too many requests. Please wait ${retryAfterSec}s before trying again.`, { retryAfterSec });
  }
  hits.push(now);

  // Light periodic cleanup to avoid unbounded map growth
  if (buckets.size > 5000) {
    for (const [k, list] of buckets.entries()) {
      if (!list.length || list[list.length - 1] <= now - 15 * 60_000) buckets.delete(k);
    }
  }
  return { allowed: true, remaining: max - hits.length };
}

export function logSecurityEvent(db, { eventType, severity = 'LOW', ipAddress = null, userId = null, email = null, path = null, details = null }) {
  try {
    db.prepare(`
      INSERT INTO security_events (id, event_type, severity, ip_address, user_id, email, path, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uuid(),
      String(eventType),
      String(severity),
      ipAddress,
      userId,
      email,
      path,
      details ? JSON.stringify(details) : null,
      nowIso()
    );
  } catch {
    // Never break request handling because of security log write failure
  }
}

// Cryptographically secure 6-digit OTP generation + salted SHA-256 hash
export function generateOtpCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashTokenWithSalt(rawValue, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.createHash('sha256').update(`${salt}:${rawValue}`).digest('hex');
  return `${salt}:${hash}`;
}

export function verifyTokenWithSalt(rawValue, stored) {
  if (!rawValue || !stored || typeof stored !== 'string') return false;
  const idx = stored.indexOf(':');
  if (idx <= 0) return false;
  const salt = stored.slice(0, idx);
  const expectedHex = stored.slice(idx + 1);
  const actualHex = crypto.createHash('sha256').update(`${salt}:${rawValue}`).digest('hex');
  const a = Buffer.from(actualHex, 'utf8');
  const b = Buffer.from(expectedHex, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'password@123', '123456', '12345678', '123456789',
  '1234567890', 'qwerty', 'qwerty123', 'qwerty@123', 'admin', 'admin123', 'admin@123',
  'letmein', 'welcome', 'welcome123', 'iloveyou', 'monkey', 'dragon', 'abc12345', 'passw0rd',
]);

// Password strength evaluator (0-4) + policy enforcement
export function evaluatePasswordStrength(password = '') {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score += 1;
  return score;
}

export function assertStrongPassword(password, { minLength = 8, field = 'password' } = {}) {
  if (typeof password !== 'string') throw new AppError(400, `${field} must be a string`);
  if (password.length < minLength) {
    throw new AppError(400, `${field} must be at least ${minLength} characters long.`);
  }
  if (password.length > 128) {
    throw new AppError(400, `${field} exceeds maximum length of 128 characters.`);
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    throw new AppError(400, `That ${field} is too common. Please choose a stronger, unique password.`);
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    throw new AppError(400, `${field} must include uppercase, lowercase, and at least one number.`);
  }
  return password;
}

function isPrivateOrReservedIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('::ffff:')) return isPrivateOrReservedIp(norm.slice(7));
    if (norm.startsWith('fc') || norm.startsWith('fd')) return true; // unique local
    if (norm.startsWith('fe8') || norm.startsWith('fe9') || norm.startsWith('fea') || norm.startsWith('feb')) return true; // link-local
    return false;
  }
  return false;
}

// SSRF-safe public URL validation (permits safe relative /uploads/ or /images/ paths for uploaded assets)
export function validateSafeExternalUrl(rawUrl, field = 'url') {
  if (!rawUrl) return null;
  const trimmed = String(rawUrl).trim();
  if (/^\/(uploads|images)\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(trimmed) && !trimmed.includes('..')) {
    return trimmed;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(400, `Invalid ${field}`);
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new AppError(400, `${field} must use http or https protocol`);
  }
  if (parsed.username || parsed.password) {
    throw new AppError(400, `${field} must not contain embedded credentials`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    /^0x[0-9a-f]+$/.test(host) ||
    /^\d+$/.test(host) ||
    isPrivateOrReservedIp(host)
  ) {
    throw new AppError(400, `${field} cannot target internal or private network hosts`);
  }
  return parsed.toString();
}

// RFC 6238 TOTP MFA (standard Base32 secret + HMAC-SHA1 6-digit code, zero deps)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(byteLength = 20) {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(str) {
  const cleaned = String(str || '').toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secret, stepOffset = 0, periodSec = 30) {
  const key = decodeBase32(secret);
  const counter = Math.floor(Date.now() / 1000 / periodSec) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

// Returns matched TOTP step integer (for replay prevention) or null on failure
export function verifyTotpCode(secret, candidateCode, lastUsedStep = null) {
  const code = String(candidateCode || '').trim();
  if (!/^\d{6}$/.test(code) || !secret) return null;
  const baseStep = Math.floor(Date.now() / 1000 / 30);
  for (const offset of [-1, 0, 1]) {
    const step = baseStep + offset;
    if (lastUsedStep !== null && lastUsedStep !== undefined && step <= lastUsedStep) continue;
    const expected = generateTotpCode(secret, offset);
    if (crypto.timingSafeEqual(Buffer.from(code), Buffer.from(expected))) {
      return step;
    }
  }
  return null;
}

export function buildOtpAuthUri({ secret, email, issuer = 'SpeakerBooker' }) {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}

// CSRF defense-in-depth for cookie-authenticated mutating requests
export function assertSameOriginIfCookieAuth(req, hasBearerToken) {
  const method = (req.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return;
  if (hasBearerToken) return; // Strict Bearer token API calls are immune to browser CSRF
  const cookieHeader = req.headers.cookie || '';
  if (!cookieHeader.includes('sb_auth_token=')) return;

  const origin = req.headers.origin;
  if (!origin) {
    const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite === 'cross-site') {
      throw new AppError(403, 'Cross-site state-changing request rejected (CSRF protection)');
    }
    return; // Same-origin/non-browser clients omit Origin
  }
  const host = req.headers.host;
  try {
    const originUrl = new URL(origin);
    if (host && originUrl.host === host) return;
    if (config.allowedOrigins.includes(origin)) return;
  } catch {
    throw new AppError(403, 'Invalid Origin header');
  }
  throw new AppError(403, 'Cross-origin state-changing request rejected (CSRF protection)');
}
