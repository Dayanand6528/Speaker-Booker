import { config } from '../config.js';
import { getDb, runInTransaction, nowIso } from '../db/database.js';
import { AppError, sendJson, readJsonBody, getClientIp } from '../utils/http.js';
import { requireString, optionalString, requirePositiveNumber, requireEnum } from '../utils/validators.js';
import {
  computeHmacSha256Hex,
  generateInvoiceNumber,
  uuid,
  verifyRazorpayPaymentSignature,
} from '../utils/crypto.js';
import { hasRole, requireAuth, requireRole } from '../middleware/auth.js';
import { checkRateLimit, logSecurityEvent } from '../utils/security.js';
import { sendPaymentLinkEmail } from '../utils/mailer.js';
import { decryptField, encryptField, recordEncryptionMetadata } from '../utils/encryption.js';
import {
  ROLES,
  BOOKING_STATUS,
  PAYMENT_STATUS,
  TRANSACTION_STATUS,
  REFUND_STATUS,
  NOTIFICATION_TYPE,
} from '../utils/constants.js';
import {
  createNotification,
  logAdminActivity,
  notifyAdmins,
  recordStatusHistory,
} from '../utils/workflow.js';

function razorpayAuthHeader() {
  return `Basic ${Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString('base64')}`;
}

async function razorpayApiRequest(apiPath, { method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`https://api.razorpay.com${apiPath}`, {
      method,
      headers: {
        Authorization: razorpayAuthHeader(),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!response.ok) {
      const msg = data?.error?.description || data?.error?.reason || text || `HTTP ${response.status}`;
      throw new AppError(502, `Razorpay API error: ${msg}`);
    }
    return data;
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err.name === 'AbortError') throw new AppError(504, 'Razorpay API request timed out. Please retry.');
    throw new AppError(502, `Unable to reach Razorpay API: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeUtrDigits(val) {
  return String(val ?? '').replace(/\D/g, '');
}

function extractRazorpayUtrs(rzpPayment) {
  const acq = rzpPayment?.acquirer_data || {};
  return [acq.rrn, acq.upi_transaction_id, acq.bank_transaction_id]
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
}

function paymentMatchesUtr(rzpPayment, expectedUtr) {
  const target = String(expectedUtr || '').trim();
  const targetDigits = normalizeUtrDigits(target);
  if (!target) return false;
  return extractRazorpayUtrs(rzpPayment).some((candidate) => {
    if (candidate.toLowerCase() === target.toLowerCase()) return true;
    const candDigits = normalizeUtrDigits(candidate);
    return targetDigits.length === 12 && candDigits === targetDigits;
  });
}

function sanitizeRazorpayPayment(p) {
  if (!p) return null;
  const acq = p.acquirer_data || {};
  return {
    id: p.id || null,
    orderId: p.order_id || null,
    status: p.status || null,
    amountPaise: p.amount ?? null,
    amountRupees: p.amount !== undefined && p.amount !== null ? Math.round(Number(p.amount)) / 100 : null,
    currency: p.currency || 'INR',
    method: p.method || null,
    vpa: p.vpa || null,
    bank: p.bank || null,
    wallet: p.wallet || null,
    cardNetwork: p.card?.network || null,
    cardLast4: p.card?.last4 || null,
    email: p.email || null,
    contact: p.contact || null,
    rrn: acq.rrn || null,
    upiTransactionId: acq.upi_transaction_id || null,
    bankTransactionId: acq.bank_transaction_id || null,
    feeRupees: p.fee !== undefined && p.fee !== null ? Math.round(Number(p.fee)) / 100 : null,
    taxRupees: p.tax !== undefined && p.tax !== null ? Math.round(Number(p.tax)) / 100 : null,
    description: p.description || null,
    createdAt: p.created_at ? new Date(Number(p.created_at) * 1000).toISOString() : null,
    errorDescription: p.error_description || null,
  };
}

async function findRazorpayPaymentByUtr({ orderId, paymentId, utr }) {
  const seen = new Set();
  const candidates = [];
  const addItems = (items) => {
    for (const item of items || []) {
      if (item && item.id && !seen.has(item.id)) {
        seen.add(item.id);
        candidates.push(item);
      }
    }
  };

  let orderPayments = [];
  if (orderId && !String(orderId).startsWith('order_SB_')) {
    try {
      const ordData = await razorpayApiRequest(`/v1/orders/${encodeURIComponent(orderId)}/payments`);
      orderPayments = Array.isArray(ordData?.items) ? ordData.items : [];
      addItems(orderPayments);
    } catch {
      // Order lookup failed — fall through to payment ID / account scan
    }
  }

  if (paymentId && String(paymentId).startsWith('pay_') && !seen.has(paymentId)) {
    try {
      const single = await razorpayApiRequest(`/v1/payments/${encodeURIComponent(paymentId)}`);
      if (single?.id) addItems([single]);
    } catch {
      // Ignore if payment ID not directly readable
    }
  }

  let matched = candidates.find((p) => paymentMatchesUtr(p, utr) && p.status === 'captured')
    || candidates.find((p) => paymentMatchesUtr(p, utr));

  if (!matched) {
    // Also scan recent payments on the Razorpay account (covers direct static UPI QR payments)
    for (let page = 0; page < 3; page += 1) {
      const listData = await razorpayApiRequest(`/v1/payments?count=100&skip=${page * 100}`);
      const items = Array.isArray(listData?.items) ? listData.items : [];
      addItems(items);
      matched = items.find((p) => paymentMatchesUtr(p, utr) && p.status === 'captured')
        || items.find((p) => paymentMatchesUtr(p, utr));
      if (matched || items.length < 100) break;
    }
  }

  return {
    matchedPayment: matched || null,
    orderPayments: orderPayments.map(sanitizeRazorpayPayment),
    checkedCount: candidates.length,
  };
}

async function createRazorpayOrderRemote({ amount, currency, receipt, notes }) {
  if (!config.isRazorpayLive) {
    return {
      id: `order_SB_${uuid().replace(/-/g, '').slice(0, 14).toUpperCase()}`,
      amount: Math.round(amount * 100),
      currency,
      receipt,
      status: 'created',
      notes,
      isSandbox: true,
    };
  }
  const data = await razorpayApiRequest('/v1/orders', {
    method: 'POST',
    body: {
      amount: Math.round(amount * 100),
      currency,
      receipt,
      notes,
    },
  });
  return { ...data, isSandbox: false };
}

export function markPaymentReceivedAwaitingUtr(db, { paymentRequest, razorpayOrderId, razorpayPaymentId, rawEvent, idempotencyKey, actorRole = ROLES.CUSTOMER, actorId = null }) {
  const now = nowIso();
  const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(paymentRequest.booking_request_id);
  const existingPr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentRequest.id);
  if (!existingPr) return { paymentRequest: null, booking };

  // Never downgrade an already-CAPTURED or REFUNDED payment back to AUTHENTICATED
  if (existingPr.status !== PAYMENT_STATUS.CAPTURED && existingPr.status !== PAYMENT_STATUS.REFUNDED) {
    db.prepare(`
      UPDATE payment_requests
      SET status = ?, razorpay_order_id = COALESCE(?, razorpay_order_id),
          razorpay_payment_id = COALESCE(?, razorpay_payment_id), updated_at = ?
      WHERE id = ?
    `).run(PAYMENT_STATUS.AUTHENTICATED, razorpayOrderId, razorpayPaymentId, now, paymentRequest.id);
  }

  if (idempotencyKey) {
    const existingTxn = db.prepare('SELECT id FROM payment_transactions WHERE idempotency_key = ?').get(idempotencyKey);
    if (!existingTxn) {
      db.prepare(`
        INSERT INTO payment_transactions (
          id, payment_request_id, provider, provider_txn_id, provider_order_id,
          event, amount, currency, status, raw_event_json, idempotency_key,
          verified, verified_at, created_at
        ) VALUES (?, ?, 'razorpay', ?, ?, 'payment.received_awaiting_utr', ?, ?, ?, ?, ?, 0, NULL, ?)
      `).run(
        uuid(),
        paymentRequest.id,
        razorpayPaymentId,
        razorpayOrderId || paymentRequest.razorpay_order_id,
        paymentRequest.amount,
        paymentRequest.currency,
        TRANSACTION_STATUS.PENDING,
        JSON.stringify(rawEvent || {}),
        idempotencyKey,
        now
      );
    }
  }

  if (booking && [BOOKING_STATUS.PAYMENT_REQUESTED, BOOKING_STATUS.PAYMENT_PENDING].includes(booking.status)) {
    db.prepare(`
      UPDATE booking_requests
      SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(BOOKING_STATUS.PAYMENT_VERIFICATION, booking.status, now, now, booking.id);

    recordStatusHistory(db, {
      bookingRequestId: booking.id,
      fromStatus: booking.status,
      toStatus: BOOKING_STATUS.PAYMENT_VERIFICATION,
      actorRole,
      actorId,
      reason: `Payment received on Razorpay (${razorpayPaymentId}). Awaiting customer 12-digit UTR & Admin verification.`,
    });

    createNotification(db, {
      profileId: booking.customer_id,
      bookingRequestId: booking.id,
      type: NOTIFICATION_TYPE.PAYMENT_RECEIVED,
      title: `Payment received for ${booking.reference} — Submit UTR`,
      body: `We detected your payment (${razorpayPaymentId}). Please submit your 12-digit UPI UTR / RRN number so Admin can verify and complete confirmation.`,
    });

    notifyAdmins(db, {
      bookingRequestId: booking.id,
      type: NOTIFICATION_TYPE.PAYMENT_RECEIVED,
      title: `Payment received (awaiting UTR): ${booking.reference}`,
      body: `Razorpay payment ${razorpayPaymentId} received for "${booking.event_name}". Awaiting customer UTR submission before Verify Receipt.`,
    });
  }

  return {
    paymentRequest: db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentRequest.id),
    booking: db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(paymentRequest.booking_request_id),
  };
}

export function markPaymentCaptured(db, { paymentRequest, razorpayOrderId, razorpayPaymentId, rawEvent, idempotencyKey, actorRole = ROLES.CUSTOMER, actorId = null, provider = 'razorpay' }) {
  const existingTxn = db.prepare('SELECT id FROM payment_transactions WHERE idempotency_key = ?').get(idempotencyKey);
  if (existingTxn) {
    return { deduplicated: true, paymentRequest };
  }

  const now = nowIso();
  const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(paymentRequest.booking_request_id);

  db.prepare(`
    UPDATE payment_requests
    SET status = ?, razorpay_order_id = COALESCE(?, razorpay_order_id),
        razorpay_payment_id = ?, paid_at = ?, updated_at = ?
    WHERE id = ?
  `).run(PAYMENT_STATUS.CAPTURED, razorpayOrderId, razorpayPaymentId, now, now, paymentRequest.id);

  db.prepare(`
    INSERT INTO payment_transactions (
      id, payment_request_id, provider, provider_txn_id, provider_order_id,
      event, amount, currency, status, raw_event_json, idempotency_key,
      verified, verified_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 'payment.captured', ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    uuid(),
    paymentRequest.id,
    provider,
    razorpayPaymentId,
    razorpayOrderId || paymentRequest.razorpay_order_id,
    paymentRequest.amount,
    paymentRequest.currency,
    TRANSACTION_STATUS.SUCCESS,
    JSON.stringify(rawEvent || {}),
    idempotencyKey,
    now,
    now
  );

  if (booking && [BOOKING_STATUS.PAYMENT_REQUESTED, BOOKING_STATUS.PAYMENT_PENDING, BOOKING_STATUS.PAYMENT_VERIFICATION].includes(booking.status)) {
    db.prepare(`
      UPDATE booking_requests
      SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(BOOKING_STATUS.PAYMENT_VERIFIED, booking.status, now, now, booking.id);

    recordStatusHistory(db, {
      bookingRequestId: booking.id,
      fromStatus: booking.status,
      toStatus: BOOKING_STATUS.PAYMENT_VERIFIED,
      actorRole,
      actorId,
      reason: `Payment verified server-side (${razorpayPaymentId})`,
    });

    createNotification(db, {
      profileId: booking.customer_id,
      bookingRequestId: booking.id,
      type: NOTIFICATION_TYPE.PAYMENT_RECEIVED,
      title: `Payment verified for ${booking.reference}`,
      body: `We received ₹${Number(paymentRequest.amount).toLocaleString('en-IN')}. Admin will issue final booking confirmation and invoice shortly.`,
    });

    notifyAdmins(db, {
      bookingRequestId: booking.id,
      type: NOTIFICATION_TYPE.PAYMENT_RECEIVED,
      title: `Payment verified: ${booking.reference}`,
      body: `₹${Number(paymentRequest.amount).toLocaleString('en-IN')} verified for "${booking.event_name}". Ready for final confirmation.`,
    });
  }

  return {
    deduplicated: false,
    paymentRequest: db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentRequest.id),
  };
}

export function registerPaymentRoutes(router) {
  // List all payments (admin) or single booking payment (owner/admin)
  router.get('/api/payments', async (req, res, { query }) => {
    const user = requireAuth(req);
    const db = getDb();
    const bookingRequestId = query.get('bookingRequestId');

    if (bookingRequestId) {
      const booking = db.prepare('SELECT id, customer_id FROM booking_requests WHERE id = ?').get(bookingRequestId);
      if (!booking) throw new AppError(404, 'Booking not found');
      if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
        throw new AppError(403, 'Not authorized');
      }
      const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
      if (!pr) throw new AppError(404, 'Payment request not found');
      const txns = db.prepare('SELECT * FROM payment_transactions WHERE payment_request_id = ? ORDER BY created_at DESC').all(pr.id);
      sendJson(res, 200, {
        success: true,
        paymentRequest: { ...pr, utrReference: decryptField(pr.utr_reference, { table: 'payment_requests', column: 'utr_reference' }) || null, utrSubmittedAt: pr.utr_submitted_at || null, qrUrl: '/images/payment-qr.jpg' },
        transactions: txns,
      });
      return;
    }

    requireRole(req, ROLES.SUPER_ADMIN);
    const rows = db.prepare(`
      SELECT
        p.id, p.booking_request_id AS bookingRequestId, p.amount, p.currency, p.method,
        p.razorpay_order_id AS razorpayOrderId, p.razorpay_payment_id AS razorpayPaymentId,
        p.status, p.invoice_number AS invoiceNumber, p.is_sandbox AS isSandbox,
        p.utr_reference AS utrReference, p.utr_submitted_at AS utrSubmittedAt,
        p.paid_at AS paidAt, p.created_at AS createdAt,
        b.reference AS bookingReference, b.event_name AS eventName,
        pr.full_name AS customerName, pr.email AS customerEmail,
        i.id AS invoiceId
      FROM payment_requests p
      JOIN booking_requests b ON b.id = p.booking_request_id
      JOIN profiles pr ON pr.id = b.customer_id
      LEFT JOIN invoices i ON i.booking_request_id = p.booking_request_id
      ORDER BY p.created_at DESC
    `).all().map((r) => ({ ...r, utrReference: decryptField(r.utrReference, { table: 'payment_requests', column: 'utr_reference' }) || null, isSandbox: Boolean(r.isSandbox), hasInvoice: Boolean(r.invoiceId), qrUrl: '/images/payment-qr.jpg' }));

    const refunds = db.prepare(`
      SELECT
        r.id, r.booking_request_id AS bookingRequestId, r.gross_amount AS grossAmount, r.cancellation_fee AS cancellationFee,
        r.amount, r.currency, r.reason, r.provider_refund_id AS providerRefundId,
        r.status, r.approved_at AS approvedAt, r.processed_at AS processedAt, r.created_at AS createdAt,
        b.reference AS bookingReference, b.event_name AS eventName,
        pr.full_name AS customerName, pr.email AS customerEmail,
        pay.id AS paymentRequestId, pay.amount AS paidAmount, pay.status AS paymentStatus,
        pay.razorpay_payment_id AS razorpayPaymentId, pay.is_sandbox AS isSandbox,
        pay.invoice_number AS invoiceNumber
      FROM refund_requests r
      JOIN booking_requests b ON b.id = r.booking_request_id
      JOIN profiles pr ON pr.id = b.customer_id
      LEFT JOIN payment_requests pay ON pay.booking_request_id = r.booking_request_id
      ORDER BY r.created_at DESC
    `).all().map((r) => ({ ...r, isSandbox: Boolean(r.isSandbox) }));

    const transactions = db.prepare(`
      SELECT
        t.id, t.provider, t.provider_txn_id AS providerTxnId, t.provider_order_id AS providerOrderId,
        t.event, t.amount, t.currency, t.status, t.verified, t.verified_at AS verifiedAt, t.created_at AS createdAt,
        p.invoice_number AS invoiceNumber, b.reference AS bookingReference,
        pr.full_name AS customerName, pr.email AS customerEmail
      FROM payment_transactions t
      JOIN payment_requests p ON p.id = t.payment_request_id
      JOIN booking_requests b ON b.id = p.booking_request_id
      JOIN profiles pr ON pr.id = b.customer_id
      ORDER BY t.created_at DESC
      LIMIT 50
    `).all().map((t) => ({ ...t, verified: Boolean(t.verified) }));

    sendJson(res, 200, { success: true, payments: rows, refunds, transactions, razorpayLive: config.isRazorpayLive });
  });

  // Admin: issue a payment request for an allocated booking
  router.post('/api/payments/request', async (req, res) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId');
    const method = optionalString(body.method, 'method', 30) || 'UPI';
    const notes = optionalString(body.notes, 'notes', 1000);

    const db = getDb();
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(bookingRequestId);
    if (!booking) throw new AppError(404, 'Booking request not found');
    if (![BOOKING_STATUS.SPEAKER_IDENTIFIED, BOOKING_STATUS.UNDER_REVIEW, BOOKING_STATUS.SPEAKER_AVAILABILITY_CHECKING].includes(booking.status)) {
      throw new AppError(400, `Cannot issue payment request while booking is ${booking.status}`);
    }
    if (!booking.selected_speaker_id) {
      throw new AppError(400, 'Please allocate a speaker before issuing a payment request');
    }

    const existing = db.prepare('SELECT id FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
    if (existing) throw new AppError(409, 'Payment request already exists for this booking');

    const amount = body.amount !== undefined
      ? requirePositiveNumber(body.amount, 'amount')
      : Number(booking.final_amount || booking.agreed_amount || booking.budget_amount || 0);
    if (amount <= 0) throw new AppError(400, 'Payment amount must be greater than zero');

    const invoiceNumber = generateInvoiceNumber();
    const order = await createRazorpayOrderRemote({
      amount,
      currency: booking.currency || 'INR',
      receipt: invoiceNumber,
      notes: { bookingRequestId, reference: booking.reference },
    });

    const now = nowIso();
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    const prId = uuid();

    const created = runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO payment_requests (
          id, booking_request_id, amount, currency, method, razorpay_order_id,
          razorpay_key_id, status, invoice_number, notes, is_sandbox, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        prId,
        bookingRequestId,
        amount,
        booking.currency || 'INR',
        method,
        order.id,
        config.razorpayKeyId || null,
        PAYMENT_STATUS.CREATED,
        invoiceNumber,
        notes || `Speaker booking fee for ${booking.event_name}`,
        order.isSandbox ? 1 : 0,
        expiresAt,
        now,
        now
      );

      tx.prepare(`
        UPDATE booking_requests
        SET status = ?, previous_status = ?, status_changed_at = ?, payment_request_id = ?, final_amount = ?, updated_at = ?
        WHERE id = ?
      `).run(BOOKING_STATUS.PAYMENT_REQUESTED, booking.status, now, prId, amount, now, bookingRequestId);

      recordStatusHistory(tx, {
        bookingRequestId,
        fromStatus: booking.status,
        toStatus: BOOKING_STATUS.PAYMENT_REQUESTED,
        actorRole: admin.role,
        actorId: admin.id,
        reason: `Payment link ${invoiceNumber} issued for INR ${amount.toLocaleString('en-IN')}`,
      });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'PAYMENT_REQUEST_ISSUED',
        resource: 'payment_request',
        resourceId: prId,
        after: { bookingReference: booking.reference, amount, invoiceNumber, sandbox: order.isSandbox },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      createNotification(tx, {
        profileId: booking.customer_id,
        bookingRequestId,
        type: NOTIFICATION_TYPE.PAYMENT_REQUESTED,
        title: `Payment requested for ${booking.reference}`,
        body: `Please pay ₹${amount.toLocaleString('en-IN')} (${invoiceNumber}) to proceed with confirming "${booking.event_name}".`,
      });

      return tx.prepare('SELECT * FROM payment_requests WHERE id = ?').get(prId);
    });

    // Dispatch payment link directly to the customer's REGISTERED account email (profiles.email)
    const customerProfile = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id);
    const allocatedSpeaker = booking.selected_speaker_id
      ? db.prepare('SELECT display_name AS displayName FROM speakers WHERE id = ?').get(booking.selected_speaker_id)
      : null;

    let emailStatus = { sent: false, mode: 'skipped', to: customerProfile?.email || null, reason: 'No registered customer email found.' };
    if (customerProfile?.email) {
      try {
        emailStatus = await sendPaymentLinkEmail({
          to: customerProfile.email,
          customerName: customerProfile.fullName,
          bookingReference: booking.reference,
          bookingRequestId,
          eventName: booking.event_name,
          eventDate: booking.event_date,
          speakerName: allocatedSpeaker?.displayName || null,
          invoiceNumber,
          amount,
          currency: booking.currency || 'INR',
          expiresAt,
          notes: created.notes,
        });
      } catch (mailErr) {
        const smtpMode = String(config.smtpHost || '').toLowerCase().includes('brevo')
          ? 'brevo_smtp'
          : String(config.smtpHost || '').toLowerCase().includes('gmail')
            ? 'gmail_smtp'
            : 'smtp';
        emailStatus = {
          sent: false,
          mode: smtpMode,
          to: customerProfile.email,
          error: mailErr.message,
        };
      }
      logAdminActivity(db, {
        actorId: admin.id,
        actorRole: admin.role,
        action: emailStatus.sent ? 'PAYMENT_EMAIL_SENT' : 'PAYMENT_EMAIL_PENDING',
        resource: 'payment_request',
        resourceId: created.id,
        after: { to: emailStatus.to, sent: emailStatus.sent, mode: emailStatus.mode, error: emailStatus.error || null },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    }

    sendJson(res, 201, {
      success: true,
      paymentRequest: { ...created, isSandbox: Boolean(created.is_sandbox) },
      order,
      emailStatus,
    });
  });

  // Admin: resend payment link email to customer's registered email address
  router.post('/api/payments/:id/resend-email', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    checkRateLimit(`pay:resend:${admin.id}`, { max: 20, windowMs: 10 * 60_000, db, ip: getClientIp(req), userId: admin.id, path: '/api/payments/resend-email' });

    const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(params.id);
    if (!pr) throw new AppError(404, 'Payment request not found');
    if (pr.status === PAYMENT_STATUS.CAPTURED) {
      throw new AppError(400, 'Payment has already been captured');
    }
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    const customerProfile = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id);
    if (!customerProfile?.email) throw new AppError(400, 'Customer does not have a registered email address');
    const allocatedSpeaker = booking.selected_speaker_id
      ? db.prepare('SELECT display_name AS displayName FROM speakers WHERE id = ?').get(booking.selected_speaker_id)
      : null;

    let emailStatus;
    try {
      emailStatus = await sendPaymentLinkEmail({
        to: customerProfile.email,
        customerName: customerProfile.fullName,
        bookingReference: booking.reference,
        bookingRequestId: booking.id,
        eventName: booking.event_name,
        eventDate: booking.event_date,
        speakerName: allocatedSpeaker?.displayName || null,
        invoiceNumber: pr.invoice_number,
        amount: pr.amount,
        currency: pr.currency || 'INR',
        expiresAt: pr.expires_at,
        notes: pr.notes,
      });
    } catch (mailErr) {
      const smtpMode = String(config.smtpHost || '').toLowerCase().includes('brevo')
        ? 'brevo_smtp'
        : String(config.smtpHost || '').toLowerCase().includes('gmail')
          ? 'gmail_smtp'
          : 'smtp';
      emailStatus = { sent: false, mode: smtpMode, to: customerProfile.email, error: mailErr.message };
    }

    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: emailStatus.sent ? 'PAYMENT_EMAIL_RESENT' : 'PAYMENT_EMAIL_RESEND_FAILED',
      resource: 'payment_request',
      resourceId: pr.id,
      after: { to: emailStatus.to, sent: emailStatus.sent, mode: emailStatus.mode, error: emailStatus.error || null },
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });

    sendJson(res, 200, { success: true, emailStatus });
  });

  // Customer/Admin: initiate checkout order
  router.post('/api/payments/order', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    checkRateLimit(`pay:order:${user.id}`, { max: 20, windowMs: 10 * 60_000, db, ip: getClientIp(req), userId: user.id, path: '/api/payments/order' });
    const body = await readJsonBody(req);
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId');
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(bookingRequestId);
    if (!booking) throw new AppError(404, 'Booking not found');
    if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized');
    }
    const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
    if (!pr) throw new AppError(404, 'No payment request issued for this booking yet');
    if (pr.status === PAYMENT_STATUS.CAPTURED) {
      throw new AppError(400, 'Payment has already been captured');
    }

    let activePr = pr;
    // Upgrade legacy sandbox orders automatically when live Razorpay keys are configured
    if (config.isRazorpayLive && (pr.is_sandbox || String(pr.razorpay_order_id || '').startsWith('order_SB_'))) {
      const liveOrder = await createRazorpayOrderRemote({
        amount: Number(pr.amount),
        currency: pr.currency || 'INR',
        receipt: pr.invoice_number,
        notes: { bookingRequestId, reference: booking.reference },
      });
      const upgradeTs = nowIso();
      db.prepare(`
        UPDATE payment_requests
        SET razorpay_order_id = ?, razorpay_key_id = ?, is_sandbox = 0, updated_at = ?
        WHERE id = ?
      `).run(liveOrder.id, config.razorpayKeyId, upgradeTs, pr.id);
      activePr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(pr.id);
    }

    const now = nowIso();
    if (booking.status === BOOKING_STATUS.PAYMENT_REQUESTED) {
      runInTransaction((tx) => {
        tx.prepare(`
          UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ?
          WHERE id = ?
        `).run(BOOKING_STATUS.PAYMENT_PENDING, booking.status, now, now, booking.id);
        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.PAYMENT_PENDING,
          actorRole: user.role,
          actorId: user.id,
          reason: 'Customer initiated checkout session',
        });
      });
    }

    const customerRow = db.prepare('SELECT full_name AS fullName, email, phone FROM profiles WHERE id = ?').get(booking.customer_id);
    const customerPhone = customerRow ? decryptField(customerRow.phone, { table: 'profiles', column: 'phone' }) : null;

    sendJson(res, 200, {
      success: true,
      order: {
        id: activePr.razorpay_order_id,
        amount: Math.round(Number(activePr.amount) * 100),
        amountRupees: Number(activePr.amount),
        currency: activePr.currency,
        invoiceNumber: activePr.invoice_number,
        eventName: booking.event_name,
        utrReference: decryptField(activePr.utr_reference, { table: 'payment_requests', column: 'utr_reference' }) || null,
        utrSubmittedAt: activePr.utr_submitted_at || null,
        paymentStatus: activePr.status,
        paymentReceived: activePr.status === PAYMENT_STATUS.AUTHENTICATED || (Boolean(activePr.razorpay_payment_id) && String(activePr.razorpay_payment_id).startsWith('pay_')),
        razorpayPaymentId: activePr.razorpay_payment_id || null,
        qrUrl: '/images/payment-qr.jpg',
        keyId: config.isRazorpayLive ? config.razorpayKeyId : 'sandbox_key',
        isSandbox: Boolean(activePr.is_sandbox || !config.isRazorpayLive),
        prefill: customerRow
          ? {
              name: customerRow.fullName || '',
              email: customerRow.email || '',
              contact: customerPhone || '',
            }
          : null,
      },
    });
  });

  // Real-time payment status poll (checks Razorpay order payments so UI updates instantly before UTR submission)
  router.get('/api/payments/:id/live-status', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ? OR booking_request_id = ?').get(params.id, params.id);
    if (!pr) throw new AppError(404, 'Payment request not found');
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized');
    }

    let livePayment = null;
    if (
      config.isRazorpayLive &&
      pr.status !== PAYMENT_STATUS.CAPTURED &&
      pr.status !== PAYMENT_STATUS.REFUNDED &&
      pr.razorpay_order_id &&
      !String(pr.razorpay_order_id).startsWith('order_SB_')
    ) {
      try {
        const ordData = await razorpayApiRequest(`/v1/orders/${encodeURIComponent(pr.razorpay_order_id)}/payments`);
        const items = Array.isArray(ordData?.items) ? ordData.items : [];
        const expectedPaise = Math.round(Number(pr.amount) * 100);
        const found = items.find((p) => ['captured', 'authorized'].includes(p.status) && Number(p.amount) === expectedPaise);
        if (found) {
          livePayment = sanitizeRazorpayPayment(found);
          runInTransaction((tx) => {
            markPaymentReceivedAwaitingUtr(tx, {
              paymentRequest: pr,
              razorpayOrderId: pr.razorpay_order_id,
              razorpayPaymentId: found.id,
              rawEvent: { source: 'live_status_poll', razorpayPayment: livePayment },
              idempotencyKey: `received:${pr.razorpay_order_id}:${found.id}`,
              actorRole: user.role,
              actorId: user.id,
            });
          });
        }
      } catch {
        // Keep returning DB state smoothly if Razorpay briefly times out
      }
    }

    const freshPr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(pr.id);
    const freshBooking = db.prepare('SELECT status FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    const utr = decryptField(freshPr.utr_reference, { table: 'payment_requests', column: 'utr_reference' }) || null;
    const paymentReceived =
      freshPr.status === PAYMENT_STATUS.AUTHENTICATED ||
      freshPr.status === PAYMENT_STATUS.CAPTURED ||
      Boolean(livePayment);

    sendJson(res, 200, {
      success: true,
      paymentStatus: freshPr.status,
      bookingStatus: freshBooking?.status || null,
      paymentReceived,
      razorpayPaymentId: freshPr.razorpay_payment_id || livePayment?.id || null,
      utrReference: utr,
      utrSubmittedAt: freshPr.utr_submitted_at || null,
      livePayment,
    });
  });

  // Server-side Razorpay signature verification
  router.post('/api/payments/verify', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`pay:verify:${user.id}`, { max: 20, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/payments/verify' });
    const body = await readJsonBody(req);
    const razorpayOrderId = requireString(body.razorpayOrderId, 'razorpayOrderId');
    const razorpayPaymentId = requireString(body.razorpayPaymentId, 'razorpayPaymentId');
    const razorpaySignature = requireString(body.razorpaySignature, 'razorpaySignature');
    const awaitUtrVerification = body.awaitUtrVerification === true;

    const pr = db.prepare('SELECT * FROM payment_requests WHERE razorpay_order_id = ?').get(razorpayOrderId);
    if (!pr) throw new AppError(404, 'Payment request not found for order ID');

    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to verify this payment');
    }

    const isValid = verifyRazorpayPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature);
    if (!isValid) {
      logSecurityEvent(db, { eventType: 'PAYMENT_INVALID_SIGNATURE', severity: 'HIGH', ipAddress: ip, userId: user.id, email: user.email, path: '/api/payments/verify', details: { razorpayOrderId } });
      throw new AppError(400, 'Invalid Razorpay payment signature');
    }

    let safePayment = null;
    if (config.isRazorpayLive && String(razorpayPaymentId).startsWith('pay_')) {
      const rzpPay = await razorpayApiRequest(`/v1/payments/${encodeURIComponent(razorpayPaymentId)}`);
      safePayment = sanitizeRazorpayPayment(rzpPay);
      const expectedPaise = Math.round(Number(pr.amount) * 100);
      if (Number(rzpPay.amount) !== expectedPaise) {
        logSecurityEvent(db, {
          eventType: 'RAZORPAY_AMOUNT_MISMATCH',
          severity: 'CRITICAL',
          ipAddress: ip,
          userId: user.id,
          email: user.email,
          path: '/api/payments/verify',
          details: { expectedPaise, receivedPaise: Number(rzpPay.amount), razorpayPaymentId },
        });
        throw new AppError(422, `Payment amount mismatch. Expected ₹${Number(pr.amount).toLocaleString('en-IN')}, Razorpay reported ₹${(Number(rzpPay.amount) / 100).toLocaleString('en-IN')}.`);
      }
      if (!['captured', 'authorized'].includes(String(rzpPay.status || '').toLowerCase())) {
        throw new AppError(422, `Razorpay payment status is "${rzpPay.status}" — payment is not completed.`);
      }
    }

    // Customer real-time checkout flow: confirm receipt in real-time, keep NOT CAPTURED until UTR matches on Admin Verify Receipt!
    if (awaitUtrVerification) {
      const rec = runInTransaction((tx) =>
        markPaymentReceivedAwaitingUtr(tx, {
          paymentRequest: pr,
          razorpayOrderId,
          razorpayPaymentId,
          rawEvent: { source: 'client_verify_await_utr', razorpayOrderId, razorpayPaymentId, razorpayPayment: safePayment },
          idempotencyKey: `received:${razorpayOrderId}:${razorpayPaymentId}`,
          actorRole: user.role,
          actorId: user.id,
        })
      );
      sendJson(res, 200, {
        success: true,
        awaitUtr: true,
        paymentReceived: true,
        paymentStatus: rec.paymentRequest?.status || PAYMENT_STATUS.AUTHENTICATED,
        razorpayPaymentId,
        razorpayPayment: safePayment,
        paymentRequest: rec.paymentRequest,
      });
      return;
    }

    const result = runInTransaction((tx) =>
      markPaymentCaptured(tx, {
        paymentRequest: pr,
        razorpayOrderId,
        razorpayPaymentId,
        rawEvent: { source: 'client_verify', razorpayOrderId, razorpayPaymentId, razorpayPayment: safePayment },
        idempotencyKey: `verify:${razorpayOrderId}:${razorpayPaymentId}`,
        actorRole: user.role,
        actorId: user.id,
      })
    );

    sendJson(res, 200, { success: true, ...result, razorpayPayment: safePayment });
  });

  // Customer/Admin: submit UPI / bank UTR reference after scanning the QR code (NEVER confirms booking!)
  router.post('/api/payments/:id/submit-utr', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`pay:utr:${user.id}`, { max: 15, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/payments/submit-utr' });

    const body = await readJsonBody(req);
    const rawUtr = requireString(body.utrReference, 'utrReference', { min: 12, max: 12 });
    if (!/^\d{12}$/.test(rawUtr)) {
      throw new AppError(400, 'UTR / RRN number must be exactly 12 numeric digits (e.g., 412345678901).');
    }

    const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ? OR booking_request_id = ?').get(params.id, params.id);
    if (!pr) throw new AppError(404, 'Payment request not found');

    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to update this payment');
    }
    if (pr.status === PAYMENT_STATUS.CAPTURED || pr.status === PAYMENT_STATUS.REFUNDED) {
      throw new AppError(400, `Cannot submit UTR while payment status is ${pr.status}`);
    }

    const now = nowIso();
    const encUtr = encryptField(rawUtr, { table: 'payment_requests', column: 'utr_reference' });
    runInTransaction((tx) => {
      tx.prepare(`UPDATE payment_requests SET utr_reference = ?, utr_submitted_at = ?, updated_at = ? WHERE id = ?`)
        .run(encUtr, now, now, pr.id);
      recordEncryptionMetadata(tx, { tableName: 'payment_requests', recordId: pr.id, columnName: 'utr_reference', purpose: 'payment_utr_reference' });

      if ([BOOKING_STATUS.PAYMENT_REQUESTED, BOOKING_STATUS.PAYMENT_PENDING].includes(booking.status)) {
        tx.prepare(`UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?`)
          .run(BOOKING_STATUS.PAYMENT_VERIFICATION, booking.status, now, now, booking.id);
        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.PAYMENT_VERIFICATION,
          actorRole: user.role,
          actorId: user.id,
          reason: `Customer submitted UPI QR reference ${rawUtr}. Awaiting Admin verification.`,
        });
      }

      notifyAdmins(tx, {
        bookingRequestId: booking.id,
        type: NOTIFICATION_TYPE.PAYMENT_RECEIVED,
        title: `UPI UTR submitted: ${booking.reference}`,
        body: `${user.fullName} submitted UTR ${rawUtr} for ₹${Number(pr.amount).toLocaleString('en-IN')} (${pr.invoice_number}). Verify bank credit before confirming.`,
      });
    });

    const updatedPr = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(pr.id);
    sendJson(res, 200, {
      success: true,
      message: 'UTR reference submitted. Our Admin will verify the bank receipt and confirm your booking.',
      paymentRequest: { ...updatedPr, utrReference: decryptField(updatedPr.utr_reference, { table: 'payment_requests', column: 'utr_reference' }), utrSubmittedAt: updatedPr.utr_submitted_at, qrUrl: '/images/payment-qr.jpg' },
    });
  });

  // Admin ONLY: verify payment receipt directly against live Razorpay API using customer's submitted UTR (zero manual re-entry!)
  router.post('/api/payments/:id/admin-verify-manual', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
    const ip = getClientIp(req);
    const body = await readJsonBody(req);
    const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ? OR booking_request_id = ?').get(params.id, params.id);
    if (!pr) throw new AppError(404, 'Payment request not found');
    if (pr.status === PAYMENT_STATUS.CAPTURED) {
      throw new AppError(400, 'Payment has already been verified and captured');
    }
    if (pr.status === PAYMENT_STATUS.REFUNDED) {
      throw new AppError(400, 'Cannot verify a refunded payment');
    }

    const existingUtrPlain = decryptField(pr.utr_reference, { table: 'payment_requests', column: 'utr_reference' });
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    const customer = booking
      ? db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id)
      : null;

    // Live Razorpay API verification (matches customer's submitted UTR against real Razorpay account payments)
    if (config.isRazorpayLive) {
      const customerUtr = String(existingUtrPlain || '').trim();
      if (!/^\d{12}$/.test(customerUtr)) {
        throw new AppError(400, 'Customer has not submitted a 12-digit UTR number yet. Wait for the customer to submit their UTR before verifying.');
      }

      const { matchedPayment, orderPayments, checkedCount } = await findRazorpayPaymentByUtr({
        orderId: pr.razorpay_order_id,
        paymentId: pr.razorpay_payment_id,
        utr: customerUtr,
      });

      if (!matchedPayment) {
        logSecurityEvent(db, {
          eventType: 'RAZORPAY_UTR_MISMATCH',
          severity: 'HIGH',
          ipAddress: ip,
          userId: admin.id,
          email: customer?.email || null,
          path: `/api/payments/${pr.id}/admin-verify-manual`,
          details: { bookingReference: booking?.reference || null, customerUtr, orderId: pr.razorpay_order_id, checkedCount },
        });
        sendJson(res, 422, {
          success: false,
          matched: false,
          error: `UTR mismatch — no payment received on your Razorpay account matches UTR ${customerUtr}. Payment was NOT marked as captured.`,
          customerUtr,
          checkedCount,
          orderPayments,
        });
        return;
      }

      const safePay = sanitizeRazorpayPayment(matchedPayment);
      const expectedPaise = Math.round(Number(pr.amount) * 100);
      const expectedCurrency = String(pr.currency || 'INR').toUpperCase();
      const receivedStatus = String(matchedPayment.status || '').toLowerCase();

      if (receivedStatus !== 'captured') {
        logSecurityEvent(db, {
          eventType: 'RAZORPAY_PAYMENT_NOT_CAPTURED',
          severity: 'HIGH',
          ipAddress: ip,
          userId: admin.id,
          email: customer?.email || null,
          path: `/api/payments/${pr.id}/admin-verify-manual`,
          details: { customerUtr, razorpayPaymentId: matchedPayment.id, status: receivedStatus },
        });
        sendJson(res, 422, {
          success: false,
          matched: false,
          error: `UTR matched Razorpay payment ${matchedPayment.id}, but its status is "${receivedStatus}" (not captured). Payment was NOT marked as captured.`,
          customerUtr,
          razorpayPayment: safePay,
        });
        return;
      }

      if (String(matchedPayment.currency || 'INR').toUpperCase() !== expectedCurrency) {
        sendJson(res, 422, {
          success: false,
          matched: false,
          error: `Currency mismatch! Expected ${expectedCurrency}, Razorpay received ${matchedPayment.currency}. Payment was NOT marked as captured.`,
          customerUtr,
          razorpayPayment: safePay,
        });
        return;
      }

      if (Number(matchedPayment.amount) !== expectedPaise) {
        logSecurityEvent(db, {
          eventType: 'RAZORPAY_AMOUNT_MISMATCH',
          severity: 'CRITICAL',
          ipAddress: ip,
          userId: admin.id,
          email: customer?.email || null,
          path: `/api/payments/${pr.id}/admin-verify-manual`,
          details: { customerUtr, expectedPaise, receivedPaise: Number(matchedPayment.amount), razorpayPaymentId: matchedPayment.id },
        });
        sendJson(res, 422, {
          success: false,
          matched: false,
          error: `Amount mismatch! Invoice expects ₹${Number(pr.amount).toLocaleString('en-IN')}, but Razorpay received ₹${(Number(matchedPayment.amount) / 100).toLocaleString('en-IN')}. Payment was NOT marked as captured.`,
          customerUtr,
          razorpayPayment: safePay,
        });
        return;
      }

      const result = runInTransaction((tx) => {
        const freshPr = tx.prepare('SELECT * FROM payment_requests WHERE id = ?').get(pr.id);
        const captured = markPaymentCaptured(tx, {
          paymentRequest: freshPr,
          razorpayOrderId: matchedPayment.order_id || freshPr.razorpay_order_id,
          razorpayPaymentId: matchedPayment.id,
          rawEvent: { source: 'admin_razorpay_utr_verify', customerUtr, verifiedBy: admin.id, razorpayPayment: safePay },
          idempotencyKey: `rzp_utr_verified:${freshPr.id}:${matchedPayment.id}`,
          actorRole: admin.role,
          actorId: admin.id,
          provider: 'razorpay',
        });
        logAdminActivity(tx, {
          actorId: admin.id,
          actorRole: admin.role,
          action: 'ADMIN_RAZORPAY_UTR_VERIFIED',
          resource: 'payment_request',
          resourceId: freshPr.id,
          after: {
            bookingReference: booking?.reference || null,
            customerUtr,
            razorpayPaymentId: matchedPayment.id,
            amount: freshPr.amount,
            method: matchedPayment.method || null,
          },
          ipAddress: ip,
          userAgent: req.headers['user-agent'] || null,
        });
        return captured;
      });

      sendJson(res, 200, {
        success: true,
        matched: true,
        verificationSource: 'razorpay_api',
        customerUtr,
        bookingReference: booking?.reference || null,
        eventName: booking?.event_name || null,
        invoiceNumber: pr.invoice_number,
        customerName: customer?.fullName || null,
        customerEmail: customer?.email || null,
        razorpayPayment: safePay,
        ...result,
      });
      return;
    }

    // Local sandbox / test fallback when live Razorpay keys are disabled
    const suppliedUtr = optionalString(body.utrReference, 'utrReference', 40);
    const ref = suppliedUtr !== null ? suppliedUtr.trim() : (existingUtrPlain || '');
    if (!/^\d{12}$/.test(ref)) {
      throw new AppError(400, 'A valid fixed 12-digit numeric UPI UTR / RRN number is required to verify payment.');
    }

    const encRef = encryptField(ref, { table: 'payment_requests', column: 'utr_reference' });
    const result = runInTransaction((tx) => {
      tx.prepare('UPDATE payment_requests SET utr_reference = ?, updated_at = ? WHERE id = ?').run(encRef, nowIso(), pr.id);
      recordEncryptionMetadata(tx, { tableName: 'payment_requests', recordId: pr.id, columnName: 'utr_reference', purpose: 'payment_utr_reference' });
      const freshPr = tx.prepare('SELECT * FROM payment_requests WHERE id = ?').get(pr.id);
      const captured = markPaymentCaptured(tx, {
        paymentRequest: freshPr,
        razorpayOrderId: freshPr.razorpay_order_id,
        razorpayPaymentId: ref,
        rawEvent: { source: 'admin_manual_qr_verify', utrReference: ref, verifiedBy: admin.id },
        idempotencyKey: `manual:${freshPr.id}:${ref}`,
        actorRole: admin.role,
        actorId: admin.id,
        provider: 'upi_qr_manual',
      });
      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'ADMIN_MANUAL_PAYMENT_VERIFIED',
        resource: 'payment_request',
        resourceId: freshPr.id,
        after: { bookingReference: booking?.reference || null, utrReference: ref, amount: freshPr.amount },
        ipAddress: ip,
        userAgent: req.headers['user-agent'] || null,
      });
      return captured;
    });

    sendJson(res, 200, { success: true, matched: true, verificationSource: 'sandbox', customerUtr: ref, ...result });
  });

  // Dev/sandbox checkout simulator (disabled automatically when live Razorpay keys are configured)
  router.post('/api/payments/sandbox-simulate', async (req, res) => {
    if (config.isRazorpayLive) {
      throw new AppError(403, 'Sandbox simulation is disabled when live Razorpay keys are configured');
    }
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId');

    const db = getDb();
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(bookingRequestId);
    if (!booking) throw new AppError(404, 'Booking not found');
    if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized');
    }
    const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
    if (!pr) throw new AppError(404, 'Payment request not found');
    if (pr.status === PAYMENT_STATUS.CAPTURED) {
      throw new AppError(400, 'Payment already captured');
    }

    const orderId = pr.razorpay_order_id;
    const paymentId = `pay_SB_${uuid().replace(/-/g, '').slice(0, 14).toUpperCase()}`;
    const signature = computeHmacSha256Hex(`${orderId}|${paymentId}`, config.razorpayKeySecret);

    // Run through the exact same HMAC verification check
    if (!verifyRazorpayPaymentSignature(orderId, paymentId, signature)) {
      throw new AppError(500, 'Sandbox signature self-check failed');
    }

    const result = runInTransaction((tx) =>
      markPaymentCaptured(tx, {
        paymentRequest: pr,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        rawEvent: { source: 'sandbox_simulate', orderId, paymentId },
        idempotencyKey: `sandbox:${orderId}:${paymentId}`,
        actorRole: user.role,
        actorId: user.id,
      })
    );

    sendJson(res, 200, {
      success: true,
      sandbox: true,
      paymentId,
      orderId,
      paymentRequest: result.paymentRequest,
    });
  });

  async function executeRefund({ existingRefundRow = null, bookingRequestId, deductionAmountInput, explicitAmountInput, reason, status = REFUND_STATUS.PROCESSED, admin, req }) {
    const db = getDb();
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(bookingRequestId);
    if (!booking) throw new AppError(404, 'Booking not found');
    const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);

    const grossAmount = pr && Number(pr.amount) > 0
      ? Number(pr.amount)
      : Number(existingRefundRow?.gross_amount || booking.final_amount || 0);
    if (grossAmount <= 0) {
      throw new AppError(400, 'No captured payment amount found to refund');
    }

    let cancellationFee;
    let netAmount;
    if (deductionAmountInput !== undefined && deductionAmountInput !== null && deductionAmountInput !== '') {
      const parsedDed = Number(deductionAmountInput);
      if (!Number.isFinite(parsedDed) || parsedDed < 0 || parsedDed > grossAmount) {
        throw new AppError(400, `Deduction amount must be between ₹0 and ₹${grossAmount.toLocaleString('en-IN')}`);
      }
      cancellationFee = Math.round(parsedDed * 100) / 100;
      netAmount = Math.round((grossAmount - cancellationFee) * 100) / 100;
    } else if (explicitAmountInput !== undefined && explicitAmountInput !== null && explicitAmountInput !== '') {
      const parsedAmt = requirePositiveNumber(explicitAmountInput, 'amount');
      if (pr && parsedAmt > Number(pr.amount)) {
        throw new AppError(400, `Refund amount cannot exceed captured payment amount (INR ${Number(pr.amount).toLocaleString('en-IN')})`);
      }
      netAmount = Math.round(parsedAmt * 100) / 100;
      cancellationFee = Math.max(0, Math.round((grossAmount - netAmount) * 100) / 100);
    } else {
      // Default policy: always 10% deduction fee
      cancellationFee = Math.round(grossAmount * 0.10 * 100) / 100;
      netAmount = Math.round((grossAmount - cancellationFee) * 100) / 100;
    }

    const targetRefundId = existingRefundRow?.id || uuid();
    let providerRefundId = null;
    let razorpayRefundObj = null;

    if (status === REFUND_STATUS.PROCESSED && netAmount > 0) {
      if (config.isRazorpayLive) {
        if (!pr || pr.is_sandbox || !String(pr.razorpay_payment_id || '').startsWith('pay_')) {
          throw new AppError(400, 'No live Razorpay payment ID (pay_...) is linked to this booking. Cannot issue a real-time Razorpay refund.');
        }
        const rzpPayload = {
          amount: Math.round(netAmount * 100),
          speed: 'normal',
          receipt: `rfnd_${targetRefundId.replace(/-/g, '').slice(0, 20)}`,
          notes: {
            bookingReference: booking.reference,
            grossAmount: String(grossAmount),
            deductionAmount: String(cancellationFee),
            reason: String(reason).slice(0, 200),
          },
        };
        razorpayRefundObj = await razorpayApiRequest(
          `/v1/payments/${encodeURIComponent(pr.razorpay_payment_id)}/refund`,
          { method: 'POST', body: rzpPayload }
        );
        providerRefundId = razorpayRefundObj?.id || null;
        if (!providerRefundId) {
          throw new AppError(502, 'Razorpay did not return a refund ID. Refund was NOT marked processed.');
        }
      } else {
        providerRefundId = `rfnd_SB_${uuid().slice(0, 8)}`;
      }
    } else if (status === REFUND_STATUS.PROCESSED && netAmount === 0) {
      providerRefundId = `rfnd_FULL_DED_${uuid().slice(0, 8)}`;
    }

    const now = nowIso();
    const refund = runInTransaction((tx) => {
      if (existingRefundRow) {
        tx.prepare(`
          UPDATE refund_requests
          SET gross_amount = ?, cancellation_fee = ?, amount = ?, reason = ?,
              approved_by_id = ?, approved_at = ?, status = ?, provider_refund_id = ?, processed_at = ?
          WHERE id = ?
        `).run(
          grossAmount,
          cancellationFee,
          netAmount,
          reason,
          admin.id,
          now,
          status,
          providerRefundId,
          status === REFUND_STATUS.PROCESSED ? now : null,
          targetRefundId
        );
      } else {
        tx.prepare(`
          INSERT INTO refund_requests (
            id, booking_request_id, gross_amount, cancellation_fee, amount, currency, reason, requested_by_id,
            approved_by_id, approved_at, status, provider_refund_id, processed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          targetRefundId,
          bookingRequestId,
          grossAmount,
          cancellationFee,
          netAmount,
          booking.currency,
          reason,
          admin.id,
          admin.id,
          now,
          status,
          providerRefundId,
          status === REFUND_STATUS.PROCESSED ? now : null,
          now
        );
      }

      if (status === REFUND_STATUS.PROCESSED) {
        if (pr && providerRefundId && netAmount > 0) {
          tx.prepare(`
            INSERT OR IGNORE INTO payment_transactions (
              id, payment_request_id, provider, provider_txn_id, provider_order_id,
              event, amount, currency, status, raw_event_json, idempotency_key,
              verified, verified_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'refund.processed', ?, ?, ?, ?, ?, 1, ?, ?)
          `).run(
            uuid(),
            pr.id,
            config.isRazorpayLive ? 'razorpay' : 'sandbox',
            providerRefundId,
            pr.razorpay_order_id,
            netAmount,
            booking.currency || 'INR',
            TRANSACTION_STATUS.REFUNDED,
            JSON.stringify(razorpayRefundObj || { source: 'sandbox_refund', grossAmount, cancellationFee, netAmount }),
            `refund:${providerRefundId}`,
            now,
            now
          );
        }
        tx.prepare(`UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?`).run(BOOKING_STATUS.REFUNDED, booking.status, now, now, bookingRequestId);
        tx.prepare(`UPDATE payment_requests SET status = ?, updated_at = ? WHERE booking_request_id = ?`).run(PAYMENT_STATUS.REFUNDED, now, bookingRequestId);
        tx.prepare(`UPDATE invoices SET status = 'VOID' WHERE booking_request_id = ?`).run(bookingRequestId);
        recordStatusHistory(tx, {
          bookingRequestId,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.REFUNDED,
          actorRole: admin.role,
          actorId: admin.id,
          reason: `Refund processed via ${config.isRazorpayLive ? 'Razorpay' : 'Sandbox'} (Gross ₹${grossAmount.toLocaleString('en-IN')}, Deduction ₹${cancellationFee.toLocaleString('en-IN')}, Net Refund ₹${netAmount.toLocaleString('en-IN')}, Ref: ${providerRefundId}): ${reason}`,
        });
        createNotification(tx, {
          profileId: booking.customer_id,
          bookingRequestId,
          type: NOTIFICATION_TYPE.REFUND_ISSUED,
          title: `Refund processed for ${booking.reference}`,
          body: `A refund of ₹${netAmount.toLocaleString('en-IN')} (deduction ₹${cancellationFee.toLocaleString('en-IN')}) has been issued via Razorpay (${providerRefundId}). Reason: ${reason}`,
        });
      }

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: existingRefundRow ? 'REFUND_PROCESSED_RAZORPAY' : 'REFUND_RECORDED',
        resource: 'refund_request',
        resourceId: targetRefundId,
        after: { bookingReference: booking.reference, grossAmount, deductionAmount: cancellationFee, netAmount, providerRefundId, status, reason },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      return tx.prepare('SELECT * FROM refund_requests WHERE id = ?').get(targetRefundId);
    });

    return { refund, razorpayRefund: razorpayRefundObj, breakdown: { grossAmount, deductionAmount: cancellationFee, netAmount } };
  }

  // Admin: process an existing customer refund request right from the Payments page via live Razorpay API
  router.post('/api/payments/refunds/:id/process', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const db = getDb();
    const existing = db.prepare('SELECT * FROM refund_requests WHERE id = ?').get(params.id);
    if (!existing) throw new AppError(404, 'Refund request not found');
    if (existing.status === REFUND_STATUS.PROCESSED) {
      throw new AppError(400, 'This refund has already been processed');
    }
    const reason = optionalString(body.reason, 'reason', 500) || existing.reason || 'Admin-approved refund';
    const result = await executeRefund({
      existingRefundRow: existing,
      bookingRequestId: existing.booking_request_id,
      deductionAmountInput: body.deductionAmount,
      explicitAmountInput: body.amount,
      reason,
      status: REFUND_STATUS.PROCESSED,
      admin,
      req,
    });
    sendJson(res, 200, { success: true, ...result });
  });

  // Admin: create / process refund request (supports default 10% deduction or custom deductionAmount)
  router.post('/api/payments/refunds', async (req, res) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId');
    const reason = requireString(body.reason, 'reason', { min: 4, max: 500 });
    const status = body.status
      ? requireEnum(body.status, REFUND_STATUS, 'status')
      : REFUND_STATUS.PROCESSED;

    const result = await executeRefund({
      bookingRequestId,
      deductionAmountInput: body.deductionAmount,
      explicitAmountInput: body.amount,
      reason,
      status,
      admin,
      req,
    });
    sendJson(res, 201, { success: true, ...result });
  });

  // Invoice viewer (RBAC-checked)
  router.get('/api/invoices/:id', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const inv = db.prepare(`
      SELECT * FROM invoices WHERE id = ? OR number = ? OR booking_request_id = ?
    `).get(params.id, params.id, params.id);
    if (!inv) throw new AppError(404, 'Invoice not found');

    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(inv.booking_request_id);
    if (!hasRole(user, ROLES.SUPER_ADMIN) && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to view this invoice');
    }

    const customerRow = db.prepare('SELECT full_name AS fullName, email, company_name AS companyName, phone FROM profiles WHERE id = ?').get(booking.customer_id);
    const customer = customerRow
      ? { ...customerRow, phone: decryptField(customerRow.phone, { table: 'profiles', column: 'phone' }) }
      : null;
    const speaker = booking.selected_speaker_id
      ? db.prepare('SELECT display_name AS displayName, headline, city FROM speakers WHERE id = ?').get(booking.selected_speaker_id)
      : null;
    const payment = db.prepare('SELECT razorpay_payment_id AS razorpayPaymentId, razorpay_order_id AS razorpayOrderId, paid_at AS paidAt, method FROM payment_requests WHERE booking_request_id = ?').get(booking.id);

    sendJson(res, 200, {
      success: true,
      invoice: {
        id: inv.id,
        number: inv.number,
        status: inv.status,
        issueDate: inv.issue_date,
        subtotal: inv.subtotal,
        taxAmount: inv.tax_amount,
        discountAmount: inv.discount_amount,
        totalAmount: inv.total_amount,
        currency: inv.currency,
        bookingReference: booking.reference,
        eventName: booking.event_name,
        eventDate: booking.event_date,
        venueCity: booking.venue_city,
        customer,
        speaker,
        payment: payment || null,
      },
    });
  });
}
