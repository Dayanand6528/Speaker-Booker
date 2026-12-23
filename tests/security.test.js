import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { closeDb } from '../src/db/database.js';
import { computeHmacSha256Hex, deterministicUuid } from '../src/utils/crypto.js';
import { generateTotpCode, resetRateLimits } from '../src/utils/security.js';
import { config } from '../src/config.js';

let server;
let baseUrl;
let tempDir;

async function req(urlPath, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, text, json, headers: res.headers };
}

before(async () => {
  // Never hit live Brevo SMTP or live Supabase OAuth from automated tests when local .env exists
  config.isEmailConfigured = false;
  config.smtpUser = '';
  config.smtpPass = '';
  config.isSupabaseConfigured = false;
  config.supabaseUrl = '';
  config.supabaseAnonKey = '';
  config.isGithubDirectOAuthConfigured = false;
  config.githubClientId = '';
  config.githubClientSecret = '';
  config.isRazorpayLive = false;
  config.razorpayKeyId = '';
  config.razorpayKeySecret = 'sandbox-razorpay-secret';
  config.disablePgSync = true;
  config.razorpayWebhookSecret = 'sandbox-webhook-secret';
  resetRateLimits();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-sec-'));
  server = createServer({ dbPath: path.join(tempDir, 'sec.db'), autoSeed: true, quiet: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server?.listening) {
    await new Promise((resolve) => server.close(resolve));
  }
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('5-Round Security Audit & Regression Suite', () => {
  let adminToken;
  let custAToken;
  let custBToken;
  let speakerToken;
  let speakerId;
  let bookingAId;

  it('Round 1 — Authentication, brute-force lockout, OTP, password reset, MFA & honest OAuth', async () => {
    // OAuth honestly reports 501 when unconfigured instead of faking auth
    const oauth = await req('/api/auth/oauth/google');
    assert.equal(oauth.status, 501);

    // Self-registration cannot escalate to SUPER_ADMIN
    const regA = await req('/api/auth/register', { method: 'POST', body: { email: 'custa@example.com', password: 'Strong@Password1', fullName: 'Customer A', role: 'SUPER_ADMIN' } });
    assert.equal(regA.status, 201);
    assert.equal(regA.json.user.role, 'CUSTOMER');
    custAToken = regA.json.token;

    const regB = await req('/api/auth/register', { method: 'POST', body: { email: 'custb@example.com', password: 'Strong@Password2', fullName: 'Customer B' } });
    assert.equal(regB.status, 201);
    custBToken = regB.json.token;

    // Brute-force lockout after 5 wrong attempts on Customer B
    for (let i = 0; i < 5; i += 1) {
      const fail = await req('/api/auth/login', { method: 'POST', body: { email: 'custb@example.com', password: 'wrong' } });
      assert.equal(fail.status, 401);
    }
    const locked = await req('/api/auth/login', { method: 'POST', body: { email: 'custb@example.com', password: 'Strong@Password2' } });
    assert.equal(locked.status, 423);

    // Forgot & reset password clears lockout using single-use hashed token
    const fp = await req('/api/auth/forgot-password', { method: 'POST', body: { email: 'custb@example.com' } });
    assert.equal(fp.status, 200);
    assert.ok(fp.json.sandboxResetToken);
    const reset = await req('/api/auth/reset-password', { method: 'POST', body: { email: 'custb@example.com', token: fp.json.sandboxResetToken, newPassword: 'New@Password2' } });
    assert.equal(reset.status, 200);
    // Pre-reset JWT is immediately revoked by token_version bump!
    assert.equal((await req('/api/auth/me', { token: custBToken })).status, 401);
    custBToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'custb@example.com', password: 'New@Password2' } })).json.token;
    assert.ok(custBToken);
    // Token replay must fail
    const replayReset = await req('/api/auth/reset-password', { method: 'POST', body: { email: 'custb@example.com', token: fp.json.sandboxResetToken, newPassword: 'Another@Password2' } });
    assert.equal(replayReset.status, 400);

    // OTP single-use + cooldown + invalidation
    const otpReq = await req('/api/auth/otp/request', { method: 'POST', body: { email: 'custa@example.com' } });
    assert.equal(otpReq.status, 200);
    const cooldown = await req('/api/auth/otp/request', { method: 'POST', body: { email: 'custa@example.com' } });
    assert.equal(cooldown.status, 429);
    const badOtp = await req('/api/auth/otp/verify', { method: 'POST', body: { email: 'custa@example.com', code: '000000' } });
    if (otpReq.json.sandboxOtpPreview !== '000000') assert.equal(badOtp.status, 400);
    const okOtp = await req('/api/auth/otp/verify', { method: 'POST', body: { email: 'custa@example.com', code: otpReq.json.sandboxOtpPreview } });
    assert.equal(okOtp.status, 200);
    const reuseOtp = await req('/api/auth/otp/verify', { method: 'POST', body: { email: 'custa@example.com', code: otpReq.json.sandboxOtpPreview } });
    assert.equal(reuseOtp.status, 400);

    // TOTP MFA setup + replay prevention + overwrite protection + login enforcement on Customer A
    const mfaSetup = await req('/api/auth/mfa/setup', { method: 'POST', token: custAToken });
    assert.equal(mfaSetup.status, 200);
    const validTotp = generateTotpCode(mfaSetup.json.secret);
    const mfaEn = await req('/api/auth/mfa/enable', { method: 'POST', token: custAToken, body: { code: validTotp } });
    assert.equal(mfaEn.status, 200);
    // Cannot silently overwrite active MFA secret without re-auth password + active code
    const mfaOverwrite = await req('/api/auth/mfa/setup', { method: 'POST', token: custAToken, body: {} });
    assert.equal(mfaOverwrite.status, 401);
    const loginNoMfa = await req('/api/auth/login', { method: 'POST', body: { email: 'custa@example.com', password: 'Strong@Password1' } });
    assert.equal(loginNoMfa.json.mfaRequired, true);
    // Replaying exact TOTP code from enable step MUST be rejected
    const replayTotp = await req('/api/auth/login', { method: 'POST', body: { email: 'custa@example.com', password: 'Strong@Password1', mfaCode: validTotp } });
    assert.equal(replayTotp.status, 401);
    // Next time step succeeds cleanly
    const loginWithMfa = await req('/api/auth/login', { method: 'POST', body: { email: 'custa@example.com', password: 'Strong@Password1', mfaCode: generateTotpCode(mfaSetup.json.secret, 1) } });
    assert.equal(loginWithMfa.status, 200);
    custAToken = loginWithMfa.json.token;

    // Reset rate limit bucket before running bulk negative input-validation matrix
    resetRateLimits();

    // Strict email validation rejects malformed addresses
    for (const badEmail of ['usergmail.com', 'user@', '@gmail.com', 'user@gmail', 'user..name@gmail.com']) {
      const r = await req('/api/auth/register', { method: 'POST', body: { email: badEmail, password: 'S3cureB0oker!99', fullName: 'Bad Email' } });
      assert.equal(r.status, 400, `Expected 400 for malformed email ${badEmail}`);
    }
    // Common/weak password rejected
    for (const weakPw of ['short1A', 'Password@123', 'alllowercase123']) {
      const r = await req('/api/auth/register', { method: 'POST', body: { email: 'weakpw@example.com', password: weakPw, fullName: 'Weak PW' } });
      assert.equal(r.status, 400, `Expected 400 for weak password ${weakPw}`);
    }
    // International phone E.164 normalization & country length validation
    const badInPhone = await req('/api/auth/register', { method: 'POST', body: { email: 'badph@example.com', password: 'S3cureB0oker!99', fullName: 'Bad Phone', phone: '982001234', phoneCountry: 'IN' } });
    assert.equal(badInPhone.status, 400);
    const okInPhone = await req('/api/auth/register', { method: 'POST', body: { email: 'okph@example.com', password: 'S3cureB0oker!99', fullName: 'Good Phone', phone: '9820012345', phoneCountry: 'IN' } });
    assert.equal(okInPhone.status, 201);
    assert.equal(okInPhone.json.user.phone, '+919820012345');

    // Verify 11th register from same IP is blocked by rate limiter (429)
    const rateBlocked = await req('/api/auth/register', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.99' }, // spoofed header must be ignored when TRUST_PROXY=false!
      body: { email: 'spoof@example.com', password: 'S3cureB0oker!99', fullName: 'Spoof IP' },
    });
    assert.equal(rateBlocked.status, 429);
    resetRateLimits();
    // Single-session logout immediately revokes the JWT server-side
    const logoutRes = await req('/api/auth/logout', { method: 'POST', token: okInPhone.json.token });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await req('/api/auth/me', { token: okInPhone.json.token });
    assert.equal(afterLogout.status, 401);

    // Admin & Speaker logins
    adminToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'admin@speakerbooker.com', password: 'Admin@123' } })).json.token;
    speakerToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'ananya@speakerbooker.com', password: 'Speaker@123' } })).json.token;
  });

  it('Round 2 — Authorization, IDOR prevention & private speaker field isolation', async () => {
    // Admin creates speaker with private admin contact info
    const spCreate = await req('/api/speakers', {
      method: 'POST',
      token: adminToken,
      body: {
        displayName: 'Confidential Test Speaker',
        headline: 'Privacy Check Expert',
        shortBio: 'Verifies private speaker fields are never leaked publicly.',
        adminContactEmail: 'secret-agent@private.example',
        adminContactPhone: '+91-99999-00000',
        adminPricingNotes: 'Minimum floor 1.2L',
        isPublic: true,
        speakerStatus: 'ACTIVE',
        verificationStatus: 'VERIFIED',
      },
    });
    assert.equal(spCreate.status, 201);
    speakerId = spCreate.json.speaker.id;

    // Public list & detail NEVER leak admin_* private fields
    const pubList = await req('/api/speakers');
    const pubSp = pubList.json.speakers.find((s) => s.id === speakerId);
    assert.ok(pubSp);
    assert.equal('adminContactEmail' in pubSp, false);
    assert.equal('adminContactPhone' in pubSp, false);
    assert.equal('adminPricingNotes' in pubSp, false);

    // Customer cannot access Admin endpoints
    for (const p of ['/api/dashboard/stats', '/api/admin/users', '/api/admin/security-events', '/api/payments']) {
      const r = await req(p, { token: custAToken });
      assert.equal(r.status, 403, `Expected 403 for ${p}`);
    }

    // Customer A creates booking; Customer B CANNOT read it (IDOR blocked)
    const b = await req('/api/bookings', {
      method: 'POST',
      token: custAToken,
      body: { eventName: 'Private Summit A', eventType: 'corporate', eventDate: '2027-06-10', budgetAmount: 200000 },
    });
    assert.equal(b.status, 201);
    bookingAId = b.json.booking.id;

    const idor = await req(`/api/bookings/${bookingAId}`, { token: custBToken });
    assert.equal(idor.status, 403);
  });

  it('Round 3 — API hardening: security headers, CSRF, SSRF, SQLi, honeypot & traversal', async () => {
    const h = await req('/api/health');
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(h.headers.get('content-security-policy'), /default-src 'self'/);

    // CSRF rejected on cross-origin cookie-auth POST
    const csrf = await req('/api/bookings', {
      method: 'POST',
      headers: {
        cookie: `sb_auth_token=${custAToken}`,
        origin: 'https://evil-attacker.example',
      },
      body: { eventName: 'CSRF Attack', eventType: 'corporate', eventDate: '2027-07-01' },
    });
    assert.equal(csrf.status, 403);

    // Bot honeypot rejected
    const bot = await req('/api/bookings', {
      method: 'POST',
      token: custAToken,
      body: { eventName: 'Bot Event', eventType: 'corporate', eventDate: '2027-07-02', website: 'http://spam.bot' },
    });
    assert.equal(bot.status, 400);

    // SSRF internal URL rejected on speaker creation (metadata, RFC1918, hex, .local)
    for (const ssrfUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/admin',
      'http://192.168.1.10/secret',
      'http://172.16.0.5/',
      'http://0x7f000001/',
      'http://internal-db.local/',
    ]) {
      const ssrf = await req('/api/speakers', {
        method: 'POST',
        token: adminToken,
        body: {
          displayName: 'SSRF Test',
          headline: 'Check URL filter',
          shortBio: 'Validates internal cloud metadata URLs are blocked.',
          websiteUrl: ssrfUrl,
        },
      });
      assert.equal(ssrf.status, 400, `Expected 400 for SSRF URL ${ssrfUrl}`);
    }

    // CSRF rejected even with bogus non-Bearer Authorization header or Sec-Fetch-Site: cross-site
    const csrfFakeAuth = await req('/api/bookings', {
      method: 'POST',
      headers: {
        cookie: `sb_auth_token=${custAToken}`,
        authorization: 'Basic bogus',
        origin: 'https://evil-attacker.example',
      },
      body: { eventName: 'CSRF Bypass', eventType: 'corporate', eventDate: '2027-07-01' },
    });
    assert.equal(csrfFakeAuth.status, 403);
    const csrfFetchSite = await req('/api/bookings', {
      method: 'POST',
      headers: {
        cookie: `sb_auth_token=${custAToken}`,
        'sec-fetch-site': 'cross-site',
      },
      body: { eventName: 'Cross Site', eventType: 'corporate', eventDate: '2027-07-01' },
    });
    assert.equal(csrfFetchSite.status, 403);

    // Invalid calendar rollover date rejected
    const badDate = await req('/api/bookings', {
      method: 'POST',
      token: custAToken,
      body: { eventName: 'Bad Date Event', eventType: 'corporate', eventDate: '2027-02-31' },
    });
    assert.equal(badDate.status, 400);

    // SQLi payload harmlessly treated as literal search text
    const sqli = await req("/api/speakers?search=' OR '1'='1");
    assert.equal(sqli.status, 200);
    assert.equal(sqli.json.speakers.length, 0);

    // Path traversal blocked
    assert.equal((await req('/..%2Fpackage.json')).status, 403);
  });

  it('Round 4 — Booking duplicates, conflict prevention, HMAC webhook & security logging', async () => {
    // Duplicate submission blocked within 2 minutes
    const dup = await req('/api/bookings', {
      method: 'POST',
      token: custAToken,
      body: { eventName: 'Private Summit A', eventType: 'corporate', eventDate: '2027-06-10' },
    });
    assert.equal(dup.status, 409);

    // Confirm first booking on 2027-06-10
    await req(`/api/bookings/${bookingAId}/allocate`, { method: 'POST', token: adminToken, body: { speakerId, agreedAmount: 180000 } });
    const payReq = await req('/api/payments/request', { method: 'POST', token: adminToken, body: { bookingRequestId: bookingAId } });
    const ordId = payReq.json.order.id;
    const payId = 'pay_sec_001';
    const sig = computeHmacSha256Hex(`${ordId}|${payId}`, config.razorpayKeySecret);
    await req('/api/payments/verify', { method: 'POST', token: custAToken, body: { razorpayOrderId: ordId, razorpayPaymentId: payId, razorpaySignature: sig } });
    const conf = await req(`/api/bookings/${bookingAId}/confirm`, { method: 'POST', token: adminToken });
    assert.equal(conf.status, 200);

    // Second booking same speaker + same date must hit 409 conflict unless overrideConflict + overrideReason
    const b2 = await req('/api/bookings', {
      method: 'POST',
      token: custBToken,
      body: { eventName: 'Conflicting Summit B', eventType: 'corporate', eventDate: '2027-06-10' },
    });
    // Cannot issue payment request before allocating a speaker
    const earlyPay = await req('/api/payments/request', {
      method: 'POST',
      token: adminToken,
      body: { bookingRequestId: b2.json.booking.id, amount: 100000 },
    });
    assert.equal(earlyPay.status, 400);

    const conflict = await req(`/api/bookings/${b2.json.booking.id}/allocate`, {
      method: 'POST',
      token: adminToken,
      body: { speakerId, agreedAmount: 180000 },
    });
    assert.equal(conflict.status, 409);

    // Forged webhook is rejected and recorded in Security Center
    const badWh = await req('/api/webhooks/razorpay', { method: 'POST', body: '{"event":"payment.captured"}', headers: { 'x-razorpay-signature': 'deadbeef' } });
    assert.equal(badWh.status, 401);

    // Amount mismatch on signed payment.captured webhook is rejected
    const mismatchPayload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_amt_bad', order_id: ordId, amount: 100 } } },
    });
    const mismatchSig = computeHmacSha256Hex(mismatchPayload, config.razorpayWebhookSecret);
    const badAmtWh = await req('/api/webhooks/razorpay', { method: 'POST', body: mismatchPayload, headers: { 'x-razorpay-signature': mismatchSig } });
    assert.equal(badAmtWh.status, 400);

    // Delayed payment.failed webhook must NOT regress CAPTURED payment back to FAILED
    const lateFailPayload = JSON.stringify({
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_late_fail', order_id: ordId } } },
    });
    const lateFailSig = computeHmacSha256Hex(lateFailPayload, config.razorpayWebhookSecret);
    await req('/api/webhooks/razorpay', { method: 'POST', body: lateFailPayload, headers: { 'x-razorpay-signature': lateFailSig } });
    const payCheck = await req(`/api/payments?bookingRequestId=${bookingAId}`, { token: adminToken });
    assert.equal(payCheck.json.paymentRequest.status, 'CAPTURED');

    // Refund exceeding captured payment amount is rejected
    const overRefund = await req('/api/payments/refunds', { method: 'POST', token: adminToken, body: { bookingRequestId: bookingAId, amount: 9999999, reason: 'Over refund test' } });
    assert.equal(overRefund.status, 400);

    const secLogs = await req('/api/admin/security-events', { token: adminToken });
    assert.equal(secLogs.status, 200);
    assert.ok(secLogs.json.events.some((e) => e.eventType === 'WEBHOOK_INVALID_SIGNATURE'));
    assert.ok(secLogs.json.events.some((e) => e.eventType === 'WEBHOOK_AMOUNT_MISMATCH'));
    assert.ok(secLogs.json.events.some((e) => e.eventType === 'ACCOUNT_LOCKED_BRUTE_FORCE'));
    assert.ok(secLogs.json.events.some((e) => e.eventType === 'UNAUTHORIZED_ADMIN_ACCESS_ATTEMPT'));
  });

  it('Round 5 — Customer refund request, controlled speaker updates, CMS & custom category', async () => {
    const rr = await req(`/api/bookings/${bookingAId}/request-refund`, { method: 'POST', token: custAToken, body: { reason: 'Venue flooded due to monsoon' } });
    assert.equal(rr.status, 200);
    assert.equal(rr.json.booking.status, 'REFUND_REQUESTED');

    // Custom category
    const cat = await req('/api/speakers/categories', { method: 'POST', token: adminToken, body: { name: 'Quantum Computing', description: 'Future compute speakers' } });
    assert.equal(cat.status, 201);

    // Controlled speaker profile update request
    const spMe = await req('/api/auth/me', { token: speakerToken });
    const updReq = await req(`/api/speakers/${spMe.json.user.speaker.id}/update-requests`, { method: 'POST', token: speakerToken, body: { headline: 'Updated AI Safety Keynote Leader' } });
    assert.equal(updReq.status, 201);
    const approve = await req(`/api/speaker-update-requests/${updReq.json.id}`, { method: 'PATCH', token: adminToken, body: { decision: 'APPROVED', adminNote: 'Looks great' } });
    assert.equal(approve.status, 200);

    // Support ticket cannot reference another customer's booking (IDOR blocked)
    const ticketIdor = await req('/api/tickets', {
      method: 'POST',
      token: custBToken,
      body: { subject: 'Sneaky Ticket', description: 'Attempting to attach to Customer A booking.', bookingRequestId: bookingAId },
    });
    assert.equal(ticketIdor.status, 403);

    // Availability public read excludes internal UNAVAILABLE slot notes
    await req('/api/availability', { method: 'POST', token: adminToken, body: { speakerId, date: '2027-09-10', status: 'UNAVAILABLE', note: 'Private medical leave' } });
    const pubAvail = await req(`/api/availability?speakerId=${speakerId}`);
    assert.equal(pubAvail.json.availability.some((a) => a.note === 'Private medical leave'), false);

    // Emergency session revocation invalidates existing tokens
    const rev = await req('/api/auth/sessions/revoke-all', { method: 'POST', token: custBToken, body: { password: 'New@Password2' } });
    assert.equal(rev.status, 200);
    assert.equal((await req('/api/auth/me', { token: custBToken })).status, 401);
    // Re-login Customer B for deactivation check
    custBToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'custb@example.com', password: 'New@Password2' } })).json.token;

    // Customer self-deactivation works cleanly
    const deact = await req('/api/auth/deactivate', { method: 'POST', token: custBToken });
    assert.equal(deact.status, 200);
    const afterDeact = await req('/api/auth/me', { token: custBToken });
    assert.equal(afterDeact.status, 401);
  });

  it('Deterministic seeded UUIDs keep seeded admin/speaker JWTs valid across fresh containers', async () => {
    const adminMe1 = await req('/api/auth/me', { token: adminToken });
    assert.equal(adminMe1.status, 200);
    assert.equal(adminMe1.json.user.id, deterministicUuid('profile:admin@speakerbooker.com'));

    const spMe1 = await req('/api/auth/me', { token: speakerToken });
    assert.equal(spMe1.status, 200);
    assert.equal(spMe1.json.user.id, deterministicUuid('profile:ananya@speakerbooker.com'));

    // Simulate a second cold serverless container with its own freshly seeded SQLite DB
    const db2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cold-'));
    const db2Path = path.join(db2Dir, 'cold.db');
    let server2;
    try {
      await new Promise((resolve) => server.close(resolve));
      closeDb();
      server2 = createServer({ dbPath: db2Path, autoSeed: true, quiet: true });
      await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve));
      const base2 = `http://127.0.0.1:${server2.address().port}`;
      const me2 = await fetch(`${base2}/api/auth/me`, { headers: { Authorization: `Bearer ${adminToken}` } });
      assert.equal(me2.status, 200);
      const stats2 = await fetch(`${base2}/api/dashboard/stats`, { headers: { Authorization: `Bearer ${adminToken}` } });
      assert.equal(stats2.status, 200);
      const me2Json = await me2.json();
      assert.equal(me2Json.user.id, adminMe1.json.user.id);
      assert.equal(me2Json.user.email, 'admin@speakerbooker.com');
    } finally {
      if (server2) await new Promise((resolve) => server2.close(resolve));
      closeDb();
      fs.rmSync(db2Dir, { recursive: true, force: true });
    }
  });

  it('Enforces user-only self-deletion while Admin can only Activate/Deactivate', async () => {
    // Re-open server cleanly on original test DB
    const db3Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-del-'));
    const db3Path = path.join(db3Dir, 'del.db');
    let server3;
    try {
      server3 = createServer({ dbPath: db3Path, autoSeed: true, quiet: true });
      await new Promise((resolve) => server3.listen(0, '127.0.0.1', resolve));
      const base3 = `http://127.0.0.1:${server3.address().port}`;
      const call3 = async (p, { method = 'GET', body, token } = {}) => {
        const r = await fetch(`${base3}${p}`, {
          method,
          headers: {
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: r.status, json: await r.json().catch(() => null) };
      };

      const adm = await call3('/api/auth/login', { method: 'POST', body: { email: 'admin@speakerbooker.com', password: 'Admin@123' } });
      const admTok = adm.json.token;

      const reg = await call3('/api/auth/register', {
        method: 'POST',
        body: { email: 'ownerdelete@example.com', password: 'Strong@Password9', fullName: 'Owner Delete' },
      });
      assert.equal(reg.status, 201);
      const userId = reg.json.user.id;
      const userTok = reg.json.token;

      // Admin MUST NOT have a delete user endpoint
      const admDel = await call3(`/api/admin/users/${userId}`, { method: 'DELETE', token: admTok });
      assert.equal(admDel.status, 404);

      // Admin can deactivate and reactivate the account
      const admDeact = await call3(`/api/admin/users/${userId}`, { method: 'PATCH', token: admTok, body: { userStatus: 'INACTIVE' } });
      assert.equal(admDeact.status, 200);
      assert.equal((await call3('/api/auth/me', { token: userTok })).status, 401);

      const admAct = await call3(`/api/admin/users/${userId}`, { method: 'PATCH', token: admTok, body: { userStatus: 'ACTIVE' } });
      assert.equal(admAct.status, 200);
      const relogin = await call3('/api/auth/login', { method: 'POST', body: { email: 'ownerdelete@example.com', password: 'Strong@Password9' } });
      assert.equal(relogin.status, 200);
      const freshTok = relogin.json.token;

      // Admin cannot delete themselves either via self-delete
      const admSelfDel = await call3('/api/auth/me', { method: 'DELETE', token: admTok, body: { password: 'Admin@123', confirmText: 'DELETE', otpCode: '000000' } });
      assert.equal(admSelfDel.status, 400);

      // Two-step verification required for owner self-delete
      assert.equal((await call3('/api/auth/me', { method: 'DELETE', token: freshTok, body: { password: 'Strong@Password9', confirmText: 'DELETE' } })).status, 400);
      assert.equal((await call3('/api/auth/delete/otp', { method: 'POST', token: freshTok, body: { password: 'WrongPassword1!' } })).status, 401);

      const otpStep = await call3('/api/auth/delete/otp', { method: 'POST', token: freshTok, body: { password: 'Strong@Password9' } });
      assert.equal(otpStep.status, 200);
      const delOtp = otpStep.json.sandboxOtpPreview;
      assert.match(delOtp, /^\d{6}$/);

      // Rejects wrong confirmation text, wrong password, and wrong OTP
      assert.equal((await call3('/api/auth/me', { method: 'DELETE', token: freshTok, body: { password: 'Strong@Password9', confirmText: 'NO', otpCode: delOtp } })).status, 400);
      assert.equal((await call3('/api/auth/me', { method: 'DELETE', token: freshTok, body: { password: 'WrongPassword1!', confirmText: 'DELETE', otpCode: delOtp } })).status, 401);
      assert.equal((await call3('/api/auth/me', { method: 'DELETE', token: freshTok, body: { password: 'Strong@Password9', confirmText: 'DELETE', otpCode: '000000' === delOtp ? '111111' : '000000' } })).status, 400);

      // Valid 2-step owner self-delete removes account permanently
      const delOk = await call3('/api/auth/me', { method: 'DELETE', token: freshTok, body: { password: 'Strong@Password9', confirmText: 'DELETE', otpCode: delOtp } });
      assert.equal(delOk.status, 200);
      assert.equal(delOk.json.mode, 'HARD_DELETED');
      assert.equal((await call3('/api/auth/me', { token: freshTok })).status, 401);
      assert.equal((await call3('/api/auth/login', { method: 'POST', body: { email: 'ownerdelete@example.com', password: 'Strong@Password9' } })).status, 401);
    } finally {
      if (server3) await new Promise((resolve) => server3.close(resolve));
      closeDb();
      fs.rmSync(db3Dir, { recursive: true, force: true });
    }
  });
});
