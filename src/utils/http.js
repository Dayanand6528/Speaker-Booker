import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { config } from '../config.js';

export class AppError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...securityHeaders(),
    ...extraHeaders,
  });
  res.end(payload);
}

export function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    ...securityHeaders(),
    ...extraHeaders,
  });
  res.end(html);
}

export function securityHeaders() {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://checkout.razorpay.com; frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com https://checkout.razorpay.com; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
  };
  if (config.isProduction) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

export function readRawBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new AppError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

export async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const raw = await readRawBody(req, maxBytes);
  if (!raw || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError(400, 'Invalid JSON request body');
  }
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function serializeCookie(name, value, options = {}) {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  segments.push(`Path=${options.path || '/'}`);
  if (options.httpOnly !== false) segments.push('HttpOnly');
  if (options.sameSite) segments.push(`SameSite=${options.sameSite}`);
  else segments.push('SameSite=Lax');
  if (options.maxAge !== undefined) segments.push(`Max-Age=${options.maxAge}`);
  if (options.secure ?? config.isProduction) segments.push('Secure');
  return segments.join('; ');
}

export function getClientIp(req) {
  if (config.trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      const candidate = forwarded.split(',')[0].trim();
      if (net.isIP(candidate)) return candidate;
    }
  }
  const remote = req.socket?.remoteAddress || '127.0.0.1';
  return remote.startsWith('::ffff:') ? remote.slice(7) : remote;
}

export function serveStaticFile(res, rootDir, relativePath, { forceSandbox = false } = {}) {
  const resolvedRoot = fs.realpathSync(path.resolve(rootDir));
  const candidatePath = path.resolve(resolvedRoot, '.' + relativePath);
  if (candidatePath !== resolvedRoot && !candidatePath.startsWith(resolvedRoot + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return true;
  }
  if (!fs.existsSync(candidatePath)) return false;
  let safePath;
  try {
    safePath = fs.realpathSync(candidatePath);
  } catch {
    return false;
  }
  // Prevent symlink escapes outside publicDir
  if (safePath !== resolvedRoot && !safePath.startsWith(resolvedRoot + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return true;
  }
  const stat = fs.statSync(safePath);
  if (!stat.isFile()) return false;

  const ext = path.extname(safePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = !config.isProduction || ext === '.html' ? 'no-cache' : 'public, max-age=3600';
  const data = fs.readFileSync(safePath);
  const headers = securityHeaders();
  if (forceSandbox || relativePath.startsWith('/uploads/')) {
    headers['Content-Security-Policy'] = 'sandbox; default-src \'none\'';
    headers['Content-Disposition'] = 'inline';
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Cache-Control': cacheControl,
    ...headers,
  });
  res.end(data);
  return true;
}

export function createRouter() {
  const routes = [];

  function add(method, pattern, handler) {
    const paramNames = [];
    const regexSource = pattern
      .replace(/\/+/g, '/')
      .replace(/\/$/, '')
      .replace(/:([a-zA-Z0-9_]+)/g, (_, name) => {
        paramNames.push(name);
        return '([^/]+)';
      });
    const regex = new RegExp(`^${regexSource || '/'}$`);
    routes.push({ method: method.toUpperCase(), regex, paramNames, handler });
  }

  function match(method, pathname) {
    const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : '/';
    for (const route of routes) {
      if (route.method !== method.toUpperCase()) continue;
      const m = normalized.match(route.regex);
      if (!m) continue;
      const params = {};
      route.paramNames.forEach((name, idx) => {
        params[name] = m[idx + 1];
      });
      return { handler: route.handler, params };
    }
    return null;
  }

  return {
    get: (p, h) => add('GET', p, h),
    post: (p, h) => add('POST', p, h),
    put: (p, h) => add('PUT', p, h),
    patch: (p, h) => add('PATCH', p, h),
    delete: (p, h) => add('DELETE', p, h),
    match,
  };
}
