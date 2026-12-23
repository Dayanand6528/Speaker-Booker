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
  const auth = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: Math.round(amount * 100),
      currency,
      receipt,
      notes,
    }),
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new AppError(502, `Razorpay order creation failed: ${errText}`);
  }
  const data = await response.json();
  return { ...data, isSandbox: false };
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
        r.amount, r.currency, r.reason,
        r.status, r.approved_at AS approvedAt, r.processed_at AS processedAt, r.created_at AS createdAt,
        b.reference AS bookingReference, b.event_name AS eventName
      FROM refund_requests r
      JOIN booking_requests b ON b.id = r.booking_request_id
      ORDER BY r.created_at DESC
    `).all();

    const transactions = db.prepare(`
      SELECT
        t.id, t.provider, t.provider_txn_id AS providerTxnId, t.provider_order_id AS providerOrderId,
        t.event, t.amount, t.currency, t.status, t.verified, t.verified_at AS verifiedAt, t.created_at AS createdAt,
        p.invoice_number AS invoiceNumber, b.reference AS bookingReference
      FROM payment_transactions t
      JOIN payment_requests p ON p.id = t.payment_request_id
      JOIN booking_requests b ON b.id = p.booking_request_id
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

    const result = runInTransaction((tx) =>
      markPaymentCaptured(tx, {
        paymentRequest: pr,
        razorpayOrderId,
        razorpayPaymentId,
        rawEvent: { source: 'client_verify', razorpayOrderId, razorpayPaymentId },
        idempotencyKey: `verify:${razorpayOrderId}:${razorpayPaymentId}`,
        actorRole: user.role,
        actorId: user.id,
      })
    );

    sendJson(res, 200, { success: true, ...result });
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

  // Admin ONLY: manually verify a QR / bank transfer receipt
  router.post('/api/payments/:id/admin-verify-manual', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();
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
    const suppliedUtr = optionalString(body.utrReference, 'utrReference', 40);
    const ref = suppliedUtr !== null ? suppliedUtr.trim() : (existingUtrPlain || '');
    if (!/^\d{12}$/.test(ref)) {
      throw new AppError(400, 'A valid fixed 12-digit numeric UPI UTR / RRN number is required to verify payment.');
    }
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(pr.booking_request_id);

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
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
      return captured;
    });

    sendJson(res, 200, { success: true, ...result });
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

  // Admin: create / process refund request
  router.post('/api/payments/refunds', async (req, res) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId');
    const amount = requirePositiveNumber(body.amount, 'amount');
    const reason = requireString(body.reason, 'reason', { min: 4, max: 500 });
    const status = body.status
      ? requireEnum(body.status, REFUND_STATUS, 'status')
      : REFUND_STATUS.PROCESSED;

    const db = getDb();
    const booking = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(bookingRequestId);
    if (!booking) throw new AppError(404, 'Booking not found');
    const pr = db.prepare('SELECT amount, status FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
    if (pr && amount > Number(pr.amount)) {
      throw new AppError(400, `Refund amount cannot exceed captured payment amount (INR ${Number(pr.amount).toLocaleString('en-IN')})`);
    }

    const grossAmount = pr && Number(pr.amount) > 0 ? Number(pr.amount) : amount;
    const cancellationFee = pr && amount <= grossAmount ? Math.max(0, Math.round((grossAmount - amount) * 100) / 100) : 0;

    const now = nowIso();
    const refundId = uuid();
    const refund = runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO refund_requests (
          id, booking_request_id, gross_amount, cancellation_fee, amount, currency, reason, requested_by_id,
          approved_by_id, approved_at, status, provider_refund_id, processed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        refundId,
        bookingRequestId,
        grossAmount,
        cancellationFee,
        amount,
        booking.currency,
        reason,
        admin.id,
        admin.id,
        now,
        status,
        status === REFUND_STATUS.PROCESSED ? `rfnd_SB_${uuid().slice(0, 8)}` : null,
        status === REFUND_STATUS.PROCESSED ? now : null,
        now
      );

      if (status === REFUND_STATUS.PROCESSED) {
        tx.prepare(`UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?`).run(BOOKING_STATUS.REFUNDED, booking.status, now, now, bookingRequestId);
        tx.prepare(`UPDATE payment_requests SET status = ?, updated_at = ? WHERE booking_request_id = ?`).run(PAYMENT_STATUS.REFUNDED, now, bookingRequestId);
        tx.prepare(`UPDATE invoices SET status = 'VOID' WHERE booking_request_id = ?`).run(bookingRequestId);
        recordStatusHistory(tx, {
          bookingRequestId,
          fromStatus: booking.status,
          toStatus: BOOKING_STATUS.REFUNDED,
          actorRole: admin.role,
          actorId: admin.id,
          reason: `Refund processed (INR ${amount.toLocaleString('en-IN')}): ${reason}`,
        });
        createNotification(tx, {
          profileId: booking.customer_id,
          bookingRequestId,
          type: NOTIFICATION_TYPE.REFUND_ISSUED,
          title: `Refund processed for ${booking.reference}`,
          body: `A refund of ₹${amount.toLocaleString('en-IN')} has been issued. Reason: ${reason}`,
        });
      }

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'REFUND_RECORDED',
        resource: 'refund_request',
        resourceId: refundId,
        after: { bookingReference: booking.reference, amount, status, reason },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      return tx.prepare('SELECT * FROM refund_requests WHERE id = ?').get(refundId);
    });

    sendJson(res, 201, { success: true, refund });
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
