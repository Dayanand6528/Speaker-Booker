import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { closeDb } from '../src/db/database.js';
import { resetRateLimits } from '../src/utils/security.js';
import { config } from '../src/config.js';

let server;
let baseUrl;
let tempDir;

// Valid 1x1 PNG for magic-byte upload verification
const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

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
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, text, buf, json, headers: res.headers };
}

before(async () => {
  config.isEmailConfigured = false;
  config.smtpUser = '';
  config.smtpPass = '';
  config.isRazorpayLive = false;
  config.razorpayKeyId = '';
  config.razorpayKeySecret = 'sandbox-razorpay-secret';
  config.disablePgSync = true;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-qw-'));
  config.uploadsDir = path.join(tempDir, 'uploads');
  resetRateLimits();
  server = createServer({ dbPath: path.join(tempDir, 'qw.db'), autoSeed: true, quiet: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('Master Development Prompt — E2E Tests A–E', () => {
  let superToken;
  let daughterToken;
  let rudrakshToken;
  let dayanandToken;
  let custAToken;
  let custBToken;
  let speakerId;
  let qReqId;
  let quotationId;
  let rejectedQtId;
  let bookingId;
  let paymentId;
  let attachmentId;
  let refundId;

  it('Test A — Speaker Discovery: public filters, pagination & ZERO public fees', async () => {
    const res = await req('/api/speakers?page=1&limit=5&sort=experience');
    assert.equal(res.status, 200);
    assert.ok(res.json.speakers.length > 0 && res.json.speakers.length <= 5);
    assert.ok(res.json.pagination.total >= 11);

    for (const sp of res.json.speakers) {
      assert.equal('feeRange' in sp, false, 'Public API leaked feeRange');
      assert.equal('feeRangeMin' in sp, false, 'Public API leaked feeRangeMin');
      assert.equal('feeRangeMax' in sp, false, 'Public API leaked feeRangeMax');
      assert.equal('hourlyRate' in sp, false, 'Public API leaked hourlyRate');
      assert.equal('publicPaymentDetails' in sp, false, 'Public API leaked publicPaymentDetails');
      assert.equal('adminContactEmail' in sp, false, 'Public API leaked adminContactEmail');
      assert.equal('adminPricingNotes' in sp, false, 'Public API leaked adminPricingNotes');
    }

    speakerId = res.json.speakers[0].id;
    const detail = await req(`/api/speakers/${encodeURIComponent(res.json.speakers[0].slug)}`);
    assert.equal(detail.status, 200);
    assert.equal('feeRange' in detail.json.speaker, false);
    assert.equal('hourlyRate' in detail.json.speaker, false);

    // Public contact endpoint works without exposing bank details
    const contact = await req('/api/contact-info');
    assert.equal(contact.status, 200);
    assert.ok(contact.json.contact.customerCareEmail);

    // New public SPA routes load cleanly
    for (const route of ['/about', '/contact', '/speakers', '/request']) {
      const page = await req(route);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
    }
  });

  it('Test B — Quotation Workflow: request -> draft (hidden) -> send -> viewed -> PDF -> reject/accept', async () => {
    superToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'admin@speakerbooker.com', password: 'Admin@123' } })).json.token;
    const regA = await req('/api/auth/register', { method: 'POST', body: { email: 'qbuyer@example.com', password: 'Strong@Buyer1', fullName: 'Buyer One' } });
    custAToken = regA.json.token;
    const regB = await req('/api/auth/register', { method: 'POST', body: { email: 'qother@example.com', password: 'Strong@Buyer2', fullName: 'Buyer Two' } });
    custBToken = regB.json.token;

    // Customer submits quotation request
    const qrRes = await req('/api/quotation-requests', {
      method: 'POST',
      token: custAToken,
      body: {
        customerName: 'Buyer One',
        organizationName: 'Acme Summit India',
        email: 'qbuyer@example.com',
        phone: '9820012345',
        phoneCountry: 'IN',
        speakerId,
        topicRequired: 'Engineering Culture at Scale',
        eventName: 'Leadership Conclave 2027',
        eventType: 'conference',
        eventDate: '2027-09-20',
        eventLocation: 'Mumbai',
        eventState: 'Maharashtra',
        eventMode: 'offline',
        eventDurationMin: 60,
        expectedAudience: 400,
        additionalRequirements: 'Stage mic & Q&A',
        message: 'Looking forward to quotation.',
      },
    });
    assert.equal(qrRes.status, 201);
    assert.match(qrRes.json.quotationRequest.reference, /^QR-\d{4}-/);
    assert.equal(qrRes.json.quotationRequest.status, 'Pending Admin Review');
    qReqId = qrRes.json.quotationRequest.id;

    // Admin creates Draft quotation — must remain PRIVATE until sent!
    const draft = await req('/api/quotations', {
      method: 'POST',
      token: superToken,
      body: {
        quotationRequestId: qReqId,
        speakerFee: 150000,
        travelCharges: 20000,
        accommodationCharges: 10000,
        otherCharges: 0,
        taxPercent: 18,
      },
    });
    assert.equal(draft.status, 201);
    assert.equal(draft.json.quotation.status, 'Draft');
    assert.equal(draft.json.quotation.finalAmount, 212400); // 180k + 18% GST
    quotationId = draft.json.quotation.id;

    // Customer CANNOT see Draft quotation
    const hiddenCheck = await req(`/api/quotations/${quotationId}`, { token: custAToken });
    assert.equal(hiddenCheck.status, 403);
    const listCheck = await req('/api/quotations', { token: custAToken });
    assert.equal(listCheck.json.quotations.length, 0);

    // Admin sends quotation
    const sent = await req(`/api/quotations/${quotationId}/send`, { method: 'POST', token: superToken });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.quotation.status, 'Sent');

    // Customer B cannot read Customer A's quotation (IDOR blocked)
    assert.equal((await req(`/api/quotations/${quotationId}`, { token: custBToken })).status, 403);

    // Customer A opens quotation -> auto transitions Sent -> Viewed
    const viewed = await req(`/api/quotations/${quotationId}`, { token: custAToken });
    assert.equal(viewed.status, 200);
    assert.equal(viewed.json.quotation.status, 'Viewed');

    // Real PDF download works for owner and returns %PDF- header
    const pdfRes = await req(`/api/quotations/${quotationId}/pdf`, { token: custAToken });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.buf.slice(0, 5).toString('ascii'), '%PDF-');

    // Customer B cannot download Customer A's PDF
    assert.equal((await req(`/api/quotations/${quotationId}/pdf`, { token: custBToken })).status, 403);

    // Second quotation tested for explicit Rejection
    const draft2 = await req('/api/quotations', {
      method: 'POST',
      token: superToken,
      body: { customerId: regA.json.user.id, speakerId, eventName: 'Alt Event', speakerFee: 50000, taxPercent: 18 },
    });
    rejectedQtId = draft2.json.quotation.id;
    await req(`/api/quotations/${rejectedQtId}/send`, { method: 'POST', token: superToken });
    const rej = await req(`/api/quotations/${rejectedQtId}/respond`, { method: 'POST', token: custAToken, body: { action: 'reject', note: 'Schedule changed' } });
    assert.equal(rej.status, 200);
    assert.equal(rej.json.quotation.status, 'Rejected');

    // Customer A accepts primary quotation -> booking created in QUOTATION_ACCEPTED (NOT confirmed yet!)
    const acc = await req(`/api/quotations/${quotationId}/respond`, { method: 'POST', token: custAToken, body: { action: 'accept', note: 'Approved by leadership' } });
    assert.equal(acc.status, 200);
    assert.equal(acc.json.quotation.status, 'Accepted');
    assert.equal(acc.json.booking.status, 'QUOTATION_ACCEPTED');
    bookingId = acc.json.booking.id;
  });

  it('Test C — Manual Payment Instructions -> Proof Upload -> Private Attachment -> Manual Verification -> Confirmed', async () => {
    const instr = await req(`/api/bookings/${bookingId}/request-payment-instructions`, { method: 'POST', token: custAToken });
    assert.equal(instr.status, 201);
    assert.ok(instr.json.customerCare.email);
    paymentId = instr.json.paymentId;

    // Upload payment proof -> MUST move to UNDER_VERIFICATION, NEVER auto-CAPTURED!
    const proof = await req(`/api/payments/${paymentId}/upload-proof`, {
      method: 'POST',
      token: custAToken,
      body: {
        transactionReference: 'NEFT2027000123',
        paymentMethod: 'NEFT_RTGS_IMPS',
        paymentDate: '2027-08-01',
        fileName: 'receipt.png',
        dataUrl: TINY_PNG_DATA_URL,
      },
    });
    assert.equal(proof.status, 200);
    assert.equal(proof.json.status, 'UNDER_VERIFICATION');
    attachmentId = proof.json.attachmentId;

    // Private proof attachment is blocked for other customers (403) but allowed for owner & admin
    assert.equal((await req(`/api/payments/attachments/${attachmentId}`, { token: custBToken })).status, 403);
    assert.equal((await req(`/api/payments/attachments/${attachmentId}`, { token: custAToken })).status, 200);
    assert.equal((await req(`/api/payments/attachments/${attachmentId}`, { token: superToken })).status, 200);

    // Admin manually verifies payment as Successfully Paid (CAPTURED) -> confirms booking!
    const ver = await req(`/api/payments/${paymentId}/verify-status`, {
      method: 'POST',
      token: superToken,
      body: {
        status: 'CAPTURED',
        amountReceived: 212400,
        paymentMethod: 'NEFT_RTGS_IMPS',
        transactionReference: 'NEFT2027000123',
        remarks: 'Verified in bank statement',
        confirmBooking: true,
      },
    });
    assert.equal(ver.status, 200);
    assert.equal(ver.json.bookingStatus, 'BOOKING_CONFIRMED');

    // Invoice is generated and PAID
    const inv = await req(`/api/invoices/${bookingId}`, { token: custAToken });
    assert.equal(inv.status, 200);
    assert.equal(inv.json.invoice.status, 'PAID');
  });

  it('Test D — Refund Management preserves original payment record & history', async () => {
    const rReq = await req('/api/refunds/request', {
      method: 'POST',
      token: custAToken,
      body: {
        bookingRequestId: bookingId,
        requestedAmount: 100000,
        reason: 'Format switched to shorter session',
        description: 'Partial adjustment agreed with coordinator',
      },
    });
    assert.equal(rReq.status, 201);
    refundId = rReq.json.id;

    // Rejection without reason is blocked
    const badRej = await req(`/api/refunds/${refundId}`, { method: 'PATCH', token: superToken, body: { status: 'REJECTED' } });
    assert.equal(badRej.status, 400);

    // Approve -> Complete manual refund
    const app = await req(`/api/refunds/${refundId}`, { method: 'PATCH', token: superToken, body: { status: 'APPROVED', approvedAmount: 90000, adminNotes: 'Approved net of admin charge' } });
    assert.equal(app.status, 200);
    const done = await req(`/api/refunds/${refundId}`, { method: 'PATCH', token: superToken, body: { status: 'PARTIALLY_REFUNDED', approvedAmount: 90000, refundTxnRef: 'RFND-NEFT-8899', adminNotes: 'Transferred manually' } });
    assert.equal(done.status, 200);

    // Original payment record remains intact as CAPTURED (never overwritten or deleted!)
    const payCheck = await req(`/api/payments?bookingRequestId=${bookingId}`, { token: superToken });
    assert.equal(payCheck.json.paymentRequest.status, 'CAPTURED');
    assert.equal(payCheck.json.paymentRequest.amount, 212400);

    // Customer sees full refund status history
    const custRefunds = await req('/api/refunds', { token: custAToken });
    assert.equal(custRefunds.json.refunds.length, 1);
    assert.equal(custRefunds.json.refunds[0].status, 'PARTIALLY_REFUNDED');
    assert.ok(custRefunds.json.refunds[0].statusHistory.length >= 3);
  });

  it('Test E — Permissions: Super Admin, 3 Sub-Admins (granular RBAC), & Customer isolation', async () => {
    const subPw = process.env.SUB_ADMIN_DEFAULT_PASSWORD || 'SubAdmin@1234';
    daughterToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'daughter@speakerbooker.com', password: subPw } })).json.token;
    rudrakshToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'rudraksh@speakerbooker.com', password: subPw } })).json.token;
    dayanandToken = (await req('/api/auth/login', { method: 'POST', body: { email: 'dayanand@speakerbooker.com', password: subPw } })).json.token;
    assert.ok(daughterToken && rudrakshToken && dayanandToken);

    // Super Admin can read & manage all sub-admins + all 9 dashboard KPIs
    const subList = await req('/api/admin/sub-admins', { token: superToken });
    assert.equal(subList.status, 200);
    assert.equal(subList.json.subAdmins.length, 3);

    const kpis = await req('/api/dashboard/stats', { token: superToken });
    assert.equal(kpis.status, 200);
    assert.ok('newQuotationRequests' in kpis.json);
    assert.ok('pendingQuotations' in kpis.json);
    assert.ok('acceptedQuotations' in kpis.json);
    assert.ok('pendingPaymentVerifications' in kpis.json);
    assert.ok('confirmedPayments' in kpis.json);
    assert.ok('pendingRefundRequests' in kpis.json);

    // Sub-Admin #1 (Daughter): has speakers/customers/quotations/bookings/emails — NO payments/refunds/reports/sub-admins!
    assert.equal((await req('/api/quotation-requests', { token: daughterToken })).status, 200);
    assert.equal((await req('/api/admin/emails', { token: daughterToken })).status, 200);
    assert.equal((await req('/api/payments', { token: daughterToken })).status, 403);
    assert.equal((await req('/api/admin/sub-admins', { token: daughterToken })).status, 403);

    // Sub-Admin #2 (Rudraksh): has speakers/quotations/bookings/payments — NO refunds/emails/customers/sub-admins!
    assert.equal((await req('/api/payments', { token: rudrakshToken })).status, 200);
    assert.equal((await req('/api/admin/emails', { token: rudrakshToken })).status, 403);
    assert.equal((await req('/api/admin/users', { token: rudrakshToken })).status, 403);
    assert.equal((await req('/api/admin/sub-admins', { token: rudrakshToken })).status, 403);

    // Sub-Admin #3 (Dayanand): has customers/quotations/payments/refunds/reports — NO emails/sub-admins!
    assert.equal((await req('/api/dashboard/audit-logs', { token: dayanandToken })).status, 200);
    assert.equal((await req('/api/admin/reports/export?type=quotations', { token: dayanandToken })).status, 200);
    assert.equal((await req('/api/admin/emails', { token: dayanandToken })).status, 403);
    assert.equal((await req('/api/admin/sub-admins', { token: dayanandToken })).status, 403);

    // Sub-Admin cannot modify Super Admin account via customers endpoint!
    const superMe = (await req('/api/auth/me', { token: superToken })).json.user;
    const escalAttempt = await req(`/api/admin/users/${superMe.id}`, { method: 'PATCH', token: dayanandToken, body: { userStatus: 'INACTIVE' } });
    assert.equal(escalAttempt.status, 403);

    // Customer cannot access any admin or sub-admin endpoint
    for (const p of ['/api/dashboard/stats', '/api/admin/sub-admins', '/api/admin/emails', '/api/payments', '/api/admin/reports/export?type=quotations']) {
      assert.equal((await req(p, { token: custAToken })).status, 403, `Customer should get 403 on ${p}`);
    }

    // Email logs recorded all template emails cleanly (17 templates exist)
    const tpls = await req('/api/admin/email-templates', { token: superToken });
    assert.equal(tpls.json.templates.length, 17);
    const logs = await req('/api/admin/emails', { token: superToken });
    assert.ok(logs.json.emails.length >= 6);
  });
});
