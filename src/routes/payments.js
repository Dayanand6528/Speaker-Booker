import fs from 'node:fs';
import path from 'node:path';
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
import { hasPermission, isAnyAdmin, requirePermission } from '../utils/permissions.js';
import { checkRateLimit, logSecurityEvent } from '../utils/security.js';
import { sendPaymentLinkEmail } from '../utils/mailer.js';
import { dispatchTemplateEmail, getPlatformCareSettings } from '../utils/email-service.js';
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
      const canAdmin = isAnyAdmin(user) && (hasPermission(user, 'payments') || hasPermission(user, 'bookings') || hasPermission(user, 'refunds'));
      if (!canAdmin && booking.customer_id !== user.id) {
        throw new AppError(403, 'Not authorized');
      }
      const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
      if (!pr) throw new AppError(404, 'Payment request not found');
      const txns = db.prepare('SELECT * FROM payment_transactions WHERE payment_request_id = ? ORDER BY created_at DESC').all(pr.id);
      const attachments = db.prepare('SELECT id, file_name AS fileName, mime_type AS mimeType, size_bytes AS fileSize, kind, created_at AS createdAt FROM payment_attachments WHERE payment_request_id = ? ORDER BY created_at DESC').all(pr.id);
      const history = db.prepare(`
        SELECT h.id, h.from_status AS fromStatus, h.to_status AS toStatus, h.amount_received AS amountReceived,
               h.payment_method AS paymentMethod, h.transaction_reference AS transactionReference, h.remarks,
               h.created_at AS createdAt, p.full_name AS actorName
        FROM payment_verification_history h
        LEFT JOIN profiles p ON p.id = h.actor_id
        WHERE h.payment_request_id = ? ORDER BY h.created_at DESC
      `).all(pr.id);
      sendJson(res, 200, {
        success: true,
        paymentRequest: {
          ...pr,
          amountReceived: pr.amount_received ?? null,
          transactionReference: pr.transaction_reference || null,
          paymentDate: pr.payment_date || null,
          adminRemarks: pr.admin_remarks || null,
          verifiedAt: pr.verified_at || null,
          utrReference: decryptField(pr.utr_reference, { table: 'payment_requests', column: 'utr_reference' }) || null,
          utrSubmittedAt: pr.utr_submitted_at || null,
          attachments,
          verificationHistory: history,
        },
        transactions: txns,
      });
      return;
    }

    requirePermission(req, 'payments');
    const rows = db.prepare(`
      SELECT
        p.id, p.booking_request_id AS bookingRequestId, p.amount, p.amount_received AS amountReceived,
        p.currency, p.method, p.transaction_reference AS transactionReference, p.payment_date AS paymentDate,
        p.razorpay_order_id AS razorpayOrderId, p.razorpay_payment_id AS razorpayPaymentId,
        p.status, p.invoice_number AS invoiceNumber, p.is_sandbox AS isSandbox,
        p.utr_reference AS utrReference, p.utr_submitted_at AS utrSubmittedAt,
        p.verified_by_id AS verifiedById, p.verified_at AS verifiedAt, p.admin_remarks AS adminRemarks,
        p.paid_at AS paidAt, p.created_at AS createdAt,
        b.reference AS bookingReference, b.event_name AS eventName, b.status AS bookingStatus,
        pr.full_name AS customerName, pr.email AS customerEmail,
        vp.full_name AS verifiedByName,
        q.quotation_number AS quotationNumber,
        i.id AS invoiceId
      FROM payment_requests p
      JOIN booking_requests b ON b.id = p.booking_request_id
      JOIN profiles pr ON pr.id = b.customer_id
      LEFT JOIN profiles vp ON vp.id = p.verified_by_id
      LEFT JOIN quotations q ON q.booking_request_id = b.id
      LEFT JOIN invoices i ON i.booking_request_id = p.booking_request_id
      ORDER BY p.created_at DESC
    `).all().map((r) => ({
      ...r,
      utrReference: decryptField(r.utrReference, { table: 'payment_requests', column: 'utr_reference' }) || null,
      isSandbox: Boolean(r.isSandbox),
      hasInvoice: Boolean(r.invoiceId),
      attachments: db.prepare('SELECT id, file_name AS fileName, mime_type AS mimeType, size_bytes AS fileSize, kind, created_at AS createdAt FROM payment_attachments WHERE payment_request_id = ? ORDER BY created_at DESC').all(r.id),
      verificationHistory: db.prepare(`
        SELECT h.id, h.from_status AS fromStatus, h.to_status AS toStatus, h.amount_received AS amountReceived,
               h.payment_method AS paymentMethod, h.transaction_reference AS transactionReference, h.remarks,
               h.created_at AS createdAt, p.full_name AS actorName
        FROM payment_verification_history h
        LEFT JOIN profiles p ON p.id = h.actor_id
        WHERE h.payment_request_id = ? ORDER BY h.created_at DESC
      `).all(r.id),
    }));

    const instructionRequests = db.prepare(`
      SELECT pir.id, pir.booking_request_id AS bookingRequestId, pir.quotation_id AS quotationId,
             COALESCE(q.quotation_number, p.invoice_number) AS quotationNumber,
             pir.expected_amount AS amountPayable, pir.customer_care_email AS customerCareEmail,
             pir.status, pir.email_sent_at AS sentAt, pir.created_at AS createdAt,
             b.reference AS bookingReference, b.event_name AS eventName,
             pr.full_name AS customerName, pr.email AS customerEmail
      FROM payment_instruction_requests pir
      JOIN booking_requests b ON b.id = pir.booking_request_id
      JOIN profiles pr ON pr.id = pir.customer_id
      LEFT JOIN quotations q ON q.id = pir.quotation_id
      LEFT JOIN payment_requests p ON p.booking_request_id = pir.booking_request_id
      ORDER BY pir.created_at DESC
      LIMIT 100
    `).all();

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

    sendJson(res, 200, { success: true, payments: rows, refunds, instructionRequests, transactions, paymentMode: 'manual_verification' });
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
    const canView = (isAnyAdmin(user) && (hasPermission(user, 'payments') || hasPermission(user, 'bookings'))) || booking.customer_id === user.id;
    if (!canView) {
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

  // ═══════════════════════════════════════════════════════════════════════
  // MANUAL PAYMENT COORDINATION, PROOF UPLOADS & REFUND MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════

  const PRIVATE_PROOFS_DIR = path.join(config.uploadsDir, 'private-proofs');

  function savePrivateAttachment({ dataUrl, fileName, kind, ownerId, paymentRequestId = null, refundRequestId = null }) {
    const match = String(dataUrl || '').match(/^data:(image\/(png|jpeg|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw new AppError(400, 'Only PNG, JPEG, WebP images or PDF documents are allowed.');
    }
    const mime = match[1];
    const buffer = Buffer.from(match[3], 'base64');
    if (buffer.length > 5 * 1024 * 1024) {
      throw new AppError(413, 'Attachment exceeds 5 MB limit.');
    }
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isWebp = buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
    const isPdf = buffer.length >= 5 && buffer.slice(0, 5).toString('ascii') === '%PDF-';
    if ((mime === 'image/png' && !isPng) || (mime === 'image/jpeg' && !isJpeg) || (mime === 'image/webp' && !isWebp) || (mime === 'application/pdf' && !isPdf)) {
      throw new AppError(400, 'Attachment bytes do not match declared file format.');
    }

    const ext = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.pdf';
    const safeName = String(fileName || `proof${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const id = uuid();
    const storageKey = `${id}${ext}`;
    fs.mkdirSync(PRIVATE_PROOFS_DIR, { recursive: true });
    fs.writeFileSync(path.join(PRIVATE_PROOFS_DIR, storageKey), buffer);

    return { id, storageKey, safeName, mime, fileSize: buffer.length, kind, ownerId, paymentRequestId, refundRequestId };
  }

  // Customer clicks "Request Payment Instructions" after accepting a quotation
  router.post('/api/bookings/:id/request-payment-instructions', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`pay:instr:${user.id}`, { max: 15, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/bookings/request-payment-instructions' });

    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ? OR reference = ?').get(params.id, params.id);
    if (!booking) throw new AppError(404, 'Booking not found');
    const canAct = booking.customer_id === user.id || (isAnyAdmin(user) && hasPermission(user, 'bookings'));
    if (!canAct) throw new AppError(403, 'Not authorized');

    if (['REJECTED', 'BOOKING_CANCELLED', 'REFUNDED'].includes(booking.status)) {
      throw new AppError(400, `Cannot request payment instructions for a ${booking.status.replace(/_/g, ' ')} booking.`);
    }

    const quotation = db.prepare('SELECT * FROM quotations WHERE booking_request_id = ? ORDER BY created_at DESC LIMIT 1').get(booking.id);
    if (quotation && quotation.status !== 'Accepted') {
      throw new AppError(400, 'Please accept the quotation before requesting payment instructions.');
    }

    const amountPayable = Number(quotation?.final_amount || booking.final_amount || booking.agreed_amount || 0);
    if (amountPayable <= 0) {
      throw new AppError(400, 'No finalized quotation amount found for this booking.');
    }

    const care = getPlatformCareSettings(db);
    const now = nowIso();
    const instrId = uuid();
    let pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(booking.id);

    runInTransaction((tx) => {
      if (!pr) {
        const prId = uuid();
        const invoiceNumber = generateInvoiceNumber();
        tx.prepare(`
          INSERT INTO payment_requests (
            id, booking_request_id, quotation_id, expected_amount, amount, currency, method, status, invoice_number,
            notes, is_sandbox, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'BANK_TRANSFER', 'PENDING', ?, ?, 0, ?, ?)
        `).run(
          prId,
          booking.id,
          quotation?.id || null,
          amountPayable,
          amountPayable,
          booking.currency || 'INR',
          invoiceNumber,
          `Manual payment coordinated via Customer Care for ${booking.event_name}`,
          now,
          now
        );
        pr = tx.prepare('SELECT * FROM payment_requests WHERE id = ?').get(prId);
        tx.prepare('UPDATE booking_requests SET payment_request_id = ?, final_amount = ?, updated_at = ? WHERE id = ?')
          .run(prId, amountPayable, now, booking.id);
      }

      tx.prepare(`
        INSERT INTO payment_instruction_requests (
          id, booking_request_id, quotation_id, customer_id,
          expected_amount, currency, customer_care_email, customer_care_phone,
          organization_name, accepted_methods, instructions, status, email_sent_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SENT', ?, ?, ?)
      `).run(
        instrId,
        booking.id,
        quotation?.id || null,
        booking.customer_id,
        amountPayable,
        booking.currency || 'INR',
        care.customerCareEmail,
        care.customerCarePhone,
        care.organizationName,
        care.acceptedPaymentMethods,
        care.paymentInstructions,
        now,
        now,
        now
      );

      if (['QUOTATION_ACCEPTED', 'AWAITING_PAYMENT_INSTRUCTIONS', 'SUBMITTED', 'SPEAKER_IDENTIFIED'].includes(booking.status)) {
        tx.prepare('UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?')
          .run(BOOKING_STATUS.PAYMENT_PENDING, booking.status, now, now, booking.id);
        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.PAYMENT_PENDING,
          actorRole: user.role,
          actorId: user.id,
          reason: 'Customer requested payment instructions (manual coordination email dispatched).',
        });
      }

      notifyAdmins(tx, {
        bookingRequestId: booking.id,
        type: NOTIFICATION_TYPE.PAYMENT_REQUESTED,
        title: `Payment instructions requested: ${booking.reference}`,
        body: `Customer requested manual payment coordination for ₹${amountPayable.toLocaleString('en-IN')}.`,
      }, { permission: 'payments' });
    });

    const customer = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id);
    const emailRes = customer?.email
      ? await dispatchTemplateEmail({
          templateKey: 'payment_instructions',
          to: customer.email,
          recipientName: customer.fullName,
          referenceType: 'payment_instruction_request',
          referenceId: instrId,
          idempotencyKey: `pay_instr:${booking.id}:${new Date().toISOString().slice(0, 13)}`,
          variables: {
            customerName: customer.fullName,
            bookingReference: booking.reference,
            quotationNumber: quotation?.quotation_number || pr.invoice_number,
            amountPayable: `INR ${amountPayable.toLocaleString('en-IN')}`,
          },
          db,
        })
      : { skipped: true };

    sendJson(res, 201, {
      success: true,
      instructionRequestId: instrId,
      paymentId: pr.id,
      emailStatus: emailRes.status || 'LOGGED',
      customerCare: {
        organizationName: care.organizationName,
        email: care.customerCareEmail,
        phone: care.customerCarePhone,
        supportHours: care.supportHours,
        acceptedMethods: care.acceptedPaymentMethods,
      },
      message: `Payment instructions and customer-care contact details have been sent to ${customer?.email || 'your registered email'}.`,
    });
  });

  // Customer/Admin: upload private payment proof attachment (NEVER auto-marks paid!)
  router.post('/api/payments/:id/upload-proof', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`pay:proof:${user.id}`, { max: 15, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/payments/upload-proof' });

    const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ? OR booking_request_id = ?').get(params.id, params.id);
    if (!pr) throw new AppError(404, 'Payment record not found');
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'payments');
    if (!isAdmin && booking.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to upload proof for this payment');
    }
    if (pr.status === 'CAPTURED' || pr.status === 'REFUNDED') {
      throw new AppError(400, `Cannot upload new proof while payment is ${pr.status}`);
    }

    const body = await readJsonBody(req, 7.5 * 1024 * 1024);
    const transactionReference = optionalString(body.transactionReference, 'transactionReference', 120);
    const paymentMethod = optionalString(body.paymentMethod, 'paymentMethod', 60);
    const paymentDate = optionalString(body.paymentDate, 'paymentDate', 30);
    const note = optionalString(body.note, 'note', 500);

    let attachment = null;
    if (body.dataUrl) {
      attachment = savePrivateAttachment({
        dataUrl: body.dataUrl,
        fileName: body.fileName || 'payment-proof',
        kind: 'payment_proof',
        ownerId: user.id,
        paymentRequestId: pr.id,
      });
    } else if (!transactionReference) {
      throw new AppError(400, 'Please enter a transaction reference or attach a payment proof file.');
    }

    const now = nowIso();
    runInTransaction((tx) => {
      if (attachment) {
        tx.prepare(`
          INSERT INTO payment_attachments (id, payment_request_id, booking_request_id, uploaded_by_id, file_name, file_path, mime_type, size_bytes, kind, is_private, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'payment_proof', 1, ?)
        `).run(attachment.id, pr.id, booking.id, user.id, attachment.safeName, attachment.storageKey, attachment.mime, attachment.fileSize, now);
      }

      const prevStatus = pr.status;
      tx.prepare(`
        UPDATE payment_requests
        SET status = 'UNDER_VERIFICATION',
            method = COALESCE(?, method),
            transaction_reference = COALESCE(?, transaction_reference),
            payment_date = COALESCE(?, payment_date),
            updated_at = ?
        WHERE id = ?
      `).run(paymentMethod, transactionReference, paymentDate, now, pr.id);

      tx.prepare(`
        INSERT INTO payment_verification_history (
          id, payment_request_id, from_status, to_status, payment_method, transaction_reference,
          actor_id, actor_role, remarks, created_at
        ) VALUES (?, ?, ?, 'UNDER_VERIFICATION', ?, ?, ?, ?, ?, ?)
      `).run(uuid(), pr.id, prevStatus, paymentMethod, transactionReference, user.id, user.role, note || 'Payment proof submitted for manual verification (not yet verified).', now);

      if (['PAYMENT_REQUESTED', 'PAYMENT_PENDING', 'QUOTATION_ACCEPTED', 'AWAITING_PAYMENT_INSTRUCTIONS'].includes(booking.status)) {
        tx.prepare('UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?')
          .run(BOOKING_STATUS.PAYMENT_VERIFICATION, booking.status, now, now, booking.id);
        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.PAYMENT_VERIFICATION,
          actorRole: user.role,
          actorId: user.id,
          reason: `Payment proof submitted${transactionReference ? ` (Ref: ${transactionReference})` : ''}. Pending manual Admin verification.`,
        });
      }

      notifyAdmins(tx, {
        bookingRequestId: booking.id,
        type: NOTIFICATION_TYPE.PAYMENT_RECEIVED,
        title: `Payment proof uploaded: ${booking.reference}`,
        body: `${user.fullName} submitted payment proof${transactionReference ? ` (Ref: ${transactionReference})` : ''}. Please verify manually.`,
      }, { permission: 'payments' });
    });

    const customer = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id);
    if (customer?.email) {
      await dispatchTemplateEmail({
        templateKey: 'payment_verification_pending',
        to: customer.email,
        recipientName: customer.fullName,
        referenceType: 'payment_request',
        referenceId: pr.id,
        idempotencyKey: `pay_proof:${pr.id}:${attachment?.id || transactionReference || now.slice(0, 16)}`,
        variables: {
          customerName: customer.fullName,
          bookingReference: booking.reference,
          transactionReference: transactionReference || 'Attachment uploaded',
        },
        db,
      });
    }

    sendJson(res, 200, {
      success: true,
      status: 'UNDER_VERIFICATION',
      attachmentId: attachment?.id || null,
      message: 'Payment proof submitted. Our team will manually verify it before confirming your booking.',
    });
  });

  // Secure authenticated download for private payment/refund proof attachments
  router.get('/api/payments/attachments/:id', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const att = db.prepare('SELECT * FROM payment_attachments WHERE id = ?').get(params.id);
    if (!att) throw new AppError(404, 'Attachment not found');

    let isOwner = att.uploaded_by_id === user.id;
    if (!isOwner && att.payment_request_id) {
      const b = db.prepare('SELECT b.customer_id FROM booking_requests b JOIN payment_requests p ON p.booking_request_id = b.id WHERE p.id = ?').get(att.payment_request_id);
      if (b && b.customer_id === user.id) isOwner = true;
    }
    if (!isOwner && att.refund_request_id) {
      const r = db.prepare('SELECT requested_by_id FROM refund_requests WHERE id = ?').get(att.refund_request_id);
      if (r && r.requested_by_id === user.id) isOwner = true;
    }
    const isAdmin = isAnyAdmin(user) && (hasPermission(user, 'payments') || hasPermission(user, 'refunds'));
    if (!isOwner && !isAdmin) {
      throw new AppError(403, 'Not authorized to view this private attachment.');
    }

    const fullPath = path.join(PRIVATE_PROOFS_DIR, path.basename(att.file_path));
    if (!fs.existsSync(fullPath)) {
      throw new AppError(404, 'Attachment file is missing on server storage.');
    }
    const bytes = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': att.mime_type || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${String(att.file_name).replace(/["\r\n]/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.end(bytes);
  });

  // Admin/Sub-Admin ('payments'): manually verify & update payment status with immutable audit history
  router.post('/api/payments/:id/verify-status', async (req, res, { params }) => {
    const admin = requirePermission(req, 'payments');
    const db = getDb();
    const ip = getClientIp(req);
    const body = await readJsonBody(req);

    const pr = db.prepare('SELECT * FROM payment_requests WHERE id = ? OR booking_request_id = ?').get(params.id, params.id);
    if (!pr) throw new AppError(404, 'Payment record not found');
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);
    if (!booking) throw new AppError(404, 'Linked booking not found');

    const status = requireEnum(body.status, ['PENDING', 'UNDER_VERIFICATION', 'CAPTURED', 'PARTIALLY_PAID', 'FAILED', 'DISPUTED', 'PROOF_REQUESTED'], 'status');
    const amountReceived = body.amountReceived !== undefined && body.amountReceived !== '' ? Number(body.amountReceived) : (status === 'CAPTURED' ? Number(pr.amount) : pr.amount_received);
    if (amountReceived !== null && amountReceived !== undefined && (!Number.isFinite(amountReceived) || amountReceived < 0)) {
      throw new AppError(400, 'Amount received must be a non-negative number.');
    }
    const paymentMethod = optionalString(body.paymentMethod, 'paymentMethod', 60) || pr.method || 'BANK_TRANSFER';
    const transactionReference = optionalString(body.transactionReference, 'transactionReference', 120) || pr.transaction_reference || null;
    const paymentDate = optionalString(body.paymentDate, 'paymentDate', 30) || pr.payment_date || null;
    const remarks = optionalString(body.remarks, 'remarks', 1000) || null;
    const confirmBooking = body.confirmBooking !== false;
    const now = nowIso();

    runInTransaction((tx) => {
      const prevStatus = pr.status;
      tx.prepare(`
        UPDATE payment_requests
        SET status = ?, amount_received = ?, method = ?, transaction_reference = ?,
            payment_date = ?, admin_remarks = ?,
            verified_by_id = ?, verified_at = ?,
            paid_at = CASE WHEN ? = 'CAPTURED' THEN COALESCE(paid_at, ?) ELSE paid_at END,
            updated_at = ?
        WHERE id = ?
      `).run(status, amountReceived ?? null, paymentMethod, transactionReference, paymentDate, remarks, admin.id, now, status, now, now, pr.id);

      tx.prepare(`
        INSERT INTO payment_verification_history (
          id, payment_request_id, from_status, to_status, amount_received,
          payment_method, transaction_reference, actor_id, actor_role, remarks, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(uuid(), pr.id, prevStatus, status, amountReceived ?? null, paymentMethod, transactionReference, admin.id, admin.role, remarks || `Status set to ${status} by ${admin.fullName}`, now);

      if (status === 'CAPTURED') {
        // Ensure invoice exists for verified manual payment
        let inv = tx.prepare('SELECT * FROM invoices WHERE booking_request_id = ?').get(booking.id);
        if (!inv) {
          const invId = uuid();
          const q = tx.prepare('SELECT speaker_fee, travel_charges, accommodation_charges, other_charges, tax_amount, final_amount FROM quotations WHERE booking_request_id = ? ORDER BY created_at DESC LIMIT 1').get(booking.id);
          const subtotal = q ? Number(q.speaker_fee + q.travel_charges + q.accommodation_charges + q.other_charges) : Number(pr.amount);
          const taxAmt = q ? Number(q.tax_amount) : 0;
          const totalAmt = Number(pr.amount);
          tx.prepare(`
            INSERT INTO invoices (id, booking_request_id, number, status, issue_date, subtotal, tax_amount, discount_amount, total_amount, currency, metadata_json)
            VALUES (?, ?, ?, 'PAID', ?, ?, ?, 0, ?, ?, ?)
          `).run(invId, booking.id, pr.invoice_number, now, subtotal, taxAmt, totalAmt, pr.currency || 'INR', JSON.stringify({ eventName: booking.event_name, mode: 'manual_verification' }));
          inv = tx.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
        } else {
          tx.prepare("UPDATE invoices SET status = 'PAID' WHERE id = ?").run(inv.id);
        }

        const nextBookingStatus = confirmBooking ? BOOKING_STATUS.BOOKING_CONFIRMED : BOOKING_STATUS.PAYMENT_VERIFIED;
        tx.prepare(`
          UPDATE booking_requests
          SET status = ?, previous_status = ?, status_changed_at = ?,
              confirmed_at = CASE WHEN ? = 'BOOKING_CONFIRMED' THEN COALESCE(confirmed_at, ?) ELSE confirmed_at END,
              confirmed_by_id = CASE WHEN ? = 'BOOKING_CONFIRMED' THEN ? ELSE confirmed_by_id END,
              invoice_id = ?, updated_at = ?
          WHERE id = ?
        `).run(nextBookingStatus, booking.status, now, nextBookingStatus, now, nextBookingStatus, admin.id, inv.id, now, booking.id);

        if (confirmBooking && booking.selected_speaker_id) {
          tx.prepare('UPDATE speakers SET booking_count = booking_count + 1, updated_at = ? WHERE id = ?').run(now, booking.selected_speaker_id);
        }

        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: nextBookingStatus,
          actorRole: admin.role,
          actorId: admin.id,
          reason: `Payment manually verified as Successfully Paid by ${admin.fullName}${transactionReference ? ` (Ref: ${transactionReference})` : ''}${confirmBooking ? ' — Booking Confirmed.' : '.'}`,
        });
      } else if (['PROOF_REQUESTED', 'UNDER_VERIFICATION'].includes(status)) {
        tx.prepare('UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?')
          .run(BOOKING_STATUS.PAYMENT_VERIFICATION, booking.status, now, now, booking.id);
      }

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: `PAYMENT_STATUS_${status}`,
        resource: 'payment_request',
        resourceId: pr.id,
        before: { status: prevStatus },
        after: { status, amountReceived, paymentMethod, transactionReference, remarks, confirmBooking },
        ipAddress: ip,
        userAgent: req.headers['user-agent'] || null,
      });
    });

    const customer = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id);
    if (customer?.email) {
      if (status === 'CAPTURED') {
        await dispatchTemplateEmail({
          templateKey: 'payment_verified',
          to: customer.email,
          recipientName: customer.fullName,
          referenceType: 'payment_request',
          referenceId: pr.id,
          idempotencyKey: `pay_ver:${pr.id}:${now.slice(0, 16)}`,
          variables: {
            customerName: customer.fullName,
            bookingReference: booking.reference,
            amountReceived: `INR ${Number(amountReceived ?? pr.amount).toLocaleString('en-IN')}`,
            transactionReference: transactionReference || pr.invoice_number,
          },
          db,
        });
        if (confirmBooking) {
          const sp = booking.selected_speaker_id ? db.prepare('SELECT display_name FROM speakers WHERE id = ?').get(booking.selected_speaker_id) : null;
          await dispatchTemplateEmail({
            templateKey: 'booking_confirmation',
            to: customer.email,
            recipientName: customer.fullName,
            referenceType: 'booking',
            referenceId: booking.id,
            idempotencyKey: `bkg_confirm:${booking.id}`,
            variables: {
              customerName: customer.fullName,
              bookingReference: booking.reference,
              speakerName: sp?.display_name || 'Assigned Speaker',
              eventName: booking.event_name,
              eventDate: booking.event_date,
              eventLocation: [booking.venue_city, booking.venue_state].filter(Boolean).join(', ') || 'India',
            },
            db,
          });
        }
      } else if (status === 'PROOF_REQUESTED') {
        await dispatchTemplateEmail({
          templateKey: 'payment_verification_pending',
          to: customer.email,
          recipientName: customer.fullName,
          referenceType: 'payment_request',
          referenceId: pr.id,
          idempotencyKey: `pay_moreproof:${pr.id}:${now.slice(0, 16)}`,
          variables: {
            customerName: customer.fullName,
            bookingReference: booking.reference,
            transactionReference: remarks || 'Additional payment proof requested by Accounts.',
          },
          db,
        });
      }
    }

    sendJson(res, 200, {
      success: true,
      status,
      payment: db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(pr.id),
      bookingStatus: db.prepare('SELECT status FROM booking_requests WHERE id = ?').get(booking.id)?.status,
    });
  });

  // ── Dedicated Refund Management Endpoints (preserve original payment records!)
  router.get('/api/refunds', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'refunds');

    const rows = isAdmin
      ? db.prepare(`
          SELECT r.*, b.reference AS bookingReference, b.event_name AS eventName,
                 pr.full_name AS customerName, pr.email AS customerEmail,
                 pay.id AS paymentId, pay.amount AS paidAmount, pay.status AS paymentStatus,
                 pay.invoice_number AS invoiceNumber,
                 ap.full_name AS assignedAdminName
          FROM refund_requests r
          JOIN booking_requests b ON b.id = r.booking_request_id
          JOIN profiles pr ON pr.id = b.customer_id
          LEFT JOIN payment_requests pay ON pay.booking_request_id = r.booking_request_id
          LEFT JOIN profiles ap ON ap.id = r.assigned_admin_id
          ORDER BY r.created_at DESC
        `).all()
      : db.prepare(`
          SELECT r.*, b.reference AS bookingReference, b.event_name AS eventName,
                 pr.full_name AS customerName, pr.email AS customerEmail,
                 pay.id AS paymentId, pay.amount AS paidAmount, pay.status AS paymentStatus,
                 pay.invoice_number AS invoiceNumber,
                 NULL AS assignedAdminName
          FROM refund_requests r
          JOIN booking_requests b ON b.id = r.booking_request_id
          JOIN profiles pr ON pr.id = b.customer_id
          LEFT JOIN payment_requests pay ON pay.booking_request_id = r.booking_request_id
          WHERE b.customer_id = ?
          ORDER BY r.created_at DESC
        `).all(user.id);

    const formatted = rows.map((r) => ({
      id: r.id,
      bookingRequestId: r.booking_request_id,
      bookingReference: r.bookingReference,
      eventName: r.eventName,
      paymentId: r.payment_id || r.paymentId || null,
      invoiceNumber: r.invoiceNumber || null,
      customerName: r.customerName,
      customerEmail: r.customerEmail,
      grossAmount: Number(r.gross_amount ?? r.paidAmount ?? 0),
      paidAmount: Number(r.paidAmount ?? r.gross_amount ?? 0),
      requestedAmount: Number(r.requested_amount ?? r.amount ?? 0),
      approvedAmount: r.approved_amount !== null && r.approved_amount !== undefined ? Number(r.approved_amount) : null,
      amount: Number(r.amount || 0),
      currency: r.currency || 'INR',
      reason: r.reason,
      description: r.description || null,
      refundTxnRef: r.refund_txn_ref || r.provider_refund_id || null,
      adminNotes: isAdmin ? (r.admin_notes || null) : null,
      assignedAdminName: r.assignedAdminName || null,
      status: r.status,
      approvedAt: r.approved_at || null,
      processedAt: r.processed_at || null,
      createdAt: r.created_at,
      attachments: db.prepare('SELECT id, file_name AS fileName, mime_type AS mimeType, size_bytes AS fileSize, created_at AS createdAt FROM payment_attachments WHERE refund_request_id = ? ORDER BY created_at DESC').all(r.id),
      statusHistory: db.prepare(`
        SELECT h.id, h.from_status AS fromStatus, h.to_status AS toStatus, h.remarks, h.created_at AS createdAt, p.full_name AS actorName
        FROM refund_status_history h
        LEFT JOIN profiles p ON p.id = h.actor_id
        WHERE h.refund_request_id = ? ORDER BY h.created_at DESC
      `).all(r.id),
    }));

    sendJson(res, 200, { success: true, refunds: formatted });
  });

  // Customer submits refund request linked to booking + payment
  router.post('/api/refunds/request', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`refund:req:${user.id}`, { max: 10, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/refunds/request' });

    const body = await readJsonBody(req, 7.5 * 1024 * 1024);
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId');
    const reason = requireString(body.reason, 'reason', { min: 4, max: 300 });
    const description = optionalString(body.description, 'description', 1500);
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ? OR reference = ?').get(bookingRequestId, bookingRequestId);
    if (!booking) throw new AppError(404, 'Booking not found');
    if (booking.customer_id !== user.id && !(isAnyAdmin(user) && hasPermission(user, 'refunds'))) {
      throw new AppError(403, 'Not authorized to request a refund for this booking.');
    }

    const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(booking.id);
    if (!pr) throw new AppError(400, 'No payment record is linked to this booking.');
    const grossAmount = Number(pr.amount_received || pr.amount || booking.final_amount || 0);
    const requestedAmount = body.requestedAmount !== undefined && body.requestedAmount !== ''
      ? requirePositiveNumber(body.requestedAmount, 'requestedAmount')
      : grossAmount;
    if (requestedAmount > Number(pr.amount)) {
      throw new AppError(400, `Requested refund cannot exceed paid amount (INR ${Number(pr.amount).toLocaleString('en-IN')}).`);
    }

    let attachment = null;
    const refundId = uuid();
    if (body.dataUrl) {
      attachment = savePrivateAttachment({
        dataUrl: body.dataUrl,
        fileName: body.fileName || 'refund-support',
        kind: 'refund_proof',
        ownerId: user.id,
        refundRequestId: refundId,
      });
    }

    const now = nowIso();
    runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO refund_requests (
          id, booking_request_id, payment_id, gross_amount, requested_amount,
          cancellation_fee, amount, currency, reason, description, requested_by_id,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'REQUESTED', ?, ?)
      `).run(refundId, booking.id, pr.id, Number(pr.amount), requestedAmount, requestedAmount, booking.currency || 'INR', reason, description, user.id, now, now);

      if (attachment) {
        tx.prepare(`
          INSERT INTO payment_attachments (id, refund_request_id, booking_request_id, uploaded_by_id, file_name, file_path, mime_type, size_bytes, kind, is_private, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'refund_proof', 1, ?)
        `).run(attachment.id, refundId, booking.id, user.id, attachment.safeName, attachment.storageKey, attachment.mime, attachment.fileSize, now);
      }

      tx.prepare(`
        INSERT INTO refund_status_history (id, refund_request_id, from_status, to_status, actor_id, actor_role, remarks, created_at)
        VALUES (?, ?, NULL, 'REQUESTED', ?, ?, ?, ?)
      `).run(uuid(), refundId, user.id, user.role, `${reason}${description ? ` — ${description}` : ''}`, now);

      if (!['REFUNDED', 'REJECTED'].includes(booking.status)) {
        tx.prepare('UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?')
          .run(BOOKING_STATUS.REFUND_REQUESTED, booking.status, now, now, booking.id);
        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.REFUND_REQUESTED,
          actorRole: user.role,
          actorId: user.id,
          reason: `Refund requested (INR ${requestedAmount.toLocaleString('en-IN')}): ${reason}`,
        });
      }

      notifyAdmins(tx, {
        bookingRequestId: booking.id,
        type: NOTIFICATION_TYPE.GENERAL,
        title: `New refund request: ${booking.reference}`,
        body: `${user.fullName} requested ₹${requestedAmount.toLocaleString('en-IN')}. Reason: ${reason}`,
      }, { permission: 'refunds' });
    });

    const customer = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id);
    if (customer?.email) {
      await dispatchTemplateEmail({
        templateKey: 'refund_request_ack',
        to: customer.email,
        recipientName: customer.fullName,
        referenceType: 'refund_request',
        referenceId: refundId,
        idempotencyKey: `rfnd_ack:${refundId}`,
        variables: {
          customerName: customer.fullName,
          bookingReference: booking.reference,
          requestedAmount: `INR ${requestedAmount.toLocaleString('en-IN')}`,
          reason,
        },
        db,
      });
    }

    sendJson(res, 201, { success: true, id: refundId, status: 'REQUESTED', message: 'Refund request submitted for manual review.' });
  });

  // Admin/Sub-Admin ('refunds'): review, approve, reject, record txn ref, complete manual refund (NEVER deletes original payment!)
  router.patch('/api/refunds/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'refunds');
    const db = getDb();
    const row = db.prepare('SELECT * FROM refund_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Refund request not found');
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(row.booking_request_id);
    const body = await readJsonBody(req);

    const status = requireEnum(body.status, ['REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'PROCESSING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED'], 'status');
    const adminNotes = optionalString(body.adminNotes, 'adminNotes', 1000);
    if (status === 'REJECTED' && !adminNotes) {
      throw new AppError(400, 'Please provide a reason when rejecting a refund request.');
    }
    const grossBase = Number(row.gross_amount || row.requested_amount || 0);
    const rawApproved = body.approvedAmount !== undefined && body.approvedAmount !== ''
      ? Number(body.approvedAmount)
      : (row.approved_amount ?? row.requested_amount ?? row.amount);
    if (rawApproved !== null && (!Number.isFinite(rawApproved) || rawApproved < 0 || rawApproved > grossBase)) {
      throw new AppError(400, 'Approved refund amount cannot exceed the original payment amount.');
    }
    const approvedAmount = rawApproved === null ? null : Math.round((rawApproved + Number.EPSILON) * 100) / 100;
    const derivedFee = approvedAmount === null ? 0 : Math.max(0, Math.round((grossBase - approvedAmount + Number.EPSILON) * 100) / 100);
    const refundTxnRef = optionalString(body.refundTxnRef, 'refundTxnRef', 120) || row.refund_txn_ref || null;
    const assignedAdminId = body.assignedAdminId !== undefined ? (body.assignedAdminId || null) : (row.assigned_admin_id || admin.id);
    const now = nowIso();

    runInTransaction((tx) => {
      const prevStatus = row.status;
      tx.prepare(`
        UPDATE refund_requests
        SET status = ?, approved_amount = ?, cancellation_fee = ?, amount = COALESCE(?, amount),
            refund_txn_ref = ?, admin_notes = COALESCE(?, admin_notes),
            assigned_admin_id = ?,
            approved_by_id = CASE WHEN ? IN ('APPROVED','PARTIALLY_REFUNDED','REFUNDED') THEN ? ELSE approved_by_id END,
            approved_at = CASE WHEN ? IN ('APPROVED','PARTIALLY_REFUNDED','REFUNDED') THEN COALESCE(approved_at, ?) ELSE approved_at END,
            processed_at = CASE WHEN ? IN ('PARTIALLY_REFUNDED','REFUNDED') THEN COALESCE(processed_at, ?) ELSE processed_at END,
            updated_at = ?
        WHERE id = ?
      `).run(status, approvedAmount, derivedFee, approvedAmount, refundTxnRef, adminNotes, assignedAdminId, status, admin.id, status, now, status, now, now, row.id);

      tx.prepare(`
        INSERT INTO refund_status_history (id, refund_request_id, from_status, to_status, actor_id, actor_role, remarks, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(uuid(), row.id, prevStatus, status, admin.id, admin.role, adminNotes || `Refund status updated to ${status}${refundTxnRef ? ` (Ref: ${refundTxnRef})` : ''}`, now);

      // Update booking status while preserving original payment_requests record intact!
      if (booking && (status === 'REFUNDED' || status === 'PARTIALLY_REFUNDED')) {
        const bStatus = status === 'REFUNDED' ? BOOKING_STATUS.REFUNDED : BOOKING_STATUS.PARTIALLY_REFUNDED;
        tx.prepare('UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?')
          .run(bStatus, booking.status, now, now, booking.id);
        recordStatusHistory(tx, {
          bookingRequestId: booking.id,
          fromStatus: booking.status,
          toStatus: bStatus,
          actorRole: admin.role,
          actorId: admin.id,
          reason: `Manual refund ${status === 'REFUNDED' ? 'completed' : 'partially completed'} (INR ${Number(approvedAmount).toLocaleString('en-IN')}${refundTxnRef ? `, Ref: ${refundTxnRef}` : ''}). Original payment record preserved.`,
        });
      }

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: `REFUND_STATUS_${status}`,
        resource: 'refund_request',
        resourceId: row.id,
        before: { status: prevStatus },
        after: { status, approvedAmount, refundTxnRef, adminNotes },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    const customer = booking ? db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(booking.customer_id) : null;
    if (customer?.email) {
      const tpl = status === 'APPROVED' ? 'refund_approved' : status === 'REJECTED' ? 'refund_rejected' : ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(status) ? 'refund_completed' : null;
      if (tpl) {
        await dispatchTemplateEmail({
          templateKey: tpl,
          to: customer.email,
          recipientName: customer.fullName,
          referenceType: 'refund_request',
          referenceId: row.id,
          idempotencyKey: `rfnd_${tpl}:${row.id}:${now.slice(0, 16)}`,
          variables: {
            customerName: customer.fullName,
            bookingReference: booking.reference,
            approvedAmount: `INR ${Number(approvedAmount || 0).toLocaleString('en-IN')}`,
            refundTxnRef: refundTxnRef || 'Pending',
            adminNotes: adminNotes || '',
          },
          db,
        });
      }
    }

    sendJson(res, 200, { success: true, status, approvedAmount, refundTxnRef });
  });
}
