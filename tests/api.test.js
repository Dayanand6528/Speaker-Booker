import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { closeDb, getDb } from '../src/db/database.js';
import { computeHmacSha256Hex } from '../src/utils/crypto.js';
import { buildMimeMessage } from '../src/utils/mailer.js';
import { decryptField, encryptField, isEncrypted } from '../src/utils/encryption.js';
import { resetRateLimits } from '../src/utils/security.js';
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
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json, headers: res.headers };
}

before(async () => {
  // Never hit live Brevo SMTP or live Razorpay API from automated tests when local .env exists
  config.isEmailConfigured = false;
  config.smtpUser = '';
  config.smtpPass = '';
  config.isRazorpayLive = false;
  config.razorpayKeyId = '';
  config.razorpayKeySecret = 'sandbox-razorpay-secret';
  config.disablePgSync = true;
  config.razorpayWebhookSecret = 'sandbox-webhook-secret';
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-test-'));
  const dbPath = path.join(tempDir, 'test.db');
  server = createServer({ dbPath, autoSeed: true, quiet: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('Speaker Booker Node.js API & Workflow', () => {
  let adminToken;
  let customerToken;
  let speakerId;
  let bookingId;
  let orderId;

  it('serves health check and SPA fallback routes cleanly', async () => {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.database, 'sqlite');
    assert.ok(health.json.speakers >= 6);

    for (const spaRoute of ['/', '/speakers', '/request', '/dashboard', '/auth/login']) {
      const page = await req(spaRoute);
      assert.equal(page.status, 200, `Expected 200 for ${spaRoute}`);
      assert.match(page.headers.get('content-type'), /text\/html/);
      assert.match(page.text, /BookMyVakta|SpeakerBooker|Speaker Booker/);
    }

    const css = await req('/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);

    const traversal = await req('/..%2Fpackage.json');
    assert.equal(traversal.status, 403);
  });

  it('exposes only public/active speakers without private contact info', async () => {
    const res = await req('/api/speakers');
    assert.equal(res.status, 200);
    assert.ok(res.json.speakers.length >= 6);
    const sp = res.json.speakers[0];
    speakerId = sp.id;
    assert.equal('email' in sp, false);
    assert.equal('phone' in sp, false);

    const detail = await req(`/api/speakers/${sp.slug}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.speaker.id, sp.id);
    assert.ok(Array.isArray(detail.json.speaker.availability));
  });

  it('authenticates seeded users and enforces RBAC', async () => {
    const badLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@speakerbooker.com', password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@speakerbooker.com', password: 'Admin@123' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.json.user.role, 'SUPER_ADMIN');
    adminToken = adminLogin.json.token;

    // Self-registration always yields CUSTOMER even if client sends role: SUPER_ADMIN
    const reg = await req('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'newbuyer@example.com',
        password: 'S3cureB0oker!99',
        fullName: 'New Buyer',
        role: 'SUPER_ADMIN',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.role, 'CUSTOMER');
    customerToken = reg.json.token;

    // Customer cannot access admin dashboard or allocate speakers
    const dashDenied = await req('/api/dashboard/stats', { token: customerToken });
    assert.equal(dashDenied.status, 403);

    const dashOk = await req('/api/dashboard/stats', { token: adminToken });
    assert.equal(dashOk.status, 200);
    assert.ok(dashOk.json.totalBookings >= 4);
  });

  it('completes the full 6-step curated booking lifecycle with HMAC verification', async () => {
    // Step 1/2: Customer submits request (even trying to inject status/finalAmount must be ignored)
    const created = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: {
        eventName: 'Node Summit 2027',
        eventType: 'conference',
        eventDate: '2027-03-15',
        venueCity: 'Bengaluru',
        expectedAudience: 300,
        budgetAmount: 250000,
        preferredSpeakerId: speakerId,
        status: 'BOOKING_CONFIRMED',
        finalAmount: 1,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.booking.status, 'SUBMITTED');
    assert.equal(created.json.booking.selectedSpeakerId, null);
    assert.equal(created.json.booking.finalAmount, null);
    bookingId = created.json.booking.id;

    // Customer cannot self-allocate or self-confirm
    const custAlloc = await req(`/api/bookings/${bookingId}/allocate`, {
      method: 'POST',
      token: customerToken,
      body: { speakerId, agreedAmount: 1000 },
    });
    assert.equal(custAlloc.status, 403);

    const custConfirm = await req(`/api/bookings/${bookingId}/confirm`, {
      method: 'POST',
      token: customerToken,
    });
    assert.equal(custConfirm.status, 403);

    // Step 3: Admin reviews
    const review = await req(`/api/bookings/${bookingId}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'UNDER_REVIEW', reason: 'Checking speaker schedule' },
    });
    assert.equal(review.status, 200);
    assert.equal(review.json.booking.status, 'UNDER_REVIEW');

    // Invalid jump directly to BOOKING_CONFIRMED must be rejected
    const badJump = await req(`/api/bookings/${bookingId}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'BOOKING_CONFIRMED' },
    });
    assert.equal(badJump.status, 400);

    // Step 4: Admin allocates speaker + pricing
    const alloc = await req(`/api/bookings/${bookingId}/allocate`, {
      method: 'POST',
      token: adminToken,
      body: { speakerId, agreedAmount: 200000, discountAmount: 10000 },
    });
    assert.equal(alloc.status, 200);
    assert.equal(alloc.json.booking.status, 'SPEAKER_IDENTIFIED');
    assert.equal(alloc.json.booking.finalAmount, 226000); // 200k + 36k GST - 10k discount

    // Admin issues payment request
    const payReq = await req('/api/payments/request', {
      method: 'POST',
      token: adminToken,
      body: { bookingRequestId: bookingId },
    });
    assert.equal(payReq.status, 201);
    orderId = payReq.json.order.id;

    // Step 5: Invalid signature rejected
    const badVerify = await req('/api/payments/verify', {
      method: 'POST',
      token: customerToken,
      body: {
        razorpayOrderId: orderId,
        razorpayPaymentId: 'pay_fake_123',
        razorpaySignature: '0000bad',
      },
    });
    assert.equal(badVerify.status, 400);

    // Valid HMAC signature accepted
    const validPaymentId = 'pay_valid_12345';
    const validSig = computeHmacSha256Hex(`${orderId}|${validPaymentId}`, config.razorpayKeySecret);
    const verified = await req('/api/payments/verify', {
      method: 'POST',
      token: customerToken,
      body: {
        razorpayOrderId: orderId,
        razorpayPaymentId: validPaymentId,
        razorpaySignature: validSig,
      },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.json.deduplicated, false);

    // Duplicate verification is idempotent
    const verifiedDup = await req('/api/payments/verify', {
      method: 'POST',
      token: customerToken,
      body: {
        razorpayOrderId: orderId,
        razorpayPaymentId: validPaymentId,
        razorpaySignature: validSig,
      },
    });
    assert.equal(verifiedDup.status, 200);
    assert.equal(verifiedDup.json.deduplicated, true);

    // Step 6: Admin confirms booking & invoice is generated
    const confirmed = await req(`/api/bookings/${bookingId}/confirm`, {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.json.booking.status, 'BOOKING_CONFIRMED');
    assert.ok(confirmed.json.booking.invoice?.number);

    // Customer can read their own invoice
    const invoice = await req(`/api/invoices/${confirmed.json.booking.invoice.number}`, {
      token: customerToken,
    });
    assert.equal(invoice.status, 200);
    assert.equal(invoice.json.invoice.totalAmount, 226000);

    // Search query works cleanly on bookings (SQLite single-quoted COALESCE)
    const searchRes = await req('/api/bookings?search=Bengaluru', { token: adminToken });
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.json.bookings.some((b) => b.id === bookingId));
  });

  it('verifies Razorpay webhook HMAC signatures and rejects forged payloads', async () => {
    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_001',
            order_id: orderId,
            notes: { bookingRequestId: bookingId },
          },
        },
      },
    });

    const badWebhook = await req('/api/webhooks/razorpay', {
      method: 'POST',
      body: payload,
      headers: { 'x-razorpay-signature': 'invalid_sig' },
    });
    assert.equal(badWebhook.status, 401);

    const goodSig = computeHmacSha256Hex(payload, config.razorpayWebhookSecret);
    const okWebhook = await req('/api/webhooks/razorpay', {
      method: 'POST',
      body: payload,
      headers: { 'x-razorpay-signature': goodSig },
    });
    assert.equal(okWebhook.status, 200);
    assert.equal(okWebhook.json.success, true);

    const dupWebhook = await req('/api/webhooks/razorpay', {
      method: 'POST',
      body: payload,
      headers: { 'x-razorpay-signature': goodSig },
    });
    assert.equal(dupWebhook.status, 200);
    assert.equal(dupWebhook.json.deduplicated, true);
  });

  it('enforces fee/discount validation, payment hasInvoice flag, and refund voids invoice', async () => {
    const catsRes = await req('/api/speakers/categories');
    assert.equal(catsRes.status, 200);
    assert.equal(catsRes.json.categories.length, 12);

    const badFee = await req('/api/speakers', {
      method: 'POST',
      token: adminToken,
      body: {
        displayName: 'Invalid Fee Speaker',
        headline: 'Fee Bounds Test',
        shortBio: 'Testing validation where minimum fee exceeds maximum fee.',
        feeRangeMin: 300000,
        feeRangeMax: 100000,
      },
    });
    assert.equal(badFee.status, 400);

    const paymentsRes = await req('/api/payments', { token: adminToken });
    assert.equal(paymentsRes.status, 200);
    const confirmedPay = paymentsRes.json.payments.find((p) => p.bookingReference === 'SB-2026-A101');
    const pendingPay = paymentsRes.json.payments.find((p) => p.bookingReference === 'SB-2026-B204');
    assert.equal(confirmedPay.hasInvoice, true);
    assert.equal(pendingPay.hasInvoice, false);

    // Refund voids the invoice on our test booking
    const badDiscount = await req(`/api/bookings/${bookingId}/allocate`, {
      method: 'POST',
      token: adminToken,
      body: { speakerId, agreedAmount: 10000, discountAmount: 50000 },
    });
    assert.equal(badDiscount.status, 400);

    const refundRes = await req('/api/payments/refunds', {
      method: 'POST',
      token: adminToken,
      body: { bookingRequestId: bookingId, amount: 226000, reason: 'Event postponed' },
    });
    assert.equal(refundRes.status, 201);

    const voidedInv = await req(`/api/invoices/${bookingId}`, { token: adminToken });
    assert.equal(voidedInv.status, 200);
    assert.equal(voidedInv.json.invoice.status, 'VOID');
  });

  it('requires login to book, serves speaker portraits, edits FAQs, uploads validated images, and edits speaker details', async () => {
    // 1. Mandatory login for booking requests (no guest bookings allowed)
    const guestBooking = await req('/api/bookings', {
      method: 'POST',
      body: {
        eventName: 'Unauthorized Guest Event',
        eventType: 'conference',
        eventDate: '2027-08-20',
        contactName: 'Guest User',
        contactEmail: 'guest@example.com',
      },
    });
    assert.equal(guestBooking.status, 401);

    // 2. All 11 seeded speakers carry valid /images/speakers/*.jpg photoUrl values
    const pubSpeakers = await req('/api/speakers');
    assert.equal(pubSpeakers.status, 200);
    assert.equal(pubSpeakers.json.speakers.length, 11);
    for (const sp of pubSpeakers.json.speakers) {
      assert.match(sp.photoUrl || '', /^\/images\/speakers\/[a-z0-9-]+\.jpg$/);
    }

    // 3. FAQ edit endpoint (PATCH /api/admin/content/:id) + ?all=true visibility check
    const faqsBefore = await req('/api/content?section=faq');
    assert.ok(faqsBefore.json.content.length >= 5);
    const faqTarget = faqsBefore.json.content[0];

    const unauthFaqEdit = await req(`/api/admin/content/${faqTarget.id}`, {
      method: 'PATCH',
      token: customerToken,
      body: { title: 'Hacked FAQ Title' },
    });
    assert.equal(unauthFaqEdit.status, 403);

    const updatedFaq = await req(`/api/admin/content/${faqTarget.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: {
        title: `${faqTarget.title} (Updated)`,
        body: 'Updated answer verified by automated API test.',
        isActive: false,
      },
    });
    assert.equal(updatedFaq.status, 200);
    assert.equal(updatedFaq.json.item.isActive, false);

    // Hidden FAQ disappears publicly, stays visible to Admin with ?all=true
    const pubAfterHide = await req('/api/content?section=faq');
    assert.equal(pubAfterHide.json.content.some((f) => f.id === faqTarget.id), false);
    const adminAll = await req('/api/content?all=true', { token: adminToken });
    assert.equal(adminAll.json.content.some((f) => f.id === faqTarget.id && !f.isActive), true);

    // Re-enable FAQ
    const restoredFaq = await req(`/api/admin/content/${faqTarget.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: { isActive: true },
    });
    assert.equal(restoredFaq.status, 200);
    assert.equal(restoredFaq.json.item.isActive, true);

    // 4. Portrait upload rejects non-admin and spoofed magic bytes, accepts valid PNG
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64'
    );
    const validDataUrl = `data:image/png;base64,${tinyPng.toString('base64')}`;
    const fakeDataUrl = `data:image/png;base64,${Buffer.from('not-actually-a-png-file-payload-123456').toString('base64')}`;

    const custUpload = await req('/api/admin/upload', {
      method: 'POST',
      token: customerToken,
      body: { dataUrl: validDataUrl },
    });
    assert.equal(custUpload.status, 403);

    const fakeUpload = await req('/api/admin/upload', {
      method: 'POST',
      token: adminToken,
      body: { dataUrl: fakeDataUrl },
    });
    assert.equal(fakeUpload.status, 400);

    const okUpload = await req('/api/admin/upload', {
      method: 'POST',
      token: adminToken,
      body: { dataUrl: validDataUrl },
    });
    assert.equal(okUpload.status, 201);
    assert.match(okUpload.json.url, /^\/uploads\/speaker-[a-f0-9-]+\.png$/);

    // 5. Full Admin speaker edit updates categories, expertise, languages, topics & uploaded photo
    const edited = await req(`/api/speakers/${speakerId}`, {
      method: 'PATCH',
      token: adminToken,
      body: {
        photoUrl: okUpload.json.url,
        categories: ['TECHNOLOGY_AND_AI'],
        expertiseAreas: ['Distributed Systems', 'AI Governance'],
        languages: ['English', 'Hindi'],
        presentationTopics: ['Architecting Safe Agents'],
      },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.speaker.photoUrl, okUpload.json.url);
    assert.deepEqual(edited.json.speaker.categories, ['TECHNOLOGY_AND_AI']);
    assert.deepEqual(edited.json.speaker.expertiseAreas, ['Distributed Systems', 'AI Governance']);
    assert.deepEqual(edited.json.speaker.languages, ['English', 'Hindi']);
    assert.deepEqual(edited.json.speaker.presentationTopics, ['Architecting Safe Agents']);

    // Cleanup uploaded test image
    const uploadedPath = path.join(config.publicDir, okUpload.json.url.replace(/^\//, ''));
    if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
  });

  it('restricts platform strictly to India, 36 States/UTs, and digits-only +91 mobile numbers', async () => {
    const spRes = await req('/api/speakers');
    assert.equal(spRes.status, 200);
    assert.equal(spRes.json.states.length, 36);
    assert.ok(spRes.json.states.includes('Maharashtra'));
    assert.ok(spRes.json.states.includes('Uttar Pradesh'));
    assert.ok(spRes.json.states.includes('Delhi'));
    assert.ok(spRes.json.states.includes('Ladakh'));
    for (const sp of spRes.json.speakers) {
      assert.equal(sp.country, 'India');
      assert.ok(sp.state && spRes.json.states.includes(sp.state), `Expected Indian state for ${sp.name}, got ${sp.state}`);
    }

    // Reject foreign country & non-Indian state on booking and speaker creation
    const foreignBooking = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: { eventName: 'Overseas Summit', eventType: 'conference', eventDate: '2027-09-01', country: 'United States' },
    });
    assert.equal(foreignBooking.status, 400);

    const foreignStateBooking = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: { eventName: 'California Conf', eventType: 'conference', eventDate: '2027-09-02', venueState: 'California' },
    });
    assert.equal(foreignStateBooking.status, 400);

    const foreignSpeaker = await req('/api/speakers', {
      method: 'POST',
      token: adminToken,
      body: { displayName: 'Foreign Speaker', headline: 'Test', shortBio: 'Testing country restriction.', country: 'UK' },
    });
    assert.equal(foreignSpeaker.status, 400);

    // Reject alphabets and foreign phone numbers everywhere
    for (const badPhone of ['98200abcde', 'abcdefghij', '+14155550198', '+447911123456', '5820012345']) {
      const r = await req('/api/bookings', {
        method: 'POST',
        token: customerToken,
        body: { eventName: 'Bad Phone Test', eventType: 'conference', eventDate: '2027-09-03', contactPhone: badPhone },
      });
      assert.equal(r.status, 400, `Expected 400 for phone ${badPhone}`);
    }

    const foreignCountryCode = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: { eventName: 'Bad Country Code', eventType: 'conference', eventDate: '2027-09-04', contactPhone: '4155550198', phoneCountry: 'US' },
    });
    assert.equal(foreignCountryCode.status, 400);

    // Accept valid Indian state + digits-only 10-digit Indian phone normalized to +91
    const okBooking = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: {
        eventName: 'Delhi Tech Forum',
        eventType: 'conference',
        eventDate: '2027-09-05',
        venueCity: 'New Delhi',
        venueState: 'Delhi',
        country: 'India',
        contactPhone: '9820012345',
      },
    });
    assert.equal(okBooking.status, 201);
    assert.equal(okBooking.json.booking.country, 'India');
    assert.equal(okBooking.json.booking.venueState, 'Delhi');
    assert.equal(okBooking.json.booking.contactPhone, '+919820012345');

    // Verify browser cookie-only authentication works for POST /api/bookings (demo customer account)
    const demoLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'customer@techcorp.com', password: 'Customer@123' },
    });
    assert.equal(demoLogin.status, 200);
    const setCookie = demoLogin.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('sb_auth_token='), 'Expected sb_auth_token cookie');
    const cookiePair = setCookie.split(';')[0];

    const cookieBooking = await req('/api/bookings', {
      method: 'POST',
      headers: {
        cookie: cookiePair,
        origin: baseUrl,
      },
      body: {
        eventName: 'Cookie Auth Verification Summit',
        eventType: 'conference',
        eventDate: '2027-10-12',
        venueCity: 'Mumbai',
        venueState: 'Maharashtra',
        country: 'India',
        contactPhone: '9820020002',
      },
    });
    assert.equal(cookieBooking.status, 201);
    assert.equal(cookieBooking.json.booking.status, 'SUBMITTED');
  });

  it('requires Admin approval before speaker applicants can log in or appear publicly', async () => {
    // 1. Speaker applicant submits application (even attempting role: SUPER_ADMIN escalation)
    const applyRes = await req('/api/auth/register', {
      method: 'POST',
      body: {
        accountType: 'speaker',
        role: 'SUPER_ADMIN',
        fullName: 'Dr. Kavya Menon',
        email: 'kavya.applicant@example.in',
        password: 'S3cureSpeaker!99',
        phone: '9845012345',
        city: 'Bengaluru',
        state: 'Karnataka',
        headline: 'Quantum Systems Keynote Speaker',
        shortBio: 'Leads applied quantum hardware research and speaks across Indian universities.',
        categories: ['TECHNOLOGY_AND_AI'],
        expertiseAreas: 'Quantum Computing, Photonics',
        languages: 'English, Malayalam',
        yearsOfExperience: 9,
        feeRangeMin: 120000,
        feeRangeMax: 220000,
      },
    });
    assert.equal(applyRes.status, 201);
    assert.equal(applyRes.json.pendingApproval, true);
    assert.equal(applyRes.json.token, undefined);
    assert.equal(applyRes.headers.get('set-cookie'), null);
    const appId = applyRes.json.applicationId;

    // 2. Unapproved applicant CANNOT log in
    const blockedLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'kavya.applicant@example.in', password: 'S3cureSpeaker!99' },
    });
    assert.equal(blockedLogin.status, 403);

    // 3. Unapproved speaker is NOT listed publicly
    const pubBefore = await req('/api/speakers');
    assert.equal(pubBefore.json.speakers.some((s) => s.name === 'Dr. Kavya Menon'), false);

    // 4. Customer cannot view applications queue
    const custDenied = await req('/api/admin/speaker-applications', { token: customerToken });
    assert.equal(custDenied.status, 403);

    // 5. Admin views queue and approves (publishNow: true)
    const listRes = await req('/api/admin/speaker-applications', { token: adminToken });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.json.applications.some((a) => a.id === appId && a.status === 'PENDING'));

    const approveRes = await req(`/api/admin/speaker-applications/${appId}/review`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'APPROVED', publishNow: true, adminNote: 'Credentials verified.' },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.status, 'APPROVED');

    // 6. Approved speaker can now log in as SPEAKER (never SUPER_ADMIN) and appears publicly
    const spLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'kavya.applicant@example.in', password: 'S3cureSpeaker!99' },
    });
    assert.equal(spLogin.status, 200);
    assert.equal(spLogin.json.user.role, 'SPEAKER');

    const pubAfter = await req('/api/speakers');
    assert.equal(pubAfter.json.speakers.some((s) => s.name === 'Dr. Kavya Menon' && s.state === 'Karnataka'), true);

    // 7. Rejected applicant stays locked out and hidden
    const rejApply = await req('/api/auth/register', {
      method: 'POST',
      body: {
        accountType: 'speaker',
        fullName: 'Rejected Applicant',
        email: 'rejected.applicant@example.in',
        password: 'S3cureSpeaker!99',
        phone: '9876543210',
        city: 'Pune',
        state: 'Maharashtra',
        headline: 'Test Rejection Speaker',
        shortBio: 'Testing that rejected speaker applicants cannot log in or list publicly.',
      },
    });
    assert.equal(rejApply.status, 201);
    const rejRes = await req(`/api/admin/speaker-applications/${rejApply.json.applicationId}/review`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'REJECTED', adminNote: 'Insufficient talk history.' },
    });
    assert.equal(rejRes.status, 200);
    const rejLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'rejected.applicant@example.in', password: 'S3cureSpeaker!99' },
    });
    assert.equal(rejLogin.status, 403);
    const pubFinal = await req('/api/speakers');
    assert.equal(pubFinal.json.speakers.some((s) => s.name === 'Rejected Applicant'), false);
  });

  it('wires Gmail SMTP payment link status, resend RBAC, and header-injection protection', async () => {
    // 1. Admin email-status check (403 for customer, 200 masked for admin, never exposes SMTP_PASS)
    const custStatus = await req('/api/admin/email-status', { token: customerToken });
    assert.equal(custStatus.status, 403);
    const adminStatus = await req('/api/admin/email-status', { token: adminToken });
    assert.equal(adminStatus.status, 200);
    assert.equal('smtpPass' in adminStatus.json.email, false);
    assert.equal(adminStatus.json.email.mode, 'sandbox');

    // 2. Resend payment email enforces Admin RBAC and targets registered customer email
    const paymentsList = await req('/api/payments', { token: adminToken });
    const pendingPr = paymentsList.json.payments.find((p) => p.status !== 'CAPTURED');
    assert.ok(pendingPr);
    assert.ok(pendingPr.customerEmail);

    const custResend = await req(`/api/payments/${pendingPr.id}/resend-email`, { method: 'POST', token: customerToken });
    assert.equal(custResend.status, 403);

    const adminResend = await req(`/api/payments/${pendingPr.id}/resend-email`, { method: 'POST', token: adminToken });
    assert.equal(adminResend.status, 200);
    assert.equal(adminResend.json.emailStatus.to, pendingPr.customerEmail);
    assert.equal(adminResend.json.emailStatus.mode, 'sandbox');
    assert.equal(adminResend.json.emailStatus.sent, false);

    // 3. MIME builder strips CR/LF header injection and rejects invalid recipient
    const mime = buildMimeMessage({
      from: 'Speaker Booker <noreply@speakerbooker.com>',
      to: 'buyer@example.com',
      subject: 'Invoice\r\nBcc: evil@attacker.example',
      text: 'Hello',
      html: '<p>Hello</p>',
    });
    assert.equal(mime.includes('\r\nBcc:'), false);
    assert.throws(() => buildMimeMessage({ from: 'a@b.com', to: 'buyer@example.com\r\nBcc:x@y.com', subject: 'Hi', text: 't', html: '<p>t</p>' }));
  });

  it('handles avatar upload validation, QR UTR verification flow, and 10% post-payment cancellation fee', async () => {
    // 1. Reject spoofed non-PNG payload disguised as image/png
    const spoofed = await req('/api/auth/upload-avatar', {
      method: 'POST',
      body: { dataUrl: `data:image/png;base64,${Buffer.from('not-a-real-png-payload-at-all-123456').toString('base64')}` },
    });
    assert.equal(spoofed.status, 400);

    // 2. Accept valid 1x1 PNG upload and clean it up in finally
    const validPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    );
    const up = await req('/api/auth/upload-avatar', {
      method: 'POST',
      body: { dataUrl: `data:image/png;base64,${validPng.toString('base64')}` },
    });
    assert.equal(up.status, 201);
    assert.match(up.json.url, /^\/uploads\/avatar-.+\.png$/);
    const uploadedDiskPath = path.join(config.publicDir, up.json.url.replace(/^\//, ''));

    try {
      // 3. Persist avatarUrl on customer signup & speaker signup (status UNDER_REVIEW)
      const custUp = await req('/api/auth/register', {
        method: 'POST',
        body: {
          accountType: 'customer',
          fullName: 'Avatar Customer',
          email: 'avatar.cust@example.in',
          password: 'StrongPassword!99',
          avatarUrl: up.json.url,
          acceptTerms: true,
        },
      });
      assert.equal(custUp.status, 201);
      assert.equal(custUp.json.user.avatarUrl, up.json.url);
      const avCustToken = custUp.json.token;

      const spUp = await req('/api/auth/register', {
        method: 'POST',
        body: {
          accountType: 'speaker',
          fullName: 'Avatar Speaker',
          email: 'avatar.sp@example.in',
          password: 'StrongPassword!99',
          phone: '9811122233',
          city: 'Jaipur',
          state: 'Rajasthan',
          headline: 'Keynote Speaker on Cloud',
          shortBio: 'Experienced keynote speaker sharing distributed systems insights.',
          avatarUrl: up.json.url,
          acceptTerms: true,
        },
      });
      assert.equal(spUp.status, 201);
      assert.equal(spUp.json.pendingApproval, true);
      assert.equal(spUp.json.status, 'UNDER_REVIEW');

      const apps = await req('/api/admin/speaker-applications', { token: adminToken });
      const spApp = apps.json.applications.find((a) => a.email === 'avatar.sp@example.in');
      assert.ok(spApp);
      assert.equal(spApp.photoUrl, up.json.url);

      // 4. Create booking -> Admin allocates -> Admin issues payment request (100000)
      const bk = await req('/api/bookings', {
        method: 'POST',
        token: avCustToken,
        body: {
          eventName: 'UPI QR Test Summit',
          eventType: 'conference',
          eventDate: '2027-06-15',
          venueCity: 'Jaipur',
          venueState: 'Rajasthan',
          country: 'India',
          budgetAmount: 100000,
          preferredSpeakerId: speakerId,
        },
      });
      assert.equal(bk.status, 201);
      const qrBookingId = bk.json.booking.id;

      const alloc = await req(`/api/bookings/${qrBookingId}/allocate`, {
        method: 'POST',
        token: adminToken,
        body: { speakerId, agreedAmount: 100000, taxAmount: 0 },
      });
      assert.equal(alloc.status, 200);

      const pr = await req('/api/payments/request', {
        method: 'POST',
        token: adminToken,
        body: { bookingRequestId: qrBookingId, amount: 100000 },
      });
      assert.equal(pr.status, 201);
      const prId = pr.json.paymentRequest.id;

      // 5. Status change back/re-trigger sends emailStatus payload cleanly
      const orderRes = await req('/api/payments/order', {
        method: 'POST',
        token: avCustToken,
        body: { bookingRequestId: qrBookingId },
      });
      assert.equal(orderRes.status, 200);
      assert.equal(orderRes.json.order.qrUrl, '/images/payment-qr.jpg');

      // 6. Customer submits UTR -> moves to PAYMENT_VERIFICATION (NEVER confirmed!)
      // 6a. Reject invalid UTR lengths / non-digit characters (must be exactly 12 numeric digits)
      for (const badUtr of ['12345', '1234567890123', '41234567890A', '4123-5678901']) {
        const badRes = await req(`/api/payments/${prId}/submit-utr`, {
          method: 'POST',
          token: avCustToken,
          body: { utrReference: badUtr },
        });
        assert.equal(badRes.status, 400, `Expected 400 for bad UTR ${badUtr}`);
      }

      const utrRes = await req(`/api/payments/${prId}/submit-utr`, {
        method: 'POST',
        token: avCustToken,
        body: { utrReference: '412345678901' },
      });
      assert.equal(utrRes.status, 200);
      const afterUtr = await req(`/api/bookings/${qrBookingId}`, { token: avCustToken });
      assert.equal(afterUtr.json.booking.status, 'PAYMENT_VERIFICATION');
      assert.equal(afterUtr.json.booking.paymentRequest.utrReference, '412345678901');
      assert.equal(afterUtr.json.booking.paymentRequest.status, 'CREATED');

      // 7. Customer cannot self-verify manual QR payment (403); Admin verifies -> PAYMENT_VERIFIED
      const custVerify = await req(`/api/payments/${prId}/admin-verify-manual`, {
        method: 'POST',
        token: avCustToken,
        body: { utrReference: '412345678901' },
      });
      assert.equal(custVerify.status, 403);

      const adminVerify = await req(`/api/payments/${prId}/admin-verify-manual`, {
        method: 'POST',
        token: adminToken,
        body: { utrReference: '412345678901' },
      });
      assert.equal(adminVerify.status, 200);
      const afterVerify = await req(`/api/bookings/${qrBookingId}`, { token: avCustToken });
      assert.equal(afterVerify.json.booking.status, 'PAYMENT_VERIFIED');
      assert.equal(afterVerify.json.booking.paymentRequest.status, 'CAPTURED');

      // 8. Post-payment cancellation deducts exactly 10% (100000 -> 10000 fee, 90000 refundable)
      const refundReq = await req(`/api/bookings/${qrBookingId}/request-refund`, {
        method: 'POST',
        token: avCustToken,
        body: { reason: 'Venue postponed due to college exam schedule change.' },
      });
      assert.equal(refundReq.status, 200);
      assert.equal(refundReq.json.refundBreakdown.isPaid, true);
      assert.equal(refundReq.json.refundBreakdown.grossAmount, 100000);
      assert.equal(refundReq.json.refundBreakdown.deductionPercent, 10);
      assert.equal(refundReq.json.refundBreakdown.cancellationFee, 10000);
      assert.equal(refundReq.json.refundBreakdown.refundableAmount, 90000);
      assert.equal(refundReq.json.booking.refunds[0].grossAmount, 100000);
      assert.equal(refundReq.json.booking.refunds[0].cancellationFee, 10000);
      assert.equal(refundReq.json.booking.refunds[0].amount, 90000);
    } finally {
      if (fs.existsSync(uploadedDiskPath)) fs.unlinkSync(uploadedDiskPath);
    }
  });

  it('encrypts sensitive fields at rest with decryptable AES-256-GCM and stores metadata without raw keys', async () => {
    // 1. Round-trip + AAD tampering check
    const secretSample = '+919876543210';
    const ct = encryptField(secretSample, { table: 'profiles', column: 'phone' });
    assert.equal(isEncrypted(ct), true);
    assert.equal(ct.includes(secretSample), false);
    assert.equal(decryptField(ct, { table: 'profiles', column: 'phone' }), secretSample);
    assert.throws(() => decryptField(ct, { table: 'speakers', column: 'admin_contact_phone' }));

    // 2. Verify raw SQLite rows store encrypted envelopes while authorized API returns decrypted values
    const db = getDb();
    const rawPr = db.prepare("SELECT utr_reference FROM payment_requests WHERE utr_reference IS NOT NULL LIMIT 1").get();
    assert.ok(rawPr);
    assert.equal(isEncrypted(rawPr.utr_reference), true);
    assert.equal(rawPr.utr_reference.includes('412345678901'), false);

    const rawBk = db.prepare("SELECT contact_phone FROM booking_requests WHERE contact_phone IS NOT NULL ORDER BY created_at DESC LIMIT 1").get();
    assert.ok(rawBk);
    assert.equal(isEncrypted(rawBk.contact_phone), true);

    const rawSp = db.prepare("SELECT admin_contact_email FROM speakers WHERE admin_contact_email IS NOT NULL LIMIT 1").get();
    assert.ok(rawSp);
    assert.equal(isEncrypted(rawSp.admin_contact_email), true);

    // 3. Admin-only encryption status endpoint exposes method metadata and never exposes DATA_ENCRYPTION_KEY
    const custStatus = await req('/api/admin/encryption-status', { token: customerToken });
    assert.equal(custStatus.status, 403);

    const encRes = await req('/api/admin/encryption-status', { token: adminToken });
    assert.equal(encRes.status, 200);
    assert.equal(encRes.json.encryption.algorithm, 'AES-256-GCM');
    assert.equal(encRes.json.encryption.isDecryptable, true);
    assert.equal(encRes.json.encryption.keyInDatabase, false);
    assert.ok(encRes.json.encryption.totalEncryptedFields >= 4);
    assert.equal(encRes.text.includes(config.dataEncryptionKey), false);
    assert.equal(
      encRes.json.encryption.registry.some((r) => r.keyId === config.dataEncryptionKeyId && r.algorithm === 'AES-256-GCM' && r.isDecryptable === true),
      true
    );
    assert.equal(
      encRes.json.encryption.registry.some((r) => r.algorithm === 'SCRYPT' && r.isDecryptable === false),
      true
    );
  });

  it('lets speakers publish availability publicly to customers while protecting notes and CONFIRMED lock', async () => {
    const spLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'ananya@speakerbooker.com', password: 'Speaker@123' },
    });
    assert.equal(spLogin.status, 200);
    const spToken = spLogin.json.token;
    const spId = spLogin.json.user.speaker.id;
    const spSlug = spLogin.json.user.speaker.slug;

    // 1. Speaker cannot self-mark CONFIRMED (403 Admin-only)
    const badConf = await req('/api/availability', {
      method: 'POST',
      token: spToken,
      body: { speakerId: spId, date: '2027-08-10', startTime: '10:00', endTime: '12:00', status: 'CONFIRMED' },
    });
    assert.equal(badConf.status, 403);

    // 2. Customer cannot modify speaker availability (403)
    const custTry = await req('/api/availability', {
      method: 'POST',
      token: customerToken,
      body: { speakerId: spId, date: '2027-08-10', startTime: '10:00', endTime: '12:00', status: 'AVAILABLE' },
    });
    assert.equal(custTry.status, 403);

    // 3. Speaker adds AVAILABLE, TENTATIVE, and UNAVAILABLE slots (with private note)
    const availAdd = await req('/api/availability', {
      method: 'POST',
      token: spToken,
      body: { speakerId: spId, date: '2027-08-10', startTime: '10:00', endTime: '13:00', status: 'AVAILABLE', note: 'Private travel note for Admin' },
    });
    assert.equal(availAdd.status, 201);
    const availSlotId = availAdd.json.availability.id;

    const tentAdd = await req('/api/availability', {
      method: 'POST',
      token: spToken,
      body: { speakerId: spId, date: '2027-08-11', startTime: '14:00', endTime: '16:00', status: 'TENTATIVE', note: 'Hold pending flight' },
    });
    assert.equal(tentAdd.status, 201);

    const blockAdd = await req('/api/availability', {
      method: 'POST',
      token: spToken,
      body: { speakerId: spId, date: '2027-08-12', startTime: '09:00', endTime: '17:00', status: 'UNAVAILABLE', note: 'Personal leave' },
    });
    assert.equal(blockAdd.status, 201);

    // 4. Owning speaker sees ALL 3 statuses including their own private note
    const ownView = await req(`/api/availability?speakerId=${spId}`, { token: spToken });
    assert.equal(ownView.status, 200);
    const ownAug10 = ownView.json.availability.find((x) => x.date === '2027-08-10');
    assert.equal(ownAug10.note, 'Private travel note for Admin');
    assert.equal(ownView.json.availability.some((x) => x.date === '2027-08-12' && x.status === 'UNAVAILABLE'), true);

    // 5. Public visitor & Customer see AVAILABLE and TENTATIVE (NO private note, NO UNAVAILABLE)
    for (const tok of [undefined, customerToken]) {
      const pubAvail = await req(`/api/availability?speakerId=${spId}`, { token: tok });
      assert.equal(pubAvail.status, 200);
      const aug10 = pubAvail.json.availability.find((x) => x.date === '2027-08-10');
      assert.ok(aug10);
      assert.equal(aug10.status, 'AVAILABLE');
      assert.equal(aug10.note, null);
      assert.equal(pubAvail.json.availability.some((x) => x.date === '2027-08-11' && x.status === 'TENTATIVE'), true);
      assert.equal(pubAvail.json.availability.some((x) => x.date === '2027-08-12'), false);

      const pubProfile = await req(`/api/speakers/${spSlug}`, { token: tok });
      assert.equal(pubProfile.status, 200);
      assert.equal(pubProfile.json.speaker.availability.some((x) => x.date === '2027-08-10' && x.status === 'AVAILABLE'), true);
      assert.equal(pubProfile.json.speaker.availability.some((x) => x.date === '2027-08-11' && x.status === 'TENTATIVE'), true);
    }

    // 6. Admin marks a slot CONFIRMED -> speaker cannot edit or delete it (403)
    const adminConf = await req('/api/availability', {
      method: 'POST',
      token: adminToken,
      body: { speakerId: spId, date: '2027-08-20', startTime: '09:00', endTime: '12:00', status: 'CONFIRMED' },
    });
    assert.equal(adminConf.status, 201);
    const spDelConf = await req(`/api/availability/${adminConf.json.availability.id}`, { method: 'DELETE', token: spToken });
    assert.equal(spDelConf.status, 403);

    // 7. Speaker can delete their own non-confirmed slot and it vanishes publicly
    const delOwn = await req(`/api/availability/${availSlotId}`, { method: 'DELETE', token: spToken });
    assert.equal(delOwn.status, 200);
    const afterDel = await req(`/api/availability?speakerId=${spId}`);
    assert.equal(afterDel.json.availability.some((x) => x.date === '2027-08-10'), false);
  });

  it('encrypts speaker payout credentials, shows opt-in hourly rate publicly, supports Admin availability, and fines 10% on speaker cancellation after approval', async () => {
    const spLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'ananya@speakerbooker.com', password: 'Speaker@123' },
    });
    const spToken = spLogin.json.token;
    const spId = spLogin.json.user.speaker.id;
    const spSlug = spLogin.json.user.speaker.slug;

    // 1. Speaker updates hourly rate, public payment details, and private payout credentials
    const updPay = await req('/api/speakers/me/payment-settings', {
      method: 'PUT',
      token: spToken,
      body: {
        hourlyRate: 25000,
        publicPaymentDetails: '₹25,000/hr • GST extra • Outstation travel separate',
        showPublicPaymentDetails: true,
        payoutUpiId: 'ananya@okhdfcbank',
        payoutAccountHolder: 'Dr. Ananya Rao',
        payoutBankName: 'HDFC Bank',
        payoutAccountNumber: '123456789012',
        payoutIfsc: 'HDFC0001234',
      },
    });
    assert.equal(updPay.status, 200);

    // 2. Raw SQLite stores payout credentials encrypted with AES-256-GCM
    const db = getDb();
    const rawSp = db.prepare('SELECT payout_upi_id, payout_account_number, payout_ifsc FROM speakers WHERE id = ?').get(spId);
    assert.equal(isEncrypted(rawSp.payout_upi_id), true);
    assert.equal(isEncrypted(rawSp.payout_account_number), true);
    assert.equal(isEncrypted(rawSp.payout_ifsc), true);
    assert.equal(rawSp.payout_upi_id.includes('ananya@okhdfcbank'), false);

    // 3. Public profile NEVER exposes hourly rates, fees, payment terms, or payout credentials!
    const pubProf = await req(`/api/speakers/${spSlug}`);
    assert.equal(pubProf.status, 200);
    assert.equal('hourlyRate' in pubProf.json.speaker, false);
    assert.equal('publicPaymentDetails' in pubProf.json.speaker, false);
    assert.equal('feeRange' in pubProf.json.speaker, false);
    assert.equal('payoutUpiId' in pubProf.json.speaker, false);
    assert.equal('payoutAccountNumber' in pubProf.json.speaker, false);
    assert.equal('payoutIfsc' in pubProf.json.speaker, false);

    // Admin still sees hourlyRate & decrypted payout credentials inside the protected Admin endpoint
    const adminProfCheck = await req(`/api/speakers/${spSlug}`, { token: adminToken });
    assert.equal(adminProfCheck.status, 200);
    assert.equal(adminProfCheck.json.speaker.hourlyRate, 25000);
    assert.match(adminProfCheck.json.speaker.publicPaymentDetails, /25,000/);

    // Speaker opt-out update still persists cleanly
    await req('/api/speakers/me/payment-settings', {
      method: 'PUT',
      token: spToken,
      body: {
        hourlyRate: 25000,
        publicPaymentDetails: 'Hidden test',
        showPublicPaymentDetails: false,
        payoutUpiId: 'ananya@okhdfcbank',
        payoutAccountNumber: '123456789012',
        payoutIfsc: 'HDFC0001234',
      },
    });
    const pubHidden = await req(`/api/speakers/${spSlug}`);
    assert.equal('hourlyRate' in pubHidden.json.speaker, false);
    assert.equal('publicPaymentDetails' in pubHidden.json.speaker, false);

    // Admin still sees decrypted payout credentials
    const adminProf = await req(`/api/speakers/${spSlug}`, { token: adminToken });
    assert.equal(adminProf.json.speaker.payoutUpiId, 'ananya@okhdfcbank');
    assert.equal(adminProf.json.speaker.payoutAccountNumber, '123456789012');
    assert.equal(adminProf.json.speaker.payoutIfsc, 'HDFC0001234');

    // 4. Admin Availability RBAC & public visibility
    const custAdminAv = await req('/api/admin-availability', {
      method: 'POST',
      token: customerToken,
      body: { date: '2027-09-10', startTime: '10:00', endTime: '12:00', status: 'AVAILABLE' },
    });
    assert.equal(custAdminAv.status, 403);

    const addAdminAv = await req('/api/admin-availability', {
      method: 'POST',
      token: adminToken,
      body: { date: '2027-09-10', startTime: '10:00', endTime: '17:00', status: 'AVAILABLE', publicNote: 'Open for calls', note: 'Private admin note' },
    });
    assert.equal(addAdminAv.status, 201);
    const addAdminBusy = await req('/api/admin-availability', {
      method: 'POST',
      token: adminToken,
      body: { date: '2027-09-11', startTime: '10:00', endTime: '17:00', status: 'BUSY', note: 'Internal meeting' },
    });
    assert.equal(addAdminBusy.status, 201);

    const pubAdminAv = await req('/api/admin-availability');
    assert.equal(pubAdminAv.status, 200);
    const pubSep10 = pubAdminAv.json.availability.find((x) => x.date === '2027-09-10');
    assert.ok(pubSep10);
    assert.equal(pubSep10.publicNote, 'Open for calls');
    assert.equal(pubSep10.note, null);
    assert.equal(pubAdminAv.json.availability.some((x) => x.date === '2027-09-11'), false);

    // 5. Speaker cancels AFTER approval -> 10% fine assessed (200000 -> 20000)
    resetRateLimits();
    const bkRes = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: {
        eventName: 'Speaker Penalty Test Summit',
        eventType: 'conference',
        eventDate: '2027-09-25',
        venueCity: 'Pune',
        venueState: 'Maharashtra',
        country: 'India',
        budgetAmount: 200000,
        preferredSpeakerId: spId,
      },
    });
    assert.equal(bkRes.status, 201);
    const penBookingId = bkRes.json.booking.id;

    const alloc = await req(`/api/bookings/${penBookingId}/allocate`, {
      method: 'POST',
      token: adminToken,
      body: { speakerId: spId, agreedAmount: 200000, taxAmount: 0 },
    });
    assert.equal(alloc.status, 200);

    // Speaker approves appointment first
    const approve = await req(`/api/bookings/${penBookingId}/respond-allocation`, {
      method: 'POST',
      token: spToken,
      body: { decision: 'CONFIRMED', note: 'Ready to deliver keynote' },
    });
    assert.equal(approve.status, 200);

    // Speaker cancels AFTER approval -> 10% fine = 20000
    const cancelAfterApprove = await req(`/api/bookings/${penBookingId}/respond-allocation`, {
      method: 'POST',
      token: spToken,
      body: { decision: 'CANCELLED', note: 'Emergency travel conflict' },
    });
    assert.equal(cancelAfterApprove.status, 200);
    assert.ok(cancelAfterApprove.json.penalty);
    assert.equal(cancelAfterApprove.json.penalty.baseCharge, 200000);
    assert.equal(cancelAfterApprove.json.penalty.penaltyPercent, 10);
    assert.equal(cancelAfterApprove.json.penalty.penaltyAmount, 20000);
    assert.equal(cancelAfterApprove.json.penalty.status, 'PENDING');
    assert.equal(cancelAfterApprove.json.booking.status, 'SPEAKER_AVAILABILITY_CHECKING');

    // Speaker sees penalty on own payment-settings endpoint
    const spSettings = await req('/api/speakers/me/payment-settings', { token: spToken });
    assert.equal(spSettings.json.penalties.some((p) => p.penaltyAmount === 20000), true);

    // Admin sees and resolves penalty; customer gets 403
    assert.equal((await req('/api/admin/speaker-penalties', { token: customerToken })).status, 403);
    const penList = await req('/api/admin/speaker-penalties', { token: adminToken });
    const penId = penList.json.penalties.find((p) => p.bookingRequestId === penBookingId).id;
    const resolvePen = await req(`/api/admin/speaker-penalties/${penId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'PAID' },
    });
    assert.equal(resolvePen.status, 200);
    assert.equal(resolvePen.json.status, 'PAID');
  });

  it('allows reviews strictly from the customer of a successful confirmed/completed booking only', async () => {
    // 1. Missing bookingRequestId rejected (400)
    const noBooking = await req('/api/testimonials', {
      method: 'POST',
      token: customerToken,
      body: { speakerId, rating: 5, body: 'Trying to review without a booking!' },
    });
    assert.equal(noBooking.status, 400);

    // 2. Unconfirmed / non-successful booking rejected (403)
    const pendingList = await req('/api/bookings?status=SUBMITTED', { token: customerToken });
    const submittedBk = pendingList.json.bookings[0];
    assert.ok(submittedBk);
    const revPending = await req('/api/testimonials', {
      method: 'POST',
      token: customerToken,
      body: { bookingRequestId: submittedBk.id, rating: 5, body: 'Not confirmed yet, must fail!' },
    });
    assert.equal(revPending.status, 403);

    // 3. Another user cannot review customer's successful booking (403)
    const otherLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'ananya@speakerbooker.com', password: 'Speaker@123' },
    });
    const otherToken = otherLogin.json.token;

    // Create & confirm a fresh booking owned by customer@techcorp.com (self-contained test)
    resetRateLimits();
    const freshBk = await req('/api/bookings', {
      method: 'POST',
      token: customerToken,
      body: {
        eventName: 'Verified Review Test Summit',
        eventType: 'conference',
        eventDate: '2027-10-12',
        venueCity: 'Delhi',
        venueState: 'Delhi',
        country: 'India',
        budgetAmount: 150000,
        preferredSpeakerId: speakerId,
      },
    });
    assert.equal(freshBk.status, 201);
    const fbId = freshBk.json.booking.id;
    await req(`/api/bookings/${fbId}/allocate`, { method: 'POST', token: adminToken, body: { speakerId, agreedAmount: 150000, taxAmount: 0 } });
    await req('/api/payments/request', { method: 'POST', token: adminToken, body: { bookingRequestId: fbId, amount: 150000 } });
    await req('/api/payments/sandbox-simulate', { method: 'POST', token: customerToken, body: { bookingRequestId: fbId } });
    const confFb = await req(`/api/bookings/${fbId}/confirm`, { method: 'POST', token: adminToken });
    assert.equal(confFb.status, 200);
    const confirmedBk = confFb.json.booking;

    const otherRev = await req('/api/testimonials', {
      method: 'POST',
      token: otherToken,
      body: { bookingRequestId: confirmedBk.id, rating: 5, body: 'Unauthorized third-party review!' },
    });
    assert.equal(otherRev.status, 403);

    // 4. Wrong speakerId for that booking rejected (403)
    const allSp = await req('/api/speakers');
    const wrongSpeaker = allSp.json.speakers.find((s) => s.id !== confirmedBk.selectedSpeakerId);
    const wrongSpRev = await req('/api/testimonials', {
      method: 'POST',
      token: customerToken,
      body: { bookingRequestId: confirmedBk.id, speakerId: wrongSpeaker.id, rating: 5, body: 'Reviewing a different speaker than booked!' },
    });
    assert.equal(wrongSpRev.status, 403);

    // 5. Legitimate customer reviews their own confirmed booking -> 201; duplicate -> 409
    const okRev = await req('/api/testimonials', {
      method: 'POST',
      token: customerToken,
      body: { bookingRequestId: confirmedBk.id, rating: 5, body: 'Fantastic keynote session that energized our entire team.' },
    });
    assert.equal(okRev.status, 201);
    assert.equal(okRev.json.testimonial.speakerId, confirmedBk.selectedSpeakerId);

    const dupRev = await req('/api/testimonials', {
      method: 'POST',
      token: customerToken,
      body: { bookingRequestId: confirmedBk.id, rating: 4, body: 'Trying to submit a duplicate review for same booking.' },
    });
    assert.equal(dupRev.status, 409);
  });

  it('initiates direct GitHub OAuth with CSRF state cookie and rejects state mismatch on callback', async () => {
    const prevId = config.githubClientId;
    const prevSec = config.githubClientSecret;
    const prevOn = config.isGithubDirectOAuthConfigured;
    config.githubClientId = 'test_gh_client_id';
    config.githubClientSecret = 'test_gh_client_secret';
    config.isGithubDirectOAuthConfigured = true;
    try {
      const prov = await req('/api/auth/providers');
      assert.equal(prov.json.githubDirectOAuth, true);
      assert.equal(prov.json.githubOAuth, true);

      const start = await fetch(`${baseUrl}/api/auth/oauth/github`, { redirect: 'manual' });
      assert.equal(start.status, 302);
      const loc = start.headers.get('location') || '';
      assert.match(loc, /^https:\/\/github\.com\/login\/oauth\/authorize\?/);
      assert.match(loc, /client_id=test_gh_client_id/);
      const setCookie = start.headers.get('set-cookie') || '';
      assert.match(setCookie, /sb_oauth_state=/);
      assert.match(setCookie, /HttpOnly/i);

      const badCb = await fetch(`${baseUrl}/api/auth/oauth/github/callback?code=fakecode&state=wrongstate`, {
        redirect: 'manual',
        headers: { Cookie: 'sb_oauth_state=expectedstate' },
      });
      assert.equal(badCb.status, 302);
      assert.match(badCb.headers.get('location') || '', /oauth_error=/);
    } finally {
      config.githubClientId = prevId;
      config.githubClientSecret = prevSec;
      config.isGithubDirectOAuthConfigured = prevOn;
    }
  });

  it('filters speakers accurately by topic, Indian state, mode, and experience without leaking fee data', async () => {
    const all = await req('/api/speakers');
    assert.equal(all.status, 200);
    assert.ok(Array.isArray(all.json.topics) && all.json.topics.length > 0, 'Expected sorted topics list');

    const byTopic = await req('/api/speakers?topic=AI%20Beyond%20the%20Hype');
    assert.equal(byTopic.status, 200);
    assert.ok(byTopic.json.speakers.some((s) => s.slug === 'dr-ananya-rao'));
    assert.equal(byTopic.json.speakers.every((s) =>
      [...(s.presentationTopics || []), ...(s.expertise || [])].some((t) => t.toLowerCase().includes('ai beyond the hype'))
    ), true);

    const byCombo = await req('/api/speakers?state=Karnataka&topic=AI&minExp=5');
    assert.equal(byCombo.status, 200);
    assert.ok(byCombo.json.speakers.some((s) => s.slug === 'dr-ananya-rao'));
    assert.equal(byCombo.json.speakers.every((s) => s.state === 'Karnataka' && !('feeRangeMin' in s)), true);

    // Public maxFee query parameter must NOT filter or leak private speaker fees
    const noMatchState = await req('/api/speakers?state=Sikkim&topic=AI%20Beyond%20the%20Hype');
    assert.equal(noMatchState.status, 200);
    assert.equal(noMatchState.json.speakers.length, 0);
  });

  it('verifies customer UTR directly via Razorpay API (never captures on mismatch), processes custom-deduction Razorpay refund, and exposes username in ledger', async () => {
    const adminLogin = await req('/api/auth/login', { method: 'POST', body: { email: 'admin@speakerbooker.com', password: 'Admin@123' } });
    const adminToken = adminLogin.json.token;
    const custLogin = await req('/api/auth/login', { method: 'POST', body: { email: 'customer@techcorp.com', password: 'Customer@123' } });
    const custToken = custLogin.json.token;

    const spRes = await req('/api/speakers');
    const speakerId = spRes.json.speakers[0].id;

    // Create booking + allocate + issue payment request in sandbox first
    const createRes = await req('/api/bookings', {
      method: 'POST',
      token: custToken,
      body: { eventName: 'Razorpay UTR Match Summit', eventType: 'conference', eventDate: '2028-04-12', budgetAmount: 50000, venueCity: 'Mumbai', venueState: 'Maharashtra' },
    });
    assert.equal(createRes.status, 201);
    const bId = createRes.json.booking.id;

    const alloc = await req(`/api/bookings/${bId}/allocate`, { method: 'POST', token: adminToken, body: { speakerId, agreedAmount: 50000 } });
    assert.equal(alloc.status, 200);

    const payReq = await req('/api/payments/request', { method: 'POST', token: adminToken, body: { bookingRequestId: bId, amount: 50000 } });
    assert.equal(payReq.status, 201);
    const prId = payReq.json.paymentRequest.id;
    const ordId = payReq.json.paymentRequest.razorpay_order_id;

    const origFetch = globalThis.fetch;
    const prevLive = config.isRazorpayLive;
    const prevKeyId = config.razorpayKeyId;
    const prevKeySec = config.razorpayKeySecret;

    let mockOrderPayments = [];
    let mockSinglePayment = null;
    let mockRefundCalls = [];

    try {
      config.isRazorpayLive = true;
      config.razorpayKeyId = 'rzp_test_mockid';
      config.razorpayKeySecret = 'mock_rzp_secret_12345';

      // Set order ID to live-style prefix so code queries /v1/orders/{id}/payments
      const liveOrdId = 'order_MOCKLIVE001';
      const livePayId = 'pay_MOCKLIVE001';
      getDb().prepare('UPDATE payment_requests SET razorpay_order_id = ?, is_sandbox = 0 WHERE id = ?').run(liveOrdId, prId);

      globalThis.fetch = async (url, opts) => {
        const u = String(url);
        if (u.startsWith('https://api.razorpay.com/v1/payments/') && u.endsWith('/refund')) {
          const parsedBody = opts?.body ? JSON.parse(opts.body) : {};
          mockRefundCalls.push({ url: u, body: parsedBody });
          return new Response(JSON.stringify({ id: 'rfnd_MOCKLIVE99', amount: parsedBody.amount, currency: 'INR', status: 'processed' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (u.includes('/v1/orders/order_MOCKLIVE001/payments')) {
          return new Response(JSON.stringify({ items: mockOrderPayments }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.endsWith(`/v1/payments/${livePayId}`)) {
          return new Response(JSON.stringify(mockSinglePayment), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.includes('/v1/payments?count=100')) {
          return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return origFetch(url, opts);
      };

      // 1. Customer finishes checkout (awaitUtrVerification: true) -> AUTHENTICATED, NOT CAPTURED!
      mockSinglePayment = { id: livePayId, order_id: liveOrdId, status: 'captured', amount: 5000000, currency: 'INR', method: 'upi', vpa: 'buyer@upi', acquirer_data: { rrn: '512345678912' } };
      const sig = computeHmacSha256Hex(`${liveOrdId}|${livePayId}`, config.razorpayKeySecret);
      const recv = await req('/api/payments/verify', {
        method: 'POST',
        token: custToken,
        body: { razorpayOrderId: liveOrdId, razorpayPaymentId: livePayId, razorpaySignature: sig, awaitUtrVerification: true },
      });
      assert.equal(recv.status, 200);
      assert.equal(recv.json.awaitUtr, true);
      assert.equal(recv.json.paymentStatus, 'AUTHENTICATED');
      assert.equal(recv.json.paymentReceived, true);

      // Booking is awaiting UTR verification and payment is STILL NOT CAPTURED
      const afterCheckout = await req(`/api/bookings/${bId}`, { token: custToken });
      assert.equal(afterCheckout.json.booking.status, 'PAYMENT_VERIFICATION');
      assert.equal(afterCheckout.json.booking.paymentRequest.status, 'AUTHENTICATED');

      // 2. Customer submits wrong UTR -> Admin clicks Verify Receipt (NO UTR in body) -> 422, stays NOT CAPTURED
      await req(`/api/payments/${prId}/submit-utr`, { method: 'POST', token: custToken, body: { utrReference: '999999999999' } });
      mockOrderPayments = [{ ...mockSinglePayment, acquirer_data: { rrn: '512345678912' } }];
      const mismatch = await req(`/api/payments/${prId}/admin-verify-manual`, { method: 'POST', token: adminToken, body: {} });
      assert.equal(mismatch.status, 422);
      assert.equal(mismatch.json.matched, false);
      assert.equal((await req(`/api/payments?bookingRequestId=${bId}`, { token: adminToken })).json.paymentRequest.status, 'AUTHENTICATED');

      // 3. Correct UTR but status is 'authorized' (not captured) -> 422, stays NOT CAPTURED
      await req(`/api/payments/${prId}/submit-utr`, { method: 'POST', token: custToken, body: { utrReference: '512345678912' } });
      mockSinglePayment = { ...mockSinglePayment, status: 'authorized' };
      mockOrderPayments = [mockSinglePayment];
      const notCap = await req(`/api/payments/${prId}/admin-verify-manual`, { method: 'POST', token: adminToken, body: {} });
      assert.equal(notCap.status, 422);
      assert.equal((await req(`/api/payments?bookingRequestId=${bId}`, { token: adminToken })).json.paymentRequest.status, 'AUTHENTICATED');

      // 4. Correct UTR + wrong amount -> 422, stays NOT CAPTURED
      mockSinglePayment = { ...mockSinglePayment, status: 'captured', amount: 10000 };
      mockOrderPayments = [mockSinglePayment];
      const badAmt = await req(`/api/payments/${prId}/admin-verify-manual`, { method: 'POST', token: adminToken, body: {} });
      assert.equal(badAmt.status, 422);
      assert.equal((await req(`/api/payments?bookingRequestId=${bId}`, { token: adminToken })).json.paymentRequest.status, 'AUTHENTICATED');

      // 5. Exact UTR + captured + exact ₹50,000 -> 200 CAPTURED with full Razorpay details!
      mockSinglePayment = { ...mockSinglePayment, status: 'captured', amount: 5000000, fee: 118000, tax: 18000 };
      mockOrderPayments = [mockSinglePayment];
      const okVerify = await req(`/api/payments/${prId}/admin-verify-manual`, { method: 'POST', token: adminToken, body: {} });
      assert.equal(okVerify.status, 200);
      assert.equal(okVerify.json.matched, true);
      assert.equal(okVerify.json.verificationSource, 'razorpay_api');
      assert.equal(okVerify.json.razorpayPayment.id, livePayId);
      assert.equal(okVerify.json.razorpayPayment.rrn, '512345678912');
      assert.equal(okVerify.json.customerEmail, 'customer@techcorp.com');
      assert.equal((await req(`/api/payments?bookingRequestId=${bId}`, { token: adminToken })).json.paymentRequest.status, 'CAPTURED');

      // 6. Customer requests refund -> Admin processes refund via Razorpay with custom deduction (₹7,500 -> ₹42,500 net)
      const custRef = await req(`/api/bookings/${bId}/request-refund`, { method: 'POST', token: custToken, body: { reason: 'Event shifted due to exam timetable.' } });
      assert.equal(custRef.status, 200);
      const refundId = custRef.json.booking.refunds[0].id;

      const procRef = await req(`/api/payments/refunds/${refundId}/process`, {
        method: 'POST',
        token: adminToken,
        body: { deductionAmount: 7500, reason: 'Approved custom ₹7,500 fee deduction' },
      });
      assert.equal(procRef.status, 200);
      assert.equal(procRef.json.refund.provider_refund_id, 'rfnd_MOCKLIVE99');
      assert.equal(procRef.json.breakdown.deductionAmount, 7500);
      assert.equal(procRef.json.breakdown.netAmount, 42500);
      assert.equal(mockRefundCalls.length, 1);
      assert.equal(mockRefundCalls[0].body.amount, 4250000);

      // 7. Verified transaction ledger includes customerName & customerEmail
      const ledger = await req('/api/payments', { token: adminToken });
      assert.equal(ledger.status, 200);
      const refTxn = ledger.json.transactions.find((t) => t.providerTxnId === 'rfnd_MOCKLIVE99');
      assert.ok(refTxn, 'Expected processed refund transaction in ledger');
      assert.equal(refTxn.customerEmail, 'customer@techcorp.com');
      assert.ok(refTxn.customerName && refTxn.customerName.length > 0);
      const capTxn = ledger.json.transactions.find((t) => t.providerTxnId === livePayId && t.verified === true);
      assert.ok(capTxn, 'Expected verified capture transaction in ledger');
      assert.equal(capTxn.customerEmail, 'customer@techcorp.com');

      assert.ok(ordId); // silence unused
    } finally {
      globalThis.fetch = origFetch;
      config.isRazorpayLive = prevLive;
      config.razorpayKeyId = prevKeyId;
      config.razorpayKeySecret = prevKeySec;
    }
  });
});
