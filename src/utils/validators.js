import { AppError } from './http.js';
import { validateAndNormalizePhone } from './phone.js';
import { normalizeIndianState } from './india.js';

export function isValidEmailAddress(raw) {
  if (typeof raw !== 'string') return false;
  const email = raw.trim();
  if (email.length < 5 || email.length > 254) return false;
  const atIdx = email.indexOf('@');
  if (atIdx <= 0 || atIdx !== email.lastIndexOf('@')) return false;
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  if (local.length === 0 || local.length > 64 || domain.length === 0 || domain.length > 253) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (/\s/.test(local) || /\s/.test(domain)) return false;
  // Allow Unicode internationalized local/domain characters while rejecting control/punctuation misuse
  if (/[\x00-\x1f\x7f<>()[\]\\,;:"']/.test(local)) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label.length || label.length > 63) return false;
    if (label.startsWith('-') || label.endsWith('-')) return false;
    if (!/^[\p{L}\p{N}-]+$/u.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  return true;
}

export function requireString(value, field, { min = 1, max = 500 } = {}) {
  if (typeof value !== 'string') {
    throw new AppError(400, `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min) {
    throw new AppError(400, `${field} is required (min ${min} characters)`);
  }
  if (trimmed.length > max) {
    throw new AppError(400, `${field} exceeds maximum length of ${max}`);
  }
  return trimmed;
}

export function optionalString(value, field, max = 2000) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new AppError(400, `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new AppError(400, `${field} exceeds maximum length of ${max}`);
  }
  return trimmed || null;
}

export function requireEmail(value, field = 'email') {
  const email = requireString(value, field, { min: 5, max: 254 }).toLowerCase();
  if (!isValidEmailAddress(email)) {
    throw new AppError(400, `Invalid ${field} address`);
  }
  return email;
}

export function optionalPhoneE164(value, countryIso = 'IN', field = 'phone') {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  if (typeof value !== 'string') throw new AppError(400, `${field} must be a string`);
  const result = validateAndNormalizePhone(value, countryIso);
  if (!result.valid) throw new AppError(400, result.error);
  return result.e164;
}

export function optionalIndianState(value, field = 'state') {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  if (typeof value !== 'string') throw new AppError(400, `${field} must be a string`);
  const normalized = normalizeIndianState(value);
  if (!normalized) {
    throw new AppError(400, `Invalid ${field}. Please select an official State or Union Territory of India.`);
  }
  return normalized;
}

export function assertIndiaCountry(value, field = 'country') {
  if (value === undefined || value === null || String(value).trim() === '') return 'India';
  const normalized = String(value).trim().toLowerCase();
  if (normalized !== 'india' && normalized !== 'in') {
    throw new AppError(400, `This platform is restricted to India only (${field} must be India).`);
  }
  return 'India';
}

export function optionalEmail(value, field = 'email') {
  if (value === undefined || value === null || value === '') return null;
  return requireEmail(value, field);
}

export function optionalPositiveNumber(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new AppError(400, `${field} must be a non-negative number`);
  }
  return num;
}

export function requirePositiveNumber(value, field) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new AppError(400, `${field} must be a positive number`);
  }
  return num;
}

export function requireEnum(value, allowedValues, field) {
  const list = Array.isArray(allowedValues) ? allowedValues : Object.values(allowedValues);
  if (!list.includes(value)) {
    throw new AppError(400, `Invalid ${field}. Allowed: ${list.join(', ')}`);
  }
  return value;
}

export function requireDateString(value, field) {
  const s = requireString(value, field, { min: 8, max: 40 });
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const [, ys, ms, ds] = isoMatch;
    const y = Number(ys);
    const m = Number(ms);
    const d = Number(ds);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (
      y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31 ||
      check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d
    ) {
      throw new AppError(400, `Invalid calendar date for ${field}`);
    }
    return s;
  }
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, `Invalid date for ${field}`);
  }
  return s;
}

export function parseJsonSafe(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
