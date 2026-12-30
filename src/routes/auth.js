import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getDb, runInTransaction, nowIso } from '../db/database.js';
import { allowOwnerProfileDelete, clearOwnerProfileDelete } from '../db/pg-sync.js';
import { hashPassword, slugify, verifyJwt, verifyPassword, signJwt, uuid } from '../utils/crypto.js';
import { AppError, sendJson, readJsonBody, serializeCookie, parseCookies, getClientIp } from '../utils/http.js';
import { optionalIndianState, optionalPhoneE164, optionalPositiveNumber, requireEmail, requireString, optionalString } from '../utils/validators.js';
import {
  assertStrongPassword,
  buildOtpAuthUri,
  checkRateLimit,
  generateOtpCode,
  generateTotpSecret,
  hashTokenWithSalt,
  logSecurityEvent,
  validateSafeExternalUrl,
  verifyTokenWithSalt,
  verifyTotpCode,
} from '../utils/security.js';
import { AUTH_COOKIE_NAME, extractToken, loadUserProfile, requireAuth } from '../middleware/auth.js';
import { NOTIFICATION_TYPE, ROLES } from '../utils/constants.js';
import { createNotification, notifyAdmins } from '../utils/workflow.js';
import { sendAccountDeleteOtpEmail, sendPasswordResetEmail } from '../utils/mailer.js';
import { dispatchTemplateEmail } from '../utils/email-service.js';
import { decryptField, encryptField, recordEncryptionMetadata } from '../utils/encryption.js';

function authCookie(token) {
  return serializeCookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: config.jwtExpiresSeconds,
    secure: config.isProduction,
  });
}

function clearAuthCookie() {
  return serializeCookie(AUTH_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: 0,
    secure: config.isProduction,
  });
}

const OAUTH_STATE_COOKIE = 'sb_oauth_state';

function clearOAuthStateCookie() {
  return serializeCookie(OAUTH_STATE_COOKIE, '', {
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: 0,
    secure: config.isProduction,
  });
}

function redirectWithAuthError(res, msg) {
  res.writeHead(302, {
    Location: `/auth/login?oauth_error=${encodeURIComponent(msg)}`,
    'Set-Cookie': clearOAuthStateCookie(),
  });
  res.end();
}

export function registerAuthRoutes(router) {
  // Public auth provider discovery (never fakes OAuth when unconfigured)
  router.get('/api/auth/providers', async (_req, res) => {
    sendJson(res, 200, {
      emailPassword: true,
      otp: true,
      otpDeliveryMode: config.isEmailConfigured ? 'email' : 'sandbox_server_log',
      redisBacked: config.isRedisConfigured,
      googleOAuth: config.isSupabaseConfigured,
      githubOAuth: config.isGithubDirectOAuthConfigured || config.isSupabaseConfigured,
      githubDirectOAuth: config.isGithubDirectOAuthConfigured,
      supabaseConfigured: config.isSupabaseConfigured,
    });
  });

  // Google / GitHub OAuth initiation
  router.get('/api/auth/oauth/:provider', async (req, res, { params }) => {
    const provider = String(params.provider || '').toLowerCase();
    if (!['google', 'github'].includes(provider)) {
      throw new AppError(400, 'Unsupported OAuth provider');
    }

    // Direct GitHub OAuth 2.0 (CSRF state cookie + server-side code exchange)
    if (provider === 'github' && config.isGithubDirectOAuthConfigured) {
      const db = getDb();
      const ip = getClientIp(req);
      checkRateLimit(`oauth:github:${ip}`, { max: 20, windowMs: 10 * 60_000, db, ip, path: '/api/auth/oauth/github' });
      const state = crypto.randomBytes(32).toString('hex');
      const redirectUri = `${config.appUrl.replace(/\/$/, '')}/api/auth/oauth/github/callback`;
      const stateCookie = serializeCookie(OAUTH_STATE_COOKIE, state, {
        httpOnly: true,
        sameSite: 'Lax',
        maxAge: 300,
        secure: config.isProduction,
      });
      const authUrl = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(config.githubClientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent('read:user user:email')}&state=${encodeURIComponent(state)}`;
      res.writeHead(302, { Location: authUrl, 'Set-Cookie': stateCookie });
      res.end();
      return;
    }

    if (!config.isSupabaseConfigured) {
      sendJson(res, 501, {
        error: `${provider === 'google' ? 'Google' : 'GitHub'} OAuth requires configuration in .env.`,
        configured: false,
        provider,
      });
      return;
    }
    const redirectTo = `${config.appUrl.replace(/\/$/, '')}/auth/login`;
    const authUrl = `${config.supabaseUrl.replace(/\/$/, '')}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(redirectTo)}`;
    res.writeHead(302, { Location: authUrl });
    res.end();
  });

  // Direct GitHub OAuth 2.0 callback (verifies CSRF state, requires verified email, NEVER grants Admin!)
  router.get('/api/auth/oauth/github/callback', async (req, res, { query }) => {
    if (!config.isGithubDirectOAuthConfigured) {
      redirectWithAuthError(res, 'GitHub OAuth is not configured on this server.');
      return;
    }
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`oauth:github:cb:${ip}`, { max: 20, windowMs: 10 * 60_000, db, ip, path: '/api/auth/oauth/github/callback' });

    if (query.get('error')) {
      redirectWithAuthError(res, 'GitHub sign-in was cancelled or denied.');
      return;
    }
    const code = query.get('code') || '';
    const state = query.get('state') || '';
    const cookies = parseCookies(req.headers.cookie);
    const savedState = cookies[OAUTH_STATE_COOKIE] || '';

    const a = Buffer.from(state, 'utf8');
    const b = Buffer.from(savedState, 'utf8');
    if (!code || !state || !savedState || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      logSecurityEvent(db, { eventType: 'OAUTH_STATE_MISMATCH', severity: 'HIGH', ipAddress: ip, path: '/api/auth/oauth/github/callback' });
      redirectWithAuthError(res, 'GitHub sign-in security check failed (invalid state). Please try again.');
      return;
    }

    try {
      const redirectUri = `${config.appUrl.replace(/\/$/, '')}/api/auth/oauth/github/callback`;
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'Speaker-Booker',
        },
        body: JSON.stringify({
          client_id: config.githubClientId,
          client_secret: config.githubClientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));
      const accessToken = tokenJson.access_token;
      if (!accessToken) {
        redirectWithAuthError(res, 'Could not complete GitHub authorization. Check callback URL and try again.');
        return;
      }

      const ghHeaders = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Speaker-Booker',
      };
      const [userRes, emailsRes] = await Promise.all([
        fetch('https://api.github.com/user', { headers: ghHeaders }),
        fetch('https://api.github.com/user/emails', { headers: ghHeaders }),
      ]);
      if (!userRes.ok) {
        redirectWithAuthError(res, 'Failed to fetch GitHub profile.');
        return;
      }
      const ghUser = await userRes.json();
      const ghEmails = emailsRes.ok ? await emailsRes.json() : [];
      const primaryVerified = Array.isArray(ghEmails)
        ? ghEmails.find((e) => e.primary && e.verified) || ghEmails.find((e) => e.verified)
        : null;
      const email = String(primaryVerified?.email || '').trim().toLowerCase();
      if (!email) {
        redirectWithAuthError(res, 'Your GitHub account must have a verified email address to sign in.');
        return;
      }

      const fullName = String(ghUser.name || ghUser.login || 'GitHub User').trim().slice(0, 120);
      const avatarUrl = typeof ghUser.avatar_url === 'string' && ghUser.avatar_url.startsWith('https://')
        ? ghUser.avatar_url.slice(0, 500)
        : null;

      let existing = db.prepare('SELECT id, user_status, avatar_url FROM profiles WHERE email = ?').get(email);
      let userId;
      const now = nowIso();

      if (existing) {
        const roles = db.prepare('SELECT role FROM user_roles WHERE profile_id = ? AND is_active = 1').all(existing.id).map((r) => r.role);
        // SECURITY RULE: Never allow OAuth sign-in into Admin/Sub-Admin accounts (require password + MFA)
        if (roles.includes(ROLES.SUPER_ADMIN) || roles.includes(ROLES.SUB_ADMIN)) {
          logSecurityEvent(db, { eventType: 'OAUTH_ADMIN_LOGIN_BLOCKED', severity: 'HIGH', ipAddress: ip, userId: existing.id, email, path: '/api/auth/oauth/github/callback' });
          redirectWithAuthError(res, 'Admin and Sub-Admin accounts must sign in using email and password.');
          return;
        }
        if (existing.user_status !== 'ACTIVE') {
          redirectWithAuthError(res, `Account status is ${existing.user_status.replace(/_/g, ' ').toLowerCase()}.`);
          return;
        }
        userId = existing.id;
        db.prepare('UPDATE profiles SET is_email_verified = 1, avatar_url = COALESCE(avatar_url, ?), last_login_at = ?, updated_at = ? WHERE id = ?')
          .run(avatarUrl, now, now, userId);
      } else {
        userId = uuid();
        runInTransaction((tx) => {
          tx.prepare(`
            INSERT INTO profiles (
              id, email, password_hash, full_name, avatar_url,
              user_status, is_email_verified, email_verified_at, last_login_at, created_at, updated_at
            ) VALUES (?, ?, NULL, ?, ?, 'ACTIVE', 1, ?, ?, ?, ?)
          `).run(userId, email, fullName, avatarUrl, now, now, now, now);
          tx.prepare(`
            INSERT INTO user_roles (id, profile_id, role, is_active, assigned_at)
            VALUES (?, ?, ?, 1, ?)
          `).run(uuid(), userId, ROLES.CUSTOMER, now);
        });
      }

      const user = loadUserProfile(userId);
      const token = signJwt({ sub: user.id, email: user.email, roles: user.roles, ver: user.tokenVersion });
      logSecurityEvent(db, { eventType: 'OAUTH_GITHUB_LOGIN', severity: 'LOW', ipAddress: ip, userId: user.id, email: user.email, path: '/api/auth/oauth/github/callback' });

      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': [authCookie(token), clearOAuthStateCookie()],
      });
      res.end();
    } catch (err) {
      logSecurityEvent(db, { eventType: 'OAUTH_GITHUB_ERROR', severity: 'MEDIUM', ipAddress: ip, path: '/api/auth/oauth/github/callback', details: { error: err.message } });
      redirectWithAuthError(res, 'GitHub sign-in failed. Please try again.');
    }
  });

  // Public signup profile photo upload (rate-limited, magic-byte verified PNG/JPEG/WebP, max 2 MB)
  router.post('/api/auth/upload-avatar', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`avatar:${ip}`, { max: 10, windowMs: 15 * 60_000, db, ip, path: '/api/auth/upload-avatar' });

    const body = await readJsonBody(req, 3.5 * 1024 * 1024);
    const dataUrl = requireString(body.dataUrl, 'dataUrl', { min: 30, max: 3.5 * 1024 * 1024 });
    const match = dataUrl.match(/^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw new AppError(400, 'Only PNG, JPEG, or WebP images are supported');
    }
    const mime = match[1];
    const buffer = Buffer.from(match[3], 'base64');
    if (buffer.length > 2 * 1024 * 1024) {
      throw new AppError(413, 'Profile image exceeds 2 MB limit');
    }
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isWebp = buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
    if ((mime === 'image/png' && !isPng) || (mime === 'image/jpeg' && !isJpeg) || (mime === 'image/webp' && !isWebp)) {
      throw new AppError(400, 'Uploaded file content does not match its declared image format');
    }

    const ext = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '.webp';
    const uploadDir = config.uploadsDir;
    fs.mkdirSync(uploadDir, { recursive: true });
    const filename = `avatar-${uuid()}${ext}`;
    fs.writeFileSync(path.join(uploadDir, filename), buffer);

    sendJson(res, 201, { success: true, url: `/uploads/${filename}` });
  });

  // Public registration:
  // - accountType = 'customer' (default): creates immediate ACTIVE CUSTOMER account
  // - accountType = 'speaker': creates PENDING_APPROVAL applicant account (under review; NO login/token until Admin approves!)
  // NEVER allows assigning SUPER_ADMIN.
  router.post('/api/auth/register', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`register:${ip}`, { max: 10, windowMs: 15 * 60_000, db, ip, path: '/api/auth/register' });

    const body = await readJsonBody(req);
    if (body.website || body.hp) {
      logSecurityEvent(db, { eventType: 'BOT_HONEYPOT_TRIGGERED', severity: 'MEDIUM', ipAddress: ip, path: '/api/auth/register' });
      throw new AppError(400, 'Submission rejected');
    }

    const accountType = String(body.accountType || 'customer').trim().toLowerCase() === 'speaker' ? 'speaker' : 'customer';
    const email = requireEmail(body.email);
    const password = assertStrongPassword(requireString(body.password, 'password', { min: 8, max: 128 }), { minLength: 8 });
    const fullName = requireString(body.fullName || body.name, 'fullName', { min: 2, max: 120 });
    const phoneCountry = optionalString(body.phoneCountry, 'phoneCountry', 6) || 'IN';
    const phone = optionalPhoneE164(body.phone, phoneCountry, 'phone');
    const avatarUrl = validateSafeExternalUrl(optionalString(body.avatarUrl || body.photoUrl, 'avatarUrl', 500), 'avatarUrl');
    const companyName = optionalString(body.companyName, 'companyName', 160);
    const jobTitle = optionalString(body.jobTitle, 'jobTitle', 120);
    if (body.acceptTerms === false) {
      throw new AppError(400, 'You must accept the Terms & Conditions and Privacy Policy.');
    }
    const acceptTerms = body.acceptTerms !== false;

    const existing = db.prepare('SELECT id FROM profiles WHERE email = ?').get(email);
    if (existing) {
      throw new AppError(409, 'An account with this email already exists');
    }

    const userId = uuid();
    const now = nowIso();
    const ua = req.headers['user-agent'] || null;

    if (accountType === 'speaker') {
      if (!phone) {
        throw new AppError(400, 'A valid 10-digit Indian mobile number is required to apply as a speaker.');
      }
      const headline = requireString(body.headline, 'headline', { min: 4, max: 200 });
      const shortBio = requireString(body.shortBio, 'shortBio', { min: 15, max: 1500 });
      const city = optionalString(body.city, 'city', 100);
      const state = optionalIndianState(body.state, 'state');
      if (!state) {
        throw new AppError(400, 'Please select your State or Union Territory of India.');
      }
      const categories = Array.isArray(body.categories)
        ? body.categories.filter(Boolean).slice(0, 6)
        : body.category
          ? [String(body.category)]
          : [];
      const expertiseAreas = Array.isArray(body.expertiseAreas)
        ? body.expertiseAreas.filter(Boolean).slice(0, 12)
        : String(body.expertiseAreas || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
      const languages = Array.isArray(body.languages)
        ? body.languages.filter(Boolean).slice(0, 10)
        : String(body.languages || 'English, Hindi').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 10);
      const yearsOfExperience = optionalPositiveNumber(body.yearsOfExperience, 'yearsOfExperience') ?? 0;
      const feeMin = optionalPositiveNumber(body.feeRangeMin, 'feeRangeMin');
      const feeMax = optionalPositiveNumber(body.feeRangeMax, 'feeRangeMax');
      if (feeMin !== null && feeMax !== null && feeMin > feeMax) {
        throw new AppError(400, 'Minimum expected fee cannot exceed maximum fee.');
      }
      const websiteUrl = validateSafeExternalUrl(optionalString(body.websiteUrl, 'websiteUrl', 500), 'websiteUrl');

      const speakerId = uuid();
      const applicationId = uuid();
      const baseSlug = slugify(fullName) || `speaker-${speakerId.slice(0, 6)}`;

      const encPhone = phone ? encryptField(phone, { table: 'profiles', column: 'phone' }) : null;
      const encAppPhone = phone ? encryptField(phone, { table: 'speaker_applications', column: 'phone' }) : null;
      const encSpEmail = encryptField(email, { table: 'speakers', column: 'admin_contact_email' });
      const encSpPhone = phone ? encryptField(phone, { table: 'speakers', column: 'admin_contact_phone' }) : null;

      runInTransaction((tx) => {
        const slugTaken = tx.prepare('SELECT id FROM speakers WHERE slug = ?').get(baseSlug);
        const slug = slugTaken ? `${baseSlug}-${speakerId.slice(0, 5)}` : baseSlug;

        tx.prepare(`
          INSERT INTO profiles (
            id, email, password_hash, full_name, phone, avatar_url, company_name, job_title, headline, bio,
            user_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)
        `).run(userId, email, hashPassword(password), fullName, encPhone, avatarUrl, companyName, jobTitle, headline, shortBio, now, now);

        // Inactive SPEAKER role until Admin approves!
        tx.prepare(`
          INSERT INTO user_roles (id, profile_id, role, is_active, assigned_at)
          VALUES (?, ?, ?, 0, ?)
        `).run(uuid(), userId, ROLES.SPEAKER, now);

        // Draft, hidden, unverified speaker record linked to this applicant
        tx.prepare(`
          INSERT INTO speakers (
            id, slug, profile_id, display_name, headline, short_bio,
            categories_json, expertise_areas_json, languages_json,
            years_of_experience, photo_url, website_url, admin_contact_email, admin_contact_phone,
            fee_range_min, fee_range_max, currency, city, state, country,
            verification_status, speaker_status, is_public, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, 'India', 'PENDING', 'DRAFT', 0, ?, ?)
        `).run(
          speakerId, slug, userId, fullName, headline, shortBio,
          JSON.stringify(categories), JSON.stringify(expertiseAreas), JSON.stringify(languages),
          yearsOfExperience, avatarUrl, websiteUrl, encSpEmail, encSpPhone,
          feeMin, feeMax, city, state, now, now
        );

        tx.prepare(`
          INSERT INTO speaker_applications (
            id, profile_id, speaker_id, full_name, email, phone, photo_url, headline, short_bio,
            city, state, categories_json, expertise_areas_json, languages_json,
            years_of_experience, fee_range_min, fee_range_max, website_url,
            status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
        `).run(
          applicationId, userId, speakerId, fullName, email, encAppPhone, avatarUrl, headline, shortBio,
          city, state, JSON.stringify(categories), JSON.stringify(expertiseAreas), JSON.stringify(languages),
          yearsOfExperience, feeMin, feeMax, websiteUrl, now, now
        );

        if (encPhone) recordEncryptionMetadata(tx, { tableName: 'profiles', recordId: userId, columnName: 'phone', purpose: 'user_contact_phone' });
        if (encAppPhone) recordEncryptionMetadata(tx, { tableName: 'speaker_applications', recordId: applicationId, columnName: 'phone', purpose: 'applicant_contact_phone' });
        recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: speakerId, columnName: 'admin_contact_email', purpose: 'private_speaker_email' });
        if (encSpPhone) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: speakerId, columnName: 'admin_contact_phone', purpose: 'private_speaker_phone' });

        if (acceptTerms) {
          tx.prepare(`
            INSERT INTO consent_records (id, profile_id, type, granted, policy_version, ip_address, user_agent, created_at)
            VALUES (?, ?, 'TERMS_ACCEPTANCE', 1, ?, ?, ?, ?)
          `).run(uuid(), userId, config.policyVersion, ip, ua, now);
          tx.prepare(`
            INSERT INTO consent_records (id, profile_id, type, granted, policy_version, ip_address, user_agent, created_at)
            VALUES (?, ?, 'PRIVACY_ACCEPTANCE', 1, ?, ?, ?, ?)
          `).run(uuid(), userId, config.policyVersion, ip, ua, now);
        }

        notifyAdmins(tx, {
          type: NOTIFICATION_TYPE.GENERAL,
          title: `New speaker application: ${fullName}`,
          body: `${fullName} (${[city, state].filter(Boolean).join(', ')}) applied as a speaker and is awaiting Admin approval.`,
        });
      });

      logSecurityEvent(db, {
        eventType: 'SPEAKER_APPLICATION_SUBMITTED',
        severity: 'LOW',
        ipAddress: ip,
        userId,
        email,
        path: '/api/auth/register',
      });

      // NEVER return a session token or cookie before Admin approval!
      sendJson(res, 201, {
        success: true,
        pendingApproval: true,
        status: 'UNDER_REVIEW',
        applicationId,
        message: 'Your speaker application is under review. Once approved by our Admin, your profile will officially appear on Speaker Booker and you can sign in.',
      });
      return;
    }

    const encCustPhone = phone ? encryptField(phone, { table: 'profiles', column: 'phone' }) : null;
    runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO profiles (
          id, email, password_hash, full_name, phone, avatar_url, company_name, job_title,
          user_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
      `).run(userId, email, hashPassword(password), fullName, encCustPhone, avatarUrl, companyName, jobTitle, now, now);
      if (encCustPhone) recordEncryptionMetadata(tx, { tableName: 'profiles', recordId: userId, columnName: 'phone', purpose: 'user_contact_phone' });

      tx.prepare(`
        INSERT INTO user_roles (id, profile_id, role, is_active, assigned_at)
        VALUES (?, ?, ?, 1, ?)
      `).run(uuid(), userId, ROLES.CUSTOMER, now);

      if (acceptTerms) {
        tx.prepare(`
          INSERT INTO consent_records (id, profile_id, type, granted, policy_version, ip_address, user_agent, created_at)
          VALUES (?, ?, 'TERMS_ACCEPTANCE', 1, ?, ?, ?, ?)
        `).run(uuid(), userId, config.policyVersion, ip, ua, now);
        tx.prepare(`
          INSERT INTO consent_records (id, profile_id, type, granted, policy_version, ip_address, user_agent, created_at)
          VALUES (?, ?, 'PRIVACY_ACCEPTANCE', 1, ?, ?, ?, ?)
        `).run(uuid(), userId, config.policyVersion, ip, ua, now);
      }
    });

    const user = loadUserProfile(userId);
    const token = signJwt({ sub: user.id, email: user.email, roles: user.roles, ver: user.tokenVersion });
    // Best-effort welcome email (logged in email_logs, idempotent)
    dispatchTemplateEmail({
      templateKey: 'customer_registration',
      to: user.email,
      recipientName: user.fullName,
      referenceType: 'profile',
      referenceId: user.id,
      idempotencyKey: `cust_reg:${user.id}`,
      variables: { customerName: user.fullName },
      db,
    }).catch(() => {});
    sendJson(res, 201, { success: true, user, token }, { 'Set-Cookie': authCookie(token) });
  });

  // Login with brute-force lockout + optional TOTP MFA check
  router.post('/api/auth/login', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const email = requireEmail(body.email);
    const password = requireString(body.password, 'password', { min: 1, max: 128 });
    const mfaCode = body.mfaCode ? String(body.mfaCode).trim() : '';

    checkRateLimit(`login:ip:${ip}`, { max: 20, windowMs: 15 * 60_000, db, ip, path: '/api/auth/login' });
    checkRateLimit(`login:acct:${email}`, { max: 10, windowMs: 15 * 60_000, db, ip, path: '/api/auth/login' });

    const row = db.prepare(`
      SELECT id, email, password_hash, user_status, mfa_enabled, mfa_secret, mfa_last_step, token_version, failed_login_count, locked_until
      FROM profiles WHERE email = ?
    `).get(email);

    if (row && row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
      logSecurityEvent(db, {
        eventType: 'LOGIN_LOCKED_ACCOUNT',
        severity: 'HIGH',
        ipAddress: ip,
        userId: row.id,
        email,
        path: '/api/auth/login',
      });
      throw new AppError(423, 'Account temporarily locked due to repeated failed attempts. Try again later.');
    }

    if (!row || !verifyPassword(password, row.password_hash)) {
      if (row) {
        const nextFails = (row.failed_login_count || 0) + 1;
        const lockUntil = nextFails >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null;
        db.prepare('UPDATE profiles SET failed_login_count = ?, locked_until = ?, updated_at = ? WHERE id = ?').run(
          nextFails,
          lockUntil,
          nowIso(),
          row.id
        );
        logSecurityEvent(db, {
          eventType: lockUntil ? 'ACCOUNT_LOCKED_BRUTE_FORCE' : 'LOGIN_FAILED',
          severity: lockUntil ? 'HIGH' : 'MEDIUM',
          ipAddress: ip,
          userId: row.id,
          email,
          path: '/api/auth/login',
          details: { attempts: nextFails },
        });
      } else {
        logSecurityEvent(db, {
          eventType: 'LOGIN_FAILED_UNKNOWN_EMAIL',
          severity: 'LOW',
          ipAddress: ip,
          email,
          path: '/api/auth/login',
        });
      }
      throw new AppError(401, 'Invalid email or password');
    }

    if (row.user_status === 'PENDING_APPROVAL') {
      throw new AppError(403, 'Your speaker application is pending Admin approval. You can sign in once approved.');
    }
    if (row.user_status === 'REJECTED') {
      throw new AppError(403, 'Your speaker application was not approved. Please contact support for details.');
    }
    if (row.user_status !== 'ACTIVE') {
      throw new AppError(403, `Account is ${row.user_status.toLowerCase()}`);
    }

    if (row.mfa_enabled) {
      if (!mfaCode) {
        sendJson(res, 200, { success: false, mfaRequired: true, message: 'Enter the 6-digit code from your authenticator app.' });
        return;
      }
      const mfaSecretPlain = decryptField(row.mfa_secret, { table: 'profiles', column: 'mfa_secret' });
      const matchedStep = verifyTotpCode(mfaSecretPlain, mfaCode, row.mfa_last_step ?? null);
      if (matchedStep === null) {
        logSecurityEvent(db, { eventType: 'MFA_FAILED', severity: 'HIGH', ipAddress: ip, userId: row.id, email, path: '/api/auth/login' });
        throw new AppError(401, 'Invalid or already-used authenticator MFA code');
      }
      db.prepare('UPDATE profiles SET mfa_last_step = ? WHERE id = ?').run(matchedStep, row.id);
    }

    db.prepare('UPDATE profiles SET failed_login_count = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso(),
      nowIso(),
      row.id
    );
    const user = loadUserProfile(row.id);
    const token = signJwt({ sub: user.id, email: user.email, roles: user.roles, ver: user.tokenVersion });

    sendJson(res, 200, { success: true, user, token }, { 'Set-Cookie': authCookie(token) });
  });

  router.post('/api/auth/logout', async (req, res) => {
    const rawToken = extractToken(req);
    if (rawToken) {
      const payload = verifyJwt(rawToken);
      if (payload?.jti) {
        const db = getDb();
        db.prepare('INSERT OR IGNORE INTO revoked_tokens (jti, profile_id, expires_at, revoked_at) VALUES (?, ?, ?, ?)').run(
          payload.jti,
          payload.sub || null,
          payload.exp || Math.floor(Date.now() / 1000) + config.jwtExpiresSeconds,
          nowIso()
        );
        // Opportunistic cleanup of expired JTIs
        db.prepare('DELETE FROM revoked_tokens WHERE expires_at < ?').run(Math.floor(Date.now() / 1000));
      }
    }
    sendJson(res, 200, { success: true }, { 'Set-Cookie': clearAuthCookie() });
  });

  // Change password (requires current password; enforces 12-char min for Admin, revokes old tokens)
  router.post('/api/auth/change-password', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const currentPassword = requireString(body.currentPassword, 'currentPassword', { min: 1, max: 128 });
    const minLen = user.roles.includes(ROLES.SUPER_ADMIN) ? 12 : 8;
    const newPassword = assertStrongPassword(
      requireString(body.newPassword, 'newPassword', { min: minLen, max: 128 }),
      { minLength: minLen, field: 'newPassword' }
    );
    const db = getDb();
    const row = db.prepare('SELECT password_hash, mfa_enabled, mfa_secret, mfa_last_step, token_version FROM profiles WHERE id = ?').get(user.id);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      logSecurityEvent(db, { eventType: 'PASSWORD_CHANGE_FAILED', severity: 'HIGH', ipAddress: getClientIp(req), userId: user.id, email: user.email, path: '/api/auth/change-password' });
      throw new AppError(401, 'Current password is incorrect');
    }
    if (row.mfa_enabled) {
      const mfaCode = body.mfaCode ? String(body.mfaCode).trim() : '';
      const mfaSecretPlain = decryptField(row.mfa_secret, { table: 'profiles', column: 'mfa_secret' });
      const matchedStep = verifyTotpCode(mfaSecretPlain, mfaCode, row.mfa_last_step ?? null);
      if (matchedStep === null) throw new AppError(401, 'Valid 6-digit MFA code required to change password');
      db.prepare('UPDATE profiles SET mfa_last_step = ? WHERE id = ?').run(matchedStep, user.id);
    }
    const nextVer = (row.token_version || 1) + 1;
    db.prepare('UPDATE profiles SET password_hash = ?, token_version = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword), nextVer, nowIso(), user.id
    );
    logSecurityEvent(db, { eventType: 'PASSWORD_CHANGED_SESSIONS_REVOKED', severity: 'MEDIUM', ipAddress: getClientIp(req), userId: user.id, email: user.email, path: '/api/auth/change-password' });
    const freshToken = signJwt({ sub: user.id, email: user.email, roles: user.roles, ver: nextVer });
    sendJson(res, 200, { success: true, token: freshToken, message: 'Password updated and previous sessions revoked.' }, { 'Set-Cookie': authCookie(freshToken) });
  });

  // Emergency global session revocation (for compromise response)
  router.post('/api/auth/sessions/revoke-all', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const password = requireString(body.password, 'password', { min: 1, max: 128 });
    const db = getDb();
    const row = db.prepare('SELECT password_hash, token_version FROM profiles WHERE id = ?').get(user.id);
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new AppError(401, 'Re-authentication password is incorrect');
    }
    const nextVer = (row.token_version || 1) + 1;
    db.prepare('UPDATE profiles SET token_version = ?, updated_at = ? WHERE id = ?').run(nextVer, nowIso(), user.id);
    logSecurityEvent(db, { eventType: 'ALL_SESSIONS_REVOKED', severity: 'HIGH', ipAddress: getClientIp(req), userId: user.id, email: user.email, path: '/api/auth/sessions/revoke-all' });
    sendJson(res, 200, { success: true, message: 'All active sessions have been revoked. Please sign in again.' }, { 'Set-Cookie': clearAuthCookie() });
  });

  router.get('/api/auth/me', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const mfaRow = db.prepare('SELECT mfa_enabled FROM profiles WHERE id = ?').get(user.id);
    sendJson(res, 200, { success: true, user: { ...user, mfaEnabled: Boolean(mfaRow?.mfa_enabled) } });
  });

  // Update own profile (never allows changing role or status)
  router.patch('/api/auth/me', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const db = getDb();

    const updates = {};
    if (body.fullName !== undefined) updates.full_name = requireString(body.fullName, 'fullName', { min: 2, max: 120 });
    let phoneEncrypted = false;
    if (body.phone !== undefined) {
      const plainPhone = optionalPhoneE164(body.phone, optionalString(body.phoneCountry, 'phoneCountry', 6) || 'IN', 'phone');
      updates.phone = plainPhone ? encryptField(plainPhone, { table: 'profiles', column: 'phone' }) : null;
      phoneEncrypted = Boolean(plainPhone);
    }
    if (body.companyName !== undefined) updates.company_name = optionalString(body.companyName, 'companyName', 160);
    if (body.jobTitle !== undefined) updates.job_title = optionalString(body.jobTitle, 'jobTitle', 120);
    if (body.organization !== undefined) updates.organization = optionalString(body.organization, 'organization', 160);
    if (body.bio !== undefined) updates.bio = optionalString(body.bio, 'bio', 1000);

    const fields = Object.keys(updates);
    if (fields.length) {
      updates.updated_at = nowIso();
      const allFields = Object.keys(updates);
      db.prepare(`UPDATE profiles SET ${allFields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`).run(
        ...allFields.map((f) => updates[f]),
        user.id
      );
      if (phoneEncrypted) recordEncryptionMetadata(db, { tableName: 'profiles', recordId: user.id, columnName: 'phone', purpose: 'user_contact_phone' });
    }
    sendJson(res, 200, { success: true, user: loadUserProfile(user.id) });
  });

  // Self account deactivation (reversible — Admin can reactivate later)
  router.post('/api/auth/deactivate', async (req, res) => {
    const user = requireAuth(req);
    if (user.roles.includes(ROLES.SUPER_ADMIN)) {
      throw new AppError(400, 'Admin account cannot be self-deactivated');
    }
    const db = getDb();
    const now = nowIso();
    db.prepare(`UPDATE profiles SET user_status = 'INACTIVE', token_version = COALESCE(token_version, 1) + 1, deactivated_at = ?, updated_at = ? WHERE id = ?`).run(now, now, user.id);
    logSecurityEvent(db, { eventType: 'ACCOUNT_DEACTIVATED', severity: 'LOW', ipAddress: getClientIp(req), userId: user.id, email: user.email, path: '/api/auth/deactivate' });
    sendJson(res, 200, { success: true, message: 'Account deactivated. Contact Admin to reactivate it anytime.' }, { 'Set-Cookie': clearAuthCookie() });
  });

  // Step 1 of 2-step verification for permanent account deletion (sends 6-digit OTP to registered email)
  router.post('/api/auth/delete/otp', async (req, res) => {
    const user = requireAuth(req);
    if (user.roles.includes(ROLES.SUPER_ADMIN)) {
      throw new AppError(400, 'Admin account cannot be deleted');
    }
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`del:otp:ip:${ip}`, { max: 8, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/auth/delete/otp' });
    checkRateLimit(`del:otp:usr:${user.id}`, { max: 5, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/auth/delete/otp' });

    const body = await readJsonBody(req);
    const row = db.prepare('SELECT id, email, full_name AS fullName, password_hash FROM profiles WHERE id = ?').get(user.id);
    if (!row) throw new AppError(404, 'Account not found');
    if (row.password_hash) {
      const password = requireString(body.password, 'password', { min: 1, max: 128 });
      if (!verifyPassword(password, row.password_hash)) {
        logSecurityEvent(db, { eventType: 'ACCOUNT_DELETE_OTP_AUTH_FAILED', severity: 'MEDIUM', ipAddress: ip, userId: user.id, email: user.email, path: '/api/auth/delete/otp' });
        throw new AppError(401, 'Current password is incorrect');
      }
    }

    const recent = db.prepare(`
      SELECT created_at FROM otp_tokens WHERE identifier = ? AND purpose = 'account_delete' ORDER BY created_at DESC LIMIT 1
    `).get(row.email);
    if (recent && Date.now() - new Date(recent.created_at).getTime() < 30_000) {
      throw new AppError(429, 'Please wait 30 seconds before requesting another verification code.');
    }

    const code = generateOtpCode();
    const now = nowIso();
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    runInTransaction((tx) => {
      tx.prepare("UPDATE otp_tokens SET invalidated_at = ? WHERE identifier = ? AND purpose = 'account_delete' AND used_at IS NULL AND invalidated_at IS NULL").run(now, row.email);
      tx.prepare(`
        INSERT INTO otp_tokens (id, identifier, purpose, code_hash, expires_at, ip_address, created_at)
        VALUES (?, ?, 'account_delete', ?, ?, ?, ?)
      `).run(uuid(), row.email, hashTokenWithSalt(code), expiresAt, ip, now);
    });

    logSecurityEvent(db, { eventType: 'ACCOUNT_DELETE_OTP_ISSUED', severity: 'MEDIUM', ipAddress: ip, userId: user.id, email: row.email, path: '/api/auth/delete/otp' });

    if (config.isEmailConfigured) {
      try {
        await sendAccountDeleteOtpEmail({ to: row.email, fullName: row.fullName, code });
      } catch (err) {
        logSecurityEvent(db, { eventType: 'ACCOUNT_DELETE_OTP_EMAIL_FAILED', severity: 'HIGH', ipAddress: ip, userId: user.id, email: row.email, path: '/api/auth/delete/otp', details: { error: err.message } });
        throw new AppError(502, 'Could not send verification email right now. Please try again shortly.');
      }
    }

    sendJson(res, 200, {
      success: true,
      emailMode: config.isEmailConfigured ? 'smtp' : 'sandbox',
      message: config.isEmailConfigured
        ? `A 6-digit verification code has been sent to ${row.email}.`
        : 'A 6-digit verification code has been issued (expires in 10 minutes).',
      ...(!config.isProduction && !config.isEmailConfigured ? { sandboxOtpPreview: code } : {}),
    });
  });

  // Self account deletion (Step 2 of 2-step verification — password + email OTP + typing DELETE; Admins cannot delete user IDs!)
  router.delete('/api/auth/me', async (req, res) => {
    const user = requireAuth(req);
    if (user.roles.includes(ROLES.SUPER_ADMIN)) {
      throw new AppError(400, 'Admin account cannot be deleted');
    }
    const body = await readJsonBody(req);
    if (String(body.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      throw new AppError(400, 'Type DELETE to confirm permanent account deletion');
    }
    const otpCode = requireString(body.otpCode, 'otpCode', { min: 6, max: 6 });

    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`del:ver:ip:${ip}`, { max: 15, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/auth/me' });

    const row = db.prepare('SELECT id, email, password_hash, user_status FROM profiles WHERE id = ?').get(user.id);
    if (!row) throw new AppError(404, 'Account not found');
    if (row.password_hash) {
      const password = requireString(body.password, 'password', { min: 1, max: 128 });
      if (!verifyPassword(password, row.password_hash)) {
        logSecurityEvent(db, { eventType: 'ACCOUNT_DELETE_AUTH_FAILED', severity: 'MEDIUM', ipAddress: ip, userId: user.id, email: user.email, path: '/api/auth/me' });
        throw new AppError(401, 'Current password is incorrect');
      }
    }

    const otpRow = db.prepare(`
      SELECT * FROM otp_tokens
      WHERE identifier = ? AND purpose = 'account_delete' AND used_at IS NULL AND invalidated_at IS NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(row.email);
    if (!otpRow || new Date(otpRow.expires_at).getTime() <= Date.now()) {
      throw new AppError(400, 'Verification code is invalid or expired. Request a new code first.');
    }
    if (otpRow.attempts >= otpRow.max_attempts) {
      db.prepare('UPDATE otp_tokens SET invalidated_at = ? WHERE id = ?').run(nowIso(), otpRow.id);
      logSecurityEvent(db, { eventType: 'ACCOUNT_DELETE_OTP_BRUTE_FORCE', severity: 'HIGH', ipAddress: ip, userId: user.id, email: row.email, path: '/api/auth/me' });
      throw new AppError(429, 'Maximum verification attempts exceeded. Request a new code.');
    }
    if (!verifyTokenWithSalt(otpCode, otpRow.code_hash)) {
      db.prepare('UPDATE otp_tokens SET attempts = attempts + 1 WHERE id = ?').run(otpRow.id);
      logSecurityEvent(db, { eventType: 'ACCOUNT_DELETE_OTP_INVALID', severity: 'MEDIUM', ipAddress: ip, userId: user.id, email: row.email, path: '/api/auth/me' });
      throw new AppError(400, 'Incorrect 6-digit verification code');
    }

    const now = nowIso();
    const bookingCount = db.prepare('SELECT COUNT(*) AS c FROM booking_requests WHERE customer_id = ?').get(user.id).c;
    const speakerRow = db.prepare('SELECT id FROM speakers WHERE profile_id = ?').get(user.id);
    const hasAllocations = speakerRow
      ? db.prepare('SELECT COUNT(*) AS c FROM booking_speaker_allocations WHERE speaker_id = ?').get(speakerRow.id).c > 0
      : false;

    let mode = 'HARD_DELETED';
    runInTransaction((tx) => {
      tx.prepare('UPDATE otp_tokens SET used_at = ? WHERE id = ?').run(now, otpRow.id);
      if (bookingCount === 0 && !hasAllocations) {
        if (speakerRow) {
          tx.prepare('UPDATE speakers SET profile_id = NULL, speaker_status = \'INACTIVE\', is_public = 0, updated_at = ? WHERE id = ?').run(now, speakerRow.id);
        }
        allowOwnerProfileDelete(tx, user.id);
        try {
          tx.prepare('DELETE FROM profiles WHERE id = ?').run(user.id);
        } finally {
          clearOwnerProfileDelete(tx);
        }
      } else {
        // Retain anonymized ledger stub when legally-required bookings/invoices exist
        mode = 'ANONYMIZED';
        const scrubEmail = `deleted-${user.id.slice(0, 8)}-${Date.now().toString(36)}@deleted.invalid`;
        tx.prepare(`
          UPDATE profiles
          SET email = ?, password_hash = NULL, full_name = 'Deleted User', phone = NULL,
              avatar_url = NULL, business_name = NULL, company_name = NULL, job_title = NULL,
              organization = NULL, bio = NULL, headline = NULL, mfa_enabled = 0,
              mfa_secret = NULL, mfa_pending_secret = NULL, mfa_last_step = NULL,
              user_status = 'DELETED', token_version = COALESCE(token_version, 1) + 1,
              deactivated_at = ?, updated_at = ?
          WHERE id = ?
        `).run(scrubEmail, now, now, user.id);
        tx.prepare('UPDATE user_roles SET is_active = 0, revoked_at = ? WHERE profile_id = ?').run(now, user.id);
        if (speakerRow) {
          tx.prepare('UPDATE speakers SET speaker_status = \'INACTIVE\', is_public = 0, updated_at = ? WHERE id = ?').run(now, speakerRow.id);
        }
      }
      logSecurityEvent(tx, {
        eventType: 'ACCOUNT_DELETED_BY_OWNER',
        severity: 'MEDIUM',
        ipAddress: ip,
        userId: user.id,
        path: '/api/auth/me',
        details: { mode },
      });
    });

    sendJson(
      res,
      200,
      {
        success: true,
        mode,
        message: mode === 'HARD_DELETED'
          ? 'Your account has been permanently deleted.'
          : 'Your account has been deleted and personal details removed. Historical booking invoices are retained anonymously for legal compliance.',
      },
      { 'Set-Cookie': clearAuthCookie() }
    );
  });

  // Forgot password (anti-enumeration response)
  router.post('/api/auth/forgot-password', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const email = requireEmail(body.email);

    checkRateLimit(`forgot:ip:${ip}`, { max: 8, windowMs: 15 * 60_000, db, ip, path: '/api/auth/forgot-password' });
    checkRateLimit(`forgot:acct:${email}`, { max: 3, windowMs: 15 * 60_000, db, ip, path: '/api/auth/forgot-password' });

    const profile = db.prepare('SELECT id, full_name AS fullName, email FROM profiles WHERE email = ? AND user_status = ?').get(email, 'ACTIVE');
    let devResetToken = null;
    let emailDispatched = false;
    if (profile) {
      const rawToken = crypto.randomBytes(24).toString('hex');
      const now = nowIso();
      const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
      // Invalidate previous unused tokens
      db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE profile_id = ? AND used_at IS NULL').run(now, profile.id);
      db.prepare(`
        INSERT INTO password_reset_tokens (id, profile_id, token_hash, expires_at, ip_address, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(uuid(), profile.id, hashTokenWithSalt(rawToken), expiresAt, ip, now);

      logSecurityEvent(db, { eventType: 'PASSWORD_RESET_REQUESTED', severity: 'LOW', ipAddress: ip, userId: profile.id, email, path: '/api/auth/forgot-password' });
      if (config.isEmailConfigured) {
        try {
          const mailRes = await sendPasswordResetEmail({ to: profile.email, fullName: profile.fullName, token: rawToken });
          emailDispatched = Boolean(mailRes?.sent);
        } catch (err) {
          logSecurityEvent(db, { eventType: 'PASSWORD_RESET_EMAIL_FAILED', severity: 'MEDIUM', ipAddress: ip, userId: profile.id, email, path: '/api/auth/forgot-password', details: { error: err.message } });
        }
      } else if (!config.isProduction) {
        devResetToken = rawToken;
      }
    }

    sendJson(res, 200, {
      success: true,
      emailMode: config.isEmailConfigured ? 'smtp' : 'sandbox',
      message: config.isEmailConfigured
        ? 'If that email is registered, a password reset link and token have been emailed to your inbox (valid for 30 minutes).'
        : 'If that email is registered, a password reset link/token has been issued (valid for 30 minutes).',
      ...(devResetToken ? { sandboxResetToken: devResetToken } : {}),
    });
  });

  // Reset password using single-use token
  router.post('/api/auth/reset-password', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`reset:${ip}`, { max: 10, windowMs: 15 * 60_000, db, ip, path: '/api/auth/reset-password' });

    const body = await readJsonBody(req);
    const email = requireEmail(body.email);
    const token = requireString(body.token, 'token', { min: 10, max: 200 });

    const profile = db.prepare('SELECT id, token_version FROM profiles WHERE email = ?').get(email);
    if (!profile) throw new AppError(400, 'Invalid or expired reset token');

    const roles = db.prepare('SELECT role FROM user_roles WHERE profile_id = ? AND is_active = 1').all(profile.id).map((r) => r.role);
    const minLen = roles.includes(ROLES.SUPER_ADMIN) ? 12 : 8;
    const newPassword = assertStrongPassword(
      requireString(body.newPassword, 'newPassword', { min: minLen, max: 128 }),
      { minLength: minLen, field: 'newPassword' }
    );

    const rows = db.prepare(`
      SELECT id, token_hash, expires_at FROM password_reset_tokens
      WHERE profile_id = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 3
    `).all(profile.id);

    const matched = rows.find((r) => new Date(r.expires_at).getTime() > Date.now() && verifyTokenWithSalt(token, r.token_hash));
    if (!matched) {
      logSecurityEvent(db, { eventType: 'PASSWORD_RESET_INVALID', severity: 'MEDIUM', ipAddress: ip, userId: profile.id, email, path: '/api/auth/reset-password' });
      throw new AppError(400, 'Invalid or expired reset token');
    }

    const now = nowIso();
    runInTransaction((tx) => {
      tx.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(now, matched.id);
      tx.prepare('UPDATE profiles SET password_hash = ?, token_version = COALESCE(token_version, 1) + 1, failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(
        hashPassword(newPassword),
        now,
        profile.id
      );
    });
    sendJson(res, 200, { success: true, message: 'Password updated successfully. You may now sign in.' });
  });

  // Server-side OTP Request (cryptographically secure, hashed, single-use, resend cooldown, anti-enumeration)
  router.post('/api/auth/otp/request', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const identifier = requireEmail(body.email, 'email');
    const purpose = optionalString(body.purpose, 'purpose', 40) || 'email_verify';

    checkRateLimit(`otp:req:ip:${ip}`, { max: 8, windowMs: 10 * 60_000, db, ip, path: '/api/auth/otp/request' });
    checkRateLimit(`otp:req:id:${identifier}`, { max: 3, windowMs: 10 * 60_000, db, ip, path: '/api/auth/otp/request' });

    const recent = db.prepare(`
      SELECT created_at FROM otp_tokens WHERE identifier = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1
    `).get(identifier, purpose);
    if (recent && Date.now() - new Date(recent.created_at).getTime() < 30_000) {
      throw new AppError(429, 'Please wait 30 seconds before requesting another OTP.');
    }

    const code = generateOtpCode();
    const now = nowIso();
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    runInTransaction((tx) => {
      // Invalidate all previous unused OTPs for this identifier+purpose
      tx.prepare('UPDATE otp_tokens SET invalidated_at = ? WHERE identifier = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL').run(
        now,
        identifier,
        purpose
      );
      tx.prepare(`
        INSERT INTO otp_tokens (id, identifier, purpose, code_hash, expires_at, ip_address, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(uuid(), identifier, purpose, hashTokenWithSalt(code), expiresAt, ip, now);
    });

    logSecurityEvent(db, { eventType: 'OTP_ISSUED', severity: 'LOW', ipAddress: ip, email: identifier, path: '/api/auth/otp/request', details: { purpose } });

    sendJson(res, 200, {
      success: true,
      message: 'If eligible, a 6-digit verification code has been issued (expires in 10 minutes).',
      ...(!config.isProduction && !config.isEmailConfigured ? { sandboxOtpPreview: code } : {}),
    });
  });

  // Server-side OTP Verify (single-use, max 5 attempts, timing-safe)
  router.post('/api/auth/otp/verify', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const identifier = requireEmail(body.email, 'email');
    const code = requireString(body.code, 'code', { min: 6, max: 6 });
    const purpose = optionalString(body.purpose, 'purpose', 40) || 'email_verify';

    checkRateLimit(`otp:ver:ip:${ip}`, { max: 15, windowMs: 10 * 60_000, db, ip, path: '/api/auth/otp/verify' });

    const row = db.prepare(`
      SELECT * FROM otp_tokens
      WHERE identifier = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(identifier, purpose);

    if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
      throw new AppError(400, 'OTP is invalid or expired');
    }
    if (row.attempts >= row.max_attempts) {
      db.prepare('UPDATE otp_tokens SET invalidated_at = ? WHERE id = ?').run(nowIso(), row.id);
      logSecurityEvent(db, { eventType: 'OTP_BRUTE_FORCE_BLOCKED', severity: 'HIGH', ipAddress: ip, email: identifier, path: '/api/auth/otp/verify' });
      throw new AppError(429, 'Maximum verification attempts exceeded. Request a new OTP.');
    }

    if (!verifyTokenWithSalt(code, row.code_hash)) {
      db.prepare('UPDATE otp_tokens SET attempts = attempts + 1 WHERE id = ?').run(row.id);
      logSecurityEvent(db, { eventType: 'OTP_INVALID_ATTEMPT', severity: 'MEDIUM', ipAddress: ip, email: identifier, path: '/api/auth/otp/verify', details: { attempts: row.attempts + 1 } });
      throw new AppError(400, 'Incorrect OTP code');
    }

    const now = nowIso();
    runInTransaction((tx) => {
      tx.prepare('UPDATE otp_tokens SET used_at = ? WHERE id = ?').run(now, row.id);
      tx.prepare('UPDATE profiles SET is_email_verified = 1, email_verified_at = ?, updated_at = ? WHERE email = ?').run(now, now, identifier);
    });

    sendJson(res, 200, { success: true, verified: true });
  });

  // TOTP MFA Setup / Enable / Disable (stages pending secret; never silently replaces active MFA!)
  router.post('/api/auth/mfa/setup', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare('SELECT mfa_enabled, mfa_secret, mfa_last_step, password_hash FROM profiles WHERE id = ?').get(user.id);
    if (row?.mfa_enabled) {
      const body = await readJsonBody(req);
      const currentCode = body.currentCode ? String(body.currentCode).trim() : '';
      const password = body.password ? String(body.password) : '';
      if (!password || !verifyPassword(password, row.password_hash)) {
        throw new AppError(401, 'Current password required to rotate active MFA');
      }
      if (verifyTotpCode(decryptField(row.mfa_secret, { table: 'profiles', column: 'mfa_secret' }), currentCode, row.mfa_last_step ?? null) === null) {
        throw new AppError(401, 'Current 6-digit MFA code required to rotate active MFA');
      }
    }
    const secret = generateTotpSecret();
    const encPending = encryptField(secret, { table: 'profiles', column: 'mfa_pending_secret' });
    db.prepare('UPDATE profiles SET mfa_pending_secret = ?, updated_at = ? WHERE id = ?').run(encPending, nowIso(), user.id);
    recordEncryptionMetadata(db, { tableName: 'profiles', recordId: user.id, columnName: 'mfa_pending_secret', purpose: 'totp_mfa_pending_secret' });
    sendJson(res, 200, {
      success: true,
      secret,
      otpAuthUri: buildOtpAuthUri({ secret, email: user.email }),
    });
  });

  router.post('/api/auth/mfa/enable', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const code = requireString(body.code, 'code', { min: 6, max: 6 });
    const db = getDb();
    const row = db.prepare('SELECT mfa_pending_secret, mfa_secret, mfa_last_step FROM profiles WHERE id = ?').get(user.id);
    const candidateSecret = row?.mfa_pending_secret
      ? decryptField(row.mfa_pending_secret, { table: 'profiles', column: 'mfa_pending_secret' })
      : row?.mfa_secret
        ? decryptField(row.mfa_secret, { table: 'profiles', column: 'mfa_secret' })
        : null;
    if (!candidateSecret) throw new AppError(400, 'Run MFA setup first');
    const matchedStep = verifyTotpCode(candidateSecret, code, row?.mfa_last_step ?? null);
    if (matchedStep === null) throw new AppError(400, 'Invalid 6-digit MFA code');

    const encSecret = encryptField(candidateSecret, { table: 'profiles', column: 'mfa_secret' });
    db.prepare('UPDATE profiles SET mfa_secret = ?, mfa_pending_secret = NULL, mfa_enabled = 1, mfa_last_step = ?, updated_at = ? WHERE id = ?').run(
      encSecret, matchedStep, nowIso(), user.id
    );
    recordEncryptionMetadata(db, { tableName: 'profiles', recordId: user.id, columnName: 'mfa_secret', purpose: 'totp_mfa_secret' });
    logSecurityEvent(db, { eventType: 'MFA_ENABLED', severity: 'LOW', ipAddress: getClientIp(req), userId: user.id, email: user.email, path: '/api/auth/mfa/enable' });
    sendJson(res, 200, { success: true, mfaEnabled: true });
  });

  router.post('/api/auth/mfa/disable', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const code = requireString(body.code, 'code', { min: 6, max: 6 });
    const db = getDb();
    const row = db.prepare('SELECT mfa_secret, mfa_enabled, mfa_last_step FROM profiles WHERE id = ?').get(user.id);
    if (!row?.mfa_enabled) throw new AppError(400, 'MFA is not currently enabled');
    if (verifyTotpCode(decryptField(row.mfa_secret, { table: 'profiles', column: 'mfa_secret' }), code, row.mfa_last_step ?? null) === null) throw new AppError(400, 'Invalid 6-digit MFA code');

    db.prepare('UPDATE profiles SET mfa_enabled = 0, mfa_secret = NULL, mfa_pending_secret = NULL, mfa_last_step = NULL, updated_at = ? WHERE id = ?').run(nowIso(), user.id);
    logSecurityEvent(db, { eventType: 'MFA_DISABLED', severity: 'MEDIUM', ipAddress: getClientIp(req), userId: user.id, email: user.email, path: '/api/auth/mfa/disable' });
    sendJson(res, 200, { success: true, mfaEnabled: false });
  });
}
