import { config } from '../config.js';
import { getDb, runInTransaction, nowIso } from '../db/database.js';
import { AppError, sendJson, readJsonBody, getClientIp } from '../utils/http.js';
import {
  assertIndiaCountry,
  optionalEmail,
  optionalIndianState,
  optionalPhoneE164,
  optionalPositiveNumber,
  optionalString,
  parseJsonSafe,
  requireDateString,
  requireEnum,
  requirePositiveNumber,
  requireString,
} from '../utils/validators.js';
import { checkRateLimit, logSecurityEvent } from '../utils/security.js';
import { sendPaymentLinkEmail } from '../utils/mailer.js';
import { dispatchTemplateEmail } from '../utils/email-service.js';
import { hasPermission, isAnyAdmin, requirePermission } from '../utils/permissions.js';
import { decryptField, encryptField, recordEncryptionMetadata } from '../utils/encryption.js';
import { generateBookingReference, generateInvoiceNumber, uuid } from '../utils/crypto.js';
import { getAuthUser, hasRole, requireAuth, requireRole } from '../middleware/auth.js';
import {
  ROLES,
  BOOKING_STATUS,
  ALLOCATION_STATUS,
  INVOICE_STATUS,
  NOTIFICATION_TYPE,
} from '../utils/constants.js';
import {
  assertValidTransition,
  createNotification,
  logAdminActivity,
  notifyAdmins,
  recordStatusHistory,
} from '../utils/workflow.js';

function formatBooking(row, db, { includeDetails = false } = {}) {
  const customerRow = db.prepare(`SELECT id, full_name AS fullName, email, phone, company_name AS companyName FROM profiles WHERE id = ?`).get(row.customer_id);
  const customer = customerRow
    ? { ...customerRow, phone: decryptField(customerRow.phone, { table: 'profiles', column: 'phone' }) }
    : null;
  const selectedSpeaker = row.selected_speaker_id
    ? db.prepare(`SELECT id, slug, display_name AS displayName, headline, city, photo_url AS photoUrl FROM speakers WHERE id = ?`).get(row.selected_speaker_id)
    : null;
  const preferredSpeaker = row.preferred_speaker_id
    ? db.prepare(`SELECT id, slug, display_name AS displayName, headline FROM speakers WHERE id = ?`).get(row.preferred_speaker_id)
    : null;
  const paymentRequest = db.prepare(`SELECT * FROM payment_requests WHERE booking_request_id = ?`).get(row.id);
  const invoice = db.prepare(`SELECT * FROM invoices WHERE booking_request_id = ?`).get(row.id);

  const base = {
    id: row.id,
    reference: row.reference,
    customerId: row.customer_id,
    customer: customer || null,
    status: row.status,
    previousStatus: row.previous_status,
    statusChangedAt: row.status_changed_at,
    organizationName: row.organization_name || null,
    eventName: row.event_name,
    eventDescription: row.event_description || null,
    eventType: row.event_type,
    eventMode: row.event_mode || 'offline',
    eventDate: row.event_date,
    alternativeDates: row.alternative_dates || null,
    preferredTime: row.preferred_time || null,
    eventStartTime: row.event_start_time,
    eventEndTime: row.event_end_time,
    timezone: row.timezone,
    venueCity: row.venue_city,
    venueState: row.venue_state || null,
    venueAddress: decryptField(row.venue_address, { table: 'booking_requests', column: 'venue_address' }),
    country: 'India',
    expectedAudience: row.expected_audience,
    audienceType: row.audience_type,
    budgetAmount: row.budget_amount,
    currency: row.currency,
    sessionDurationMin: row.session_duration_min,
    language: row.language,
    topicPreferences: parseJsonSafe(row.topic_preferences_json, []),
    format: row.format,
    notes: row.notes,
    preferredSpeakerId: row.preferred_speaker_id,
    preferredSpeaker,
    adminReviewNote: row.admin_review_note,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    selectedSpeakerId: row.selected_speaker_id,
    selectedSpeaker,
    allocationStatus: row.allocation_status,
    agreedAmount: row.agreed_amount,
    taxAmount: row.tax_amount,
    discountAmount: row.discount_amount,
    finalAmount: row.final_amount,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    contactPhone: decryptField(row.contact_phone, { table: 'booking_requests', column: 'contact_phone' }),
    confirmedAt: row.confirmed_at,
    paymentRequest: paymentRequest
      ? {
          id: paymentRequest.id,
          amount: paymentRequest.amount,
          currency: paymentRequest.currency,
          method: paymentRequest.method,
          razorpayOrderId: paymentRequest.razorpay_order_id,
          razorpayPaymentId: paymentRequest.razorpay_payment_id,
          status: paymentRequest.status,
          invoiceNumber: paymentRequest.invoice_number,
          isSandbox: Boolean(paymentRequest.is_sandbox),
          utrReference: decryptField(paymentRequest.utr_reference, { table: 'payment_requests', column: 'utr_reference' }) || null,
          utrSubmittedAt: paymentRequest.utr_submitted_at || null,
          qrUrl: '/images/payment-qr.jpg',
          expiresAt: paymentRequest.expires_at,
          paidAt: paymentRequest.paid_at,
          notes: paymentRequest.notes,
        }
      : null,
    invoice: invoice
      ? {
          id: invoice.id,
          number: invoice.number,
          status: invoice.status,
          issueDate: invoice.issue_date,
          subtotal: invoice.subtotal,
          taxAmount: invoice.tax_amount,
          discountAmount: invoice.discount_amount,
          totalAmount: invoice.total_amount,
          currency: invoice.currency,
        }
      : null,
    hasReviewed: Boolean(db.prepare('SELECT id FROM testimonials WHERE booking_request_id = ?').get(row.id)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (!includeDetails) return base;

  const requirements = db.prepare(`SELECT id, requirement_type AS requirementType, label, value, notes FROM booking_request_requirements WHERE booking_request_id = ?`).all(row.id);
  const allocation = db.prepare(`
    SELECT a.id, a.speaker_id AS speakerId, a.profile_id AS profileId, a.status,
           a.proposed_at AS proposedAt, a.responded_at AS respondedAt,
           a.response_note AS responseNote, a.fee_amount AS feeAmount, a.session_terms AS sessionTerms,
           s.display_name AS speakerName, s.headline AS speakerHeadline
    FROM booking_speaker_allocations a
    JOIN speakers s ON s.id = a.speaker_id
    WHERE a.booking_request_id = ?
  `).get(row.id);

  const statusHistory = db.prepare(`
    SELECT id, from_status AS fromStatus, to_status AS toStatus, actor_role AS actorRole, actor_id AS actorId, reason, created_at AS createdAt
    FROM booking_status_history WHERE booking_request_id = ? ORDER BY created_at ASC
  `).all(row.id);

  const transactions = paymentRequest
    ? db.prepare(`
        SELECT id, provider, provider_txn_id AS providerTxnId, provider_order_id AS providerOrderId,
               event, amount, currency, status, verified, verified_at AS verifiedAt, created_at AS createdAt
        FROM payment_transactions WHERE payment_request_id = ? ORDER BY created_at DESC
      `).all(paymentRequest.id).map((t) => ({ ...t, verified: Boolean(t.verified) }))
    : [];

  const refunds = db.prepare(`
    SELECT id, gross_amount AS grossAmount, cancellation_fee AS cancellationFee, amount, currency, reason, status, provider_refund_id AS providerRefundId, approved_at AS approvedAt, processed_at AS processedAt, created_at AS createdAt
    FROM refund_requests WHERE booking_request_id = ? ORDER BY created_at DESC
  `).all(row.id);

  return { ...base, requirements, allocation: allocation || null, statusHistory, transactions, refunds };
}

function canViewBooking(user, bookingRow, db) {
  if (isAnyAdmin(user) && (hasPermission(user, 'bookings') || hasPermission(user, 'payments') || hasPermission(user, 'refunds'))) return true;
  if (bookingRow.customer_id === user.id) return true;
  if (hasRole(user, ROLES.SPEAKER)) {
    const alloc = db.prepare(`
      SELECT a.id FROM booking_speaker_allocations a
      JOIN speakers s ON s.id = a.speaker_id
      WHERE a.booking_request_id = ? AND s.profile_id = ?
    `).get(bookingRow.id, user.id);
    return Boolean(alloc);
  }
  return false;
}

function findConfirmedConflict(db, speakerId, eventDate, excludeBookingId) {
  return db.prepare(`
    SELECT id, reference, event_name AS eventName, event_date AS eventDate
    FROM booking_requests
    WHERE selected_speaker_id = ? AND event_date = ? AND id != ?
      AND status IN ('BOOKING_CONFIRMED', 'PAYMENT_VERIFIED')
    LIMIT 1
  `).get(speakerId, eventDate, excludeBookingId);
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function registerBookingRoutes(router) {
  // Authenticated users only: customers submit requests — they can NEVER self-allocate, reserve, or confirm a speaker.
  router.post('/api/bookings', async (req, res) => {
    const db = getDb();
    const ip = getClientIp(req);
    const user = requireAuth(req);
    checkRateLimit(`booking:ip:${ip}`, { max: 15, windowMs: 10 * 60_000, db, ip, path: '/api/bookings', userId: user.id });
    checkRateLimit(`booking:acct:${user.id}`, { max: 10, windowMs: 10 * 60_000, db, ip, path: '/api/bookings', userId: user.id });

    const body = await readJsonBody(req);
    if (body.website || body.hp) {
      logSecurityEvent(db, { eventType: 'BOT_HONEYPOT_TRIGGERED', severity: 'MEDIUM', ipAddress: ip, userId: user.id, path: '/api/bookings' });
      throw new AppError(400, 'Submission rejected');
    }

    const organizationName = optionalString(body.organizationName, 'organizationName', 200);
    const eventName = requireString(body.eventName || body.eventTitle, 'eventName', { min: 2, max: 200 });
    const eventDescription = optionalString(body.eventDescription, 'eventDescription', 3000);
    const eventType = requireString(body.eventType || 'conference', 'eventType', { min: 2, max: 80 });
    const eventMode = body.eventMode ? requireEnum(body.eventMode, ['offline', 'online', 'hybrid'], 'eventMode') : 'offline';
    const eventDate = requireDateString(body.eventDate, 'eventDate').slice(0, 10);
    const alternativeDates = optionalString(body.alternativeDates, 'alternativeDates', 240);
    const preferredTime = optionalString(body.preferredTime, 'preferredTime', 60);
    const venueCity = optionalString(body.venueCity || body.location, 'venueCity', 160);
    const venueState = optionalIndianState(body.venueState || body.state, 'state');
    const country = assertIndiaCountry(body.country, 'country');
    const venueAddress = optionalString(body.venueAddress, 'venueAddress', 400);
    const expectedAudience = optionalPositiveNumber(body.expectedAudience ?? body.audienceSize, 'expectedAudience');
    const audienceType = optionalString(body.audienceType, 'audienceType', 160);
    const budgetAmount = optionalPositiveNumber(body.budgetAmount ?? body.budget, 'budgetAmount');
    const sessionDurationMin = optionalPositiveNumber(body.sessionDurationMin, 'sessionDurationMin');
    const language = optionalString(body.language, 'language', 60) || 'English';
    const format = optionalString(body.format, 'format', 60) || 'keynote';
    const notes = optionalString(body.notes || body.preferences, 'notes', 3000);
    const preferredSpeakerId = optionalString(body.preferredSpeakerId || body.speakerId, 'preferredSpeakerId', 100);
    const contactName = optionalString(body.contactName, 'contactName', 140) || user.fullName;
    const contactEmail = optionalEmail(body.contactEmail, 'contactEmail') || user.email;
    const phoneCountry = optionalString(body.phoneCountry, 'phoneCountry', 6) || 'IN';
    const contactPhone = optionalPhoneE164(body.contactPhone, phoneCountry, 'contactPhone') || user.phone || null;
    const topicPreferences = Array.isArray(body.topicPreferences)
      ? body.topicPreferences.filter(Boolean)
      : Array.isArray(body.expertiseRequired)
        ? body.expertiseRequired.filter(Boolean)
        : [];
    const consentGranted = body.consentGranted !== false;

    // Duplicate booking submission guard (within 2 minutes)
    const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
    const dup = db.prepare(`
      SELECT reference FROM booking_requests
      WHERE LOWER(COALESCE(contact_email, '')) = LOWER(?) AND LOWER(event_name) = LOWER(?)
        AND event_date = ? AND created_at >= ?
      LIMIT 1
    `).get(contactEmail || '', eventName, eventDate, twoMinAgo);
    if (dup) {
      throw new AppError(409, `Duplicate request detected (${dup.reference}). Your submission was already received.`);
    }

    if (preferredSpeakerId) {
      const sp = db.prepare('SELECT id FROM speakers WHERE (id = ? OR slug = ?) AND soft_deleted_at IS NULL').get(preferredSpeakerId, preferredSpeakerId);
      if (!sp) throw new AppError(404, 'Preferred speaker not found');
    }

    const now = nowIso();
    const bookingId = uuid();
    const reference = generateBookingReference();
    const ua = req.headers['user-agent'] || null;

    const created = runInTransaction((tx) => {
      const customerId = user.id;

      const resolvedPreferredId = preferredSpeakerId
        ? tx.prepare('SELECT id FROM speakers WHERE (id = ? OR slug = ?) AND soft_deleted_at IS NULL').get(preferredSpeakerId, preferredSpeakerId)?.id || null
        : null;

      const encVenueAddress = venueAddress ? encryptField(venueAddress, { table: 'booking_requests', column: 'venue_address' }) : null;
      const encContactPhone = contactPhone ? encryptField(contactPhone, { table: 'booking_requests', column: 'contact_phone' }) : null;

      // Always starts in SUBMITTED; ignores any client-supplied status/allocation/finalAmount fields!
      tx.prepare(`
        INSERT INTO booking_requests (
          id, reference, customer_id, status, status_changed_at,
          organization_name, event_name, event_description, event_type, event_mode,
          event_date, alternative_dates, preferred_time, venue_city, venue_state, country, venue_address,
          expected_audience, audience_type, budget_amount, currency,
          session_duration_min, language, topic_preferences_json, format, notes,
          preferred_speaker_id, contact_name, contact_email, contact_phone,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        bookingId, reference, customerId, BOOKING_STATUS.SUBMITTED, now,
        organizationName, eventName, eventDescription, eventType, eventMode,
        eventDate, alternativeDates, preferredTime, venueCity, venueState, country, encVenueAddress,
        expectedAudience, audienceType, budgetAmount,
        sessionDurationMin, language, JSON.stringify(topicPreferences), format, notes,
        resolvedPreferredId, contactName, contactEmail, encContactPhone,
        now, now
      );
      if (encVenueAddress) recordEncryptionMetadata(tx, { tableName: 'booking_requests', recordId: bookingId, columnName: 'venue_address', purpose: 'booking_venue_address' });
      if (encContactPhone) recordEncryptionMetadata(tx, { tableName: 'booking_requests', recordId: bookingId, columnName: 'contact_phone', purpose: 'booking_contact_phone' });

      if (consentGranted) {
        tx.prepare(`
          INSERT INTO consent_records (id, profile_id, booking_request_id, type, granted, policy_version, ip_address, user_agent, created_at)
          VALUES (?, ?, ?, 'DATA_PROCESSING_ADDITIONAL', 1, ?, ?, ?, ?)
        `).run(uuid(), customerId, bookingId, config.policyVersion, ip, ua, now);
      }

      recordStatusHistory(tx, {
        bookingRequestId: bookingId,
        fromStatus: null,
        toStatus: BOOKING_STATUS.SUBMITTED,
        actorRole: user?.role || ROLES.CUSTOMER,
        actorId: user?.id || customerId,
        reason: 'Booking request submitted for Admin review',
      });

      notifyAdmins(tx, {
        bookingRequestId: bookingId,
        type: NOTIFICATION_TYPE.BOOKING_SUBMITTED,
        title: `New booking request ${reference}`,
        body: `${contactName || contactEmail} requested a speaker for "${eventName}" (${eventDate}).`,
      });

      createNotification(tx, {
        profileId: customerId,
        bookingRequestId: bookingId,
        type: NOTIFICATION_TYPE.BOOKING_SUBMITTED,
        title: `Request received: ${reference}`,
        body: `Your request for "${eventName}" is submitted. Our curator reviews every request personally before allocating a speaker.`,
      });

      return tx.prepare('SELECT * FROM booking_requests WHERE id = ?').get(bookingId);
    });

    sendJson(res, 201, { success: true, booking: formatBooking(created, db, { includeDetails: true }) });
  });

  router.get('/api/bookings', async (req, res, { query }) => {
    const user = requireAuth(req);
    const db = getDb();
    const isAdmin = isAnyAdmin(user) && (hasPermission(user, 'bookings') || hasPermission(user, 'payments') || hasPermission(user, 'refunds'));
    const isSpeaker = hasRole(user, ROLES.SPEAKER) && !isAdmin;

    const status = query.get('status')?.trim() || '';
    const search = query.get('search')?.trim() || '';
    const rawPage = Number(query.get('page'));
    const rawLimit = Number(query.get('limit'));
    const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 20;
    const offset = (page - 1) * limit;

    const cond = [];
    const params = [];

    if (!isAdmin) {
      if (isSpeaker) {
        cond.push(`(b.customer_id = ? OR EXISTS (
          SELECT 1 FROM booking_speaker_allocations a
          JOIN speakers s ON s.id = a.speaker_id
          WHERE a.booking_request_id = b.id AND s.profile_id = ?
        ))`);
        params.push(user.id, user.id);
      } else {
        cond.push('b.customer_id = ?');
        params.push(user.id);
      }
    }

    if (status && status !== 'all') {
      cond.push('b.status = ?');
      params.push(status);
    }
    if (search) {
      const like = `%${search.toLowerCase()}%`;
      cond.push("(LOWER(b.reference) LIKE ? OR LOWER(b.event_name) LIKE ? OR LOWER(COALESCE(b.venue_city, '')) LIKE ?)");
      params.push(like, like, like);
    }

    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS count FROM booking_requests b ${where}`).get(...params).count;
    const rows = db.prepare(`SELECT b.* FROM booking_requests b ${where} ORDER BY b.created_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);

    sendJson(res, 200, {
      success: true,
      bookings: rows.map((r) => formatBooking(r, db, { includeDetails: false })),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  router.get('/api/bookings/:id', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM booking_requests WHERE id = ? OR reference = ?').get(params.id, params.id);
    if (!row) throw new AppError(404, 'Booking request not found');
    if (!canViewBooking(user, row, db)) throw new AppError(403, 'Not authorized to view this booking');

    sendJson(res, 200, { success: true, booking: formatBooking(row, db, { includeDetails: true }) });
  });

  // Customer: request cancellation / refund
  router.post('/api/bookings/:id/request-refund', async (req, res, { params }) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const reason = requireString(body.reason, 'reason', { min: 5, max: 500 });

    const db = getDb();
    const row = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Booking not found');
    if (!hasRole(user, ROLES.SUPER_ADMIN) && row.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to request refund for this booking');
    }
    if (['REJECTED', 'REFUNDED', 'REFUND_REQUESTED', 'BOOKING_CANCELLED'].includes(row.status)) {
      throw new AppError(400, `Cannot request refund while booking is ${row.status}`);
    }

    const pr = db.prepare('SELECT amount, status FROM payment_requests WHERE booking_request_id = ?').get(row.id);
    const grossAmount = Number(pr?.amount || row.final_amount || 0);
    const isPaid =
      ['PAYMENT_VERIFIED', 'BOOKING_CONFIRMED', 'BOOKING_COMPLETED'].includes(row.status) ||
      pr?.status === 'CAPTURED';
    const deductionPercent = isPaid && grossAmount > 0 ? 10 : 0;
    const cancellationFee = isPaid && grossAmount > 0 ? round2(grossAmount * 0.10) : 0;
    const refundableAmount = isPaid && grossAmount > 0 ? Math.max(0, round2(grossAmount - cancellationFee)) : 0;
    const now = nowIso();
    const refundId = uuid();

    runInTransaction((tx) => {
      if (isPaid && grossAmount > 0) {
        tx.prepare(`
          INSERT INTO refund_requests (id, booking_request_id, gross_amount, cancellation_fee, amount, currency, reason, requested_by_id, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'REQUESTED', ?)
        `).run(
          refundId,
          row.id,
          grossAmount,
          cancellationFee,
          refundableAmount,
          row.currency,
          `${reason} [10% cancellation fee: INR ${cancellationFee.toLocaleString('en-IN')}; net refundable: INR ${refundableAmount.toLocaleString('en-IN')}]`,
          user.id,
          now
        );
      }
      const nextStatus = isPaid && grossAmount > 0
        ? BOOKING_STATUS.REFUND_REQUESTED
        : BOOKING_STATUS.BOOKING_CANCELLED;

      tx.prepare(`UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?`).run(
        nextStatus, row.status, now, now, row.id
      );
      recordStatusHistory(tx, {
        bookingRequestId: row.id,
        fromStatus: row.status,
        toStatus: nextStatus,
        actorRole: user.role,
        actorId: user.id,
        reason: isPaid && grossAmount > 0
          ? `Customer requested post-payment cancellation & refund (10% fee ₹${cancellationFee.toLocaleString('en-IN')} deducted; net ₹${refundableAmount.toLocaleString('en-IN')}): ${reason}`
          : `Customer requested cancellation: ${reason}`,
      });
      notifyAdmins(tx, {
        bookingRequestId: row.id,
        type: NOTIFICATION_TYPE.GENERAL,
        title: `${nextStatus === BOOKING_STATUS.REFUND_REQUESTED ? 'Refund (10% fee)' : 'Cancellation'} requested: ${row.reference}`,
        body: isPaid && grossAmount > 0
          ? `${user.fullName} cancelled after payment. Gross: ₹${grossAmount.toLocaleString('en-IN')}, 10% fee: ₹${cancellationFee.toLocaleString('en-IN')}, Refundable: ₹${refundableAmount.toLocaleString('en-IN')}. Reason: ${reason}`
          : `${user.fullName}: ${reason}`,
      });
    });

    sendJson(res, 200, {
      success: true,
      refundBreakdown: {
        isPaid,
        grossAmount,
        cancellationFee,
        deductionPercent,
        refundableAmount,
      },
      booking: formatBooking(db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(row.id), db, { includeDetails: true }),
    });
  });

  // Admin/Sub-Admin: status transition
  router.patch('/api/bookings/:id/status', async (req, res, { params }) => {
    const admin = requirePermission(req, 'bookings');
    const body = await readJsonBody(req);
    const nextStatus = requireEnum(body.status, BOOKING_STATUS, 'status');
    const reason = optionalString(body.reason || body.note, 'reason', 1000);

    const db = getDb();
    const row = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Booking request not found');
    assertValidTransition(row.status, nextStatus);

    const now = nowIso();
    const updated = runInTransaction((tx) => {
      tx.prepare(`
        UPDATE booking_requests
        SET status = ?, previous_status = ?, status_changed_at = ?, admin_review_note = COALESCE(?, admin_review_note),
            reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nextStatus, row.status, now, reason, admin.id, now, now, params.id);

      recordStatusHistory(tx, {
        bookingRequestId: params.id,
        fromStatus: row.status,
        toStatus: nextStatus,
        actorRole: admin.role,
        actorId: admin.id,
        reason: reason || `Status updated to ${nextStatus}`,
      });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'BOOKING_STATUS_UPDATED',
        resource: 'booking_request',
        resourceId: params.id,
        before: { status: row.status },
        after: { status: nextStatus, reason },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      createNotification(tx, {
        profileId: row.customer_id,
        bookingRequestId: params.id,
        type: nextStatus === BOOKING_STATUS.ADDITIONAL_INFORMATION_REQUIRED ? NOTIFICATION_TYPE.BOOKING_QUESTION : NOTIFICATION_TYPE.BOOKING_UNDER_REVIEW,
        title: `Booking ${row.reference}: ${nextStatus.replace(/_/g, ' ')}`,
        body: reason || `Your booking request status changed to ${nextStatus.replace(/_/g, ' ')}.`,
      });

      return tx.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    });

    let emailStatus = null;
    if (nextStatus === BOOKING_STATUS.PAYMENT_REQUESTED) {
      const pr = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(params.id);
      if (pr && pr.status !== 'CAPTURED' && pr.status !== 'REFUNDED') {
        const customerProfile = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(updated.customer_id);
        const allocatedSpeaker = updated.selected_speaker_id
          ? db.prepare('SELECT display_name AS displayName FROM speakers WHERE id = ?').get(updated.selected_speaker_id)
          : null;
        if (customerProfile?.email) {
          try {
            emailStatus = await sendPaymentLinkEmail({
              to: customerProfile.email,
              customerName: customerProfile.fullName,
              bookingReference: updated.reference,
              bookingRequestId: updated.id,
              eventName: updated.event_name,
              eventDate: updated.event_date,
              speakerName: allocatedSpeaker?.displayName || null,
              invoiceNumber: pr.invoice_number,
              amount: pr.amount,
              currency: pr.currency || 'INR',
              expiresAt: pr.expires_at,
              notes: pr.notes,
            });
          } catch (mailErr) {
            const smtpMode = String(config.smtpHost || '').toLowerCase().includes('brevo') ? 'brevo_smtp' : 'smtp';
            emailStatus = { sent: false, mode: smtpMode, to: customerProfile.email, error: mailErr.message };
          }
          logAdminActivity(db, {
            actorId: admin.id,
            actorRole: admin.role,
            action: emailStatus.sent ? 'PAYMENT_EMAIL_SENT' : 'PAYMENT_EMAIL_PENDING',
            resource: 'payment_request',
            resourceId: pr.id,
            after: { to: emailStatus.to, sent: emailStatus.sent, mode: emailStatus.mode, error: emailStatus.error || null, trigger: 'status_change' },
            ipAddress: getClientIp(req),
            userAgent: req.headers['user-agent'] || null,
          });
        }
      }
    }

    if (nextStatus === BOOKING_STATUS.BOOKING_CANCELLED) {
      const cust = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(updated.customer_id);
      if (cust?.email) {
        await dispatchTemplateEmail({
          templateKey: 'booking_cancellation',
          to: cust.email,
          recipientName: cust.fullName,
          referenceType: 'booking',
          referenceId: updated.id,
          idempotencyKey: `bkg_cancel:${updated.id}:${updated.status_changed_at}`,
          variables: {
            customerName: cust.fullName,
            bookingReference: updated.reference,
            eventName: updated.event_name,
            reason: reason || 'Cancelled by administrator',
          },
          db,
        });
      }
    }

    sendJson(res, 200, { success: true, booking: formatBooking(updated, db, { includeDetails: true }), emailStatus });
  });

  // Admin/Sub-Admin: allocate speaker with conflict prevention (supports explicit audited override)
  router.post('/api/bookings/:id/allocate', async (req, res, { params }) => {
    const admin = requirePermission(req, 'bookings');
    const body = await readJsonBody(req);
    const speakerId = requireString(body.speakerId, 'speakerId');
    const agreedAmount = requirePositiveNumber(body.agreedAmount, 'agreedAmount');
    const taxAmount = optionalPositiveNumber(body.taxAmount, 'taxAmount') ?? round2(agreedAmount * 0.18);
    const discountAmount = optionalPositiveNumber(body.discountAmount, 'discountAmount') ?? 0;
    if (discountAmount > agreedAmount + taxAmount) {
      throw new AppError(400, 'Discount cannot exceed agreed fee plus tax');
    }
    const sessionTerms = optionalString(body.sessionTerms, 'sessionTerms', 1000);
    const note = optionalString(body.note, 'note', 1000);
    const overrideConflict = Boolean(body.overrideConflict);
    const overrideReason = optionalString(body.overrideReason, 'overrideReason', 500);
    const finalAmount = Math.max(0, round2(agreedAmount + taxAmount - discountAmount));

    const db = getDb();
    const row = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Booking request not found');
    const speaker = db.prepare('SELECT * FROM speakers WHERE id = ? AND soft_deleted_at IS NULL').get(speakerId);
    if (!speaker) throw new AppError(404, 'Speaker not found');

    // Conflict check: prevent double-booking same speaker on same confirmed event date
    const conflict = findConfirmedConflict(db, speaker.id, row.event_date, row.id);
    if (conflict && !(overrideConflict && overrideReason)) {
      throw new AppError(409, `Scheduling conflict: ${speaker.display_name} already has confirmed booking ${conflict.reference} (${conflict.eventName}) on ${conflict.eventDate}. Provide overrideConflict and overrideReason to proceed.`);
    }

    assertValidTransition(row.status, BOOKING_STATUS.SPEAKER_IDENTIFIED);
    const now = nowIso();

    const updated = runInTransaction((tx) => {
      const existingAlloc = tx.prepare('SELECT id FROM booking_speaker_allocations WHERE booking_request_id = ?').get(params.id);
      if (existingAlloc) {
        tx.prepare(`
          UPDATE booking_speaker_allocations
          SET speaker_id = ?, profile_id = ?, status = ?, proposed_at = ?, fee_amount = ?, session_terms = ?, response_note = ?
          WHERE booking_request_id = ?
        `).run(speaker.id, speaker.profile_id, ALLOCATION_STATUS.PROPOSED, now, agreedAmount, sessionTerms, note, params.id);
      } else {
        tx.prepare(`
          INSERT INTO booking_speaker_allocations (id, booking_request_id, speaker_id, profile_id, status, proposed_at, fee_amount, session_terms, response_note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(uuid(), params.id, speaker.id, speaker.profile_id, ALLOCATION_STATUS.PROPOSED, now, agreedAmount, sessionTerms, note);
      }

      tx.prepare(`
        UPDATE booking_requests
        SET status = ?, previous_status = ?, status_changed_at = ?,
            selected_speaker_id = ?, allocation_status = ?,
            agreed_amount = ?, tax_amount = ?, discount_amount = ?, final_amount = ?,
            admin_review_note = COALESCE(?, admin_review_note),
            reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(
        BOOKING_STATUS.SPEAKER_IDENTIFIED, row.status, now,
        speaker.id, ALLOCATION_STATUS.PROPOSED,
        agreedAmount, taxAmount, discountAmount, finalAmount,
        note, admin.id, now, now, params.id
      );

      recordStatusHistory(tx, {
        bookingRequestId: params.id,
        fromStatus: row.status,
        toStatus: BOOKING_STATUS.SPEAKER_IDENTIFIED,
        actorRole: admin.role,
        actorId: admin.id,
        reason: `Allocated ${speaker.display_name} at INR ${finalAmount.toLocaleString('en-IN')}${conflict ? ` (CONFLICT OVERRIDE: ${overrideReason})` : ''}`,
      });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: conflict ? 'SPEAKER_ALLOCATED_CONFLICT_OVERRIDE' : 'SPEAKER_ALLOCATED',
        resource: 'booking_request',
        resourceId: params.id,
        after: { speakerId: speaker.id, speakerName: speaker.display_name, agreedAmount, taxAmount, discountAmount, finalAmount, overrideReason },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      createNotification(tx, {
        profileId: row.customer_id,
        bookingRequestId: params.id,
        type: NOTIFICATION_TYPE.BOOKING_ALLOCATION_PROPOSED,
        title: `Speaker identified for ${row.reference}`,
        body: `${speaker.display_name} has been proposed for "${row.event_name}". Final quote: ₹${finalAmount.toLocaleString('en-IN')}.`,
      });

      if (speaker.profile_id) {
        createNotification(tx, {
          profileId: speaker.profile_id,
          bookingRequestId: params.id,
          type: NOTIFICATION_TYPE.BOOKING_ALLOCATION_PROPOSED,
          title: `New speaking offer: ${row.reference}`,
          body: `You have been proposed for "${row.event_name}" on ${row.event_date}. Please confirm or decline.`,
        });
      }

      return tx.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    });

    const cust = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(updated.customer_id);
    const sp = updated.selected_speaker_id ? db.prepare('SELECT display_name FROM speakers WHERE id = ?').get(updated.selected_speaker_id) : null;
    if (cust?.email) {
      await dispatchTemplateEmail({
        templateKey: 'booking_confirmation',
        to: cust.email,
        recipientName: cust.fullName,
        referenceType: 'booking',
        referenceId: updated.id,
        idempotencyKey: `bkg_confirm:${updated.id}`,
        variables: {
          customerName: cust.fullName,
          bookingReference: updated.reference,
          speakerName: sp?.display_name || 'Assigned Speaker',
          eventName: updated.event_name,
          eventDate: updated.event_date,
          eventLocation: [updated.venue_city, updated.venue_state].filter(Boolean).join(', ') || 'India',
        },
        db,
      });
    }

    sendJson(res, 200, { success: true, booking: formatBooking(updated, db, { includeDetails: true }) });
  });

  router.post('/api/bookings/:id/respond-allocation', async (req, res, { params }) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const decision = requireEnum(body.decision, [ALLOCATION_STATUS.CONFIRMED, ALLOCATION_STATUS.DECLINED, ALLOCATION_STATUS.CANCELLED], 'decision');
    const note = optionalString(body.note, 'note', 1000);

    const db = getDb();
    const row = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Booking request not found');
    const alloc = db.prepare(`
      SELECT a.*, s.profile_id AS speaker_profile_id, s.display_name, s.hourly_rate, s.fee_range_min
      FROM booking_speaker_allocations a JOIN speakers s ON s.id = a.speaker_id
      WHERE a.booking_request_id = ?
    `).get(params.id);
    if (!alloc) throw new AppError(404, 'No speaker allocation exists for this booking');

    const isAdmin = hasRole(user, ROLES.SUPER_ADMIN);
    const canRespond = isAdmin || alloc.speaker_profile_id === user.id;
    if (!canRespond) throw new AppError(403, 'Not authorized to respond to this allocation');

    // Enforce 10% speaker fine when a SPEAKER cancels/declines an already-approved appointment!
    const wasApproved =
      alloc.status === ALLOCATION_STATUS.CONFIRMED ||
      ['PAYMENT_REQUESTED', 'PAYMENT_PENDING', 'PAYMENT_VERIFICATION', 'PAYMENT_VERIFIED', 'BOOKING_CONFIRMED'].includes(row.status);
    const isSpeakerCancellation = !isAdmin && [ALLOCATION_STATUS.DECLINED, ALLOCATION_STATUS.CANCELLED].includes(decision) && wasApproved;
    const effectiveDecision = isSpeakerCancellation ? ALLOCATION_STATUS.CANCELLED : decision;

    const baseCharge = Number(alloc.fee_amount || row.agreed_amount || row.final_amount || alloc.hourly_rate || alloc.fee_range_min || 0);
    const penaltyAmount = isSpeakerCancellation && baseCharge > 0 ? Math.round(baseCharge * 0.10) : 0;

    const now = nowIso();
    let createdPenalty = null;
    const updated = runInTransaction((tx) => {
      tx.prepare(`UPDATE booking_speaker_allocations SET status = ?, responded_at = ?, response_note = COALESCE(?, response_note) WHERE id = ?`)
        .run(effectiveDecision, now, note, alloc.id);
      tx.prepare(`UPDATE booking_requests SET allocation_status = ?, updated_at = ? WHERE id = ?`)
        .run(effectiveDecision, now, params.id);

      if (isSpeakerCancellation) {
        const nextBookingStatus = BOOKING_STATUS.SPEAKER_AVAILABILITY_CHECKING;
        tx.prepare(`UPDATE booking_requests SET status = ?, previous_status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?`)
          .run(nextBookingStatus, row.status, now, now, params.id);

        if (penaltyAmount > 0) {
          const penaltyId = uuid();
          const reason = note
            ? `Post-approval cancellation by speaker (10% of INR ${baseCharge.toLocaleString('en-IN')}): ${note}`
            : `Post-approval cancellation by speaker (10% fine on INR ${baseCharge.toLocaleString('en-IN')})`;
          tx.prepare(`
            INSERT INTO speaker_penalties (
              id, speaker_id, booking_request_id, allocation_id,
              base_charge, penalty_percent, penalty_amount, currency,
              reason, status, created_by_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 10, ?, 'INR', ?, 'PENDING', ?, ?, ?)
          `).run(penaltyId, alloc.speaker_id, row.id, alloc.id, baseCharge, penaltyAmount, reason, user.id, now, now);

          createdPenalty = {
            id: penaltyId,
            speakerId: alloc.speaker_id,
            bookingRequestId: row.id,
            baseCharge,
            penaltyPercent: 10,
            penaltyAmount,
            currency: 'INR',
            status: 'PENDING',
            reason,
          };

          createNotification(tx, {
            profileId: user.id,
            bookingRequestId: params.id,
            type: NOTIFICATION_TYPE.GENERAL,
            title: `10% Cancellation Fine Applied: ${row.reference}`,
            body: `You cancelled approved booking "${row.event_name}". A 10% fine of ₹${penaltyAmount.toLocaleString('en-IN')} (on ₹${baseCharge.toLocaleString('en-IN')}) has been recorded under your Payment Settings & Penalties.`,
          });
        }

        // Release availability slot to UNAVAILABLE so speaker isn't immediately re-allocated on the same date
        tx.prepare(`UPDATE speaker_availability SET status = 'UNAVAILABLE', is_available = 0 WHERE speaker_id = ? AND date = ?`)
          .run(alloc.speaker_id, row.event_date);

        recordStatusHistory(tx, {
          bookingRequestId: params.id,
          fromStatus: row.status,
          toStatus: nextBookingStatus,
          actorRole: user.role,
          actorId: user.id,
          reason: penaltyAmount > 0
            ? `Speaker cancelled after approval — 10% fine ₹${penaltyAmount.toLocaleString('en-IN')} assessed on ₹${baseCharge.toLocaleString('en-IN')}${note ? `: ${note}` : ''}`
            : `Speaker cancelled after approval${note ? `: ${note}` : ''}`,
        });

        notifyAdmins(tx, {
          bookingRequestId: params.id,
          type: NOTIFICATION_TYPE.GENERAL,
          title: `URGENT: Speaker cancelled ${row.reference} (10% fine)`,
          body: `${alloc.display_name} cancelled approved engagement "${row.event_name}". Fine assessed: ₹${penaltyAmount.toLocaleString('en-IN')}. Reassign speaker or review refund.`,
        });
      } else {
        recordStatusHistory(tx, {
          bookingRequestId: params.id,
          fromStatus: row.status,
          toStatus: row.status,
          actorRole: user.role,
          actorId: user.id,
          reason: `Speaker allocation ${effectiveDecision.toLowerCase()} by ${user.fullName}${note ? `: ${note}` : ''}`,
        });
        notifyAdmins(tx, {
          bookingRequestId: params.id,
          type: NOTIFICATION_TYPE.GENERAL,
          title: `Allocation ${effectiveDecision.toLowerCase()}: ${row.reference}`,
          body: `${alloc.display_name} ${effectiveDecision.toLowerCase()} the offer for "${row.event_name}".`,
        });
      }
      return tx.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    });

    sendJson(res, 200, {
      success: true,
      booking: formatBooking(updated, db, { includeDetails: true }),
      ...(createdPenalty ? { penalty: createdPenalty } : {}),
    });
  });

  // Admin/Sub-Admin: confirm booking after payment verification and generate invoice
  router.post('/api/bookings/:id/confirm', async (req, res, { params }) => {
    const admin = requirePermission(req, 'bookings');
    const db = getDb();
    const row = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Booking request not found');
    const paidRow = db.prepare('SELECT status FROM payment_requests WHERE booking_request_id = ?').get(params.id);
    if (row.status !== BOOKING_STATUS.PAYMENT_VERIFIED && paidRow?.status !== 'CAPTURED') {
      throw new AppError(400, 'Booking can only be confirmed after manual payment verification is complete.');
    }

    const now = nowIso();
    const updated = runInTransaction((tx) => {
      let invoice = tx.prepare('SELECT * FROM invoices WHERE booking_request_id = ?').get(params.id);
      if (!invoice) {
        const paymentReq = tx.prepare('SELECT invoice_number FROM payment_requests WHERE booking_request_id = ?').get(params.id);
        const invNumber = paymentReq?.invoice_number || generateInvoiceNumber();
        const invId = uuid();
        const subtotal = Number(row.agreed_amount || row.final_amount || 0);
        const taxAmount = Number(row.tax_amount || 0);
        const discountAmount = Number(row.discount_amount || 0);
        const totalAmount = Number(row.final_amount || subtotal + taxAmount - discountAmount);
        const spName = row.selected_speaker_id
          ? tx.prepare('SELECT display_name FROM speakers WHERE id = ?').get(row.selected_speaker_id)?.display_name
          : null;

        tx.prepare(`
          INSERT INTO invoices (id, booking_request_id, number, status, issue_date, subtotal, tax_amount, discount_amount, total_amount, currency, metadata_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(invId, params.id, invNumber, INVOICE_STATUS.PAID, now, subtotal, taxAmount, discountAmount, totalAmount, row.currency, JSON.stringify({ eventName: row.event_name, speakerName: spName }));
        invoice = tx.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
      }

      tx.prepare(`
        UPDATE booking_requests
        SET status = ?, previous_status = ?, status_changed_at = ?,
            confirmed_at = ?, confirmed_by_id = ?, invoice_id = ?,
            allocation_status = COALESCE(?, allocation_status), updated_at = ?
        WHERE id = ?
      `).run(BOOKING_STATUS.BOOKING_CONFIRMED, row.status, now, now, admin.id, invoice.id, ALLOCATION_STATUS.CONFIRMED, now, params.id);

      if (row.selected_speaker_id) {
        tx.prepare('UPDATE speakers SET booking_count = booking_count + 1, updated_at = ? WHERE id = ?').run(now, row.selected_speaker_id);
        tx.prepare(`UPDATE booking_speaker_allocations SET status = 'CONFIRMED' WHERE booking_request_id = ?`).run(params.id);
        // Mark availability date as CONFIRMED
        tx.prepare(`UPDATE speaker_availability SET status = 'CONFIRMED', is_available = 0 WHERE speaker_id = ? AND date = ?`).run(row.selected_speaker_id, row.event_date);
      }

      recordStatusHistory(tx, {
        bookingRequestId: params.id,
        fromStatus: row.status,
        toStatus: BOOKING_STATUS.BOOKING_CONFIRMED,
        actorRole: admin.role,
        actorId: admin.id,
        reason: `Booking confirmed and invoice ${invoice.number} issued`,
      });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'BOOKING_CONFIRMED',
        resource: 'booking_request',
        resourceId: params.id,
        after: { reference: row.reference, invoiceNumber: invoice.number },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      createNotification(tx, {
        profileId: row.customer_id,
        bookingRequestId: params.id,
        type: NOTIFICATION_TYPE.BOOKING_CONFIRMED,
        title: `Booking confirmed: ${row.reference}`,
        body: `Your event "${row.event_name}" is officially confirmed! Invoice ${invoice.number} is ready to view.`,
      });

      return tx.prepare('SELECT * FROM booking_requests WHERE id = ?').get(params.id);
    });

    const cust = db.prepare('SELECT full_name AS fullName, email FROM profiles WHERE id = ?').get(updated.customer_id);
    const sp = updated.selected_speaker_id ? db.prepare('SELECT display_name FROM speakers WHERE id = ?').get(updated.selected_speaker_id) : null;
    if (cust?.email) {
      await dispatchTemplateEmail({
        templateKey: 'booking_confirmation',
        to: cust.email,
        recipientName: cust.fullName,
        referenceType: 'booking',
        referenceId: updated.id,
        idempotencyKey: `bkg_confirm:${updated.id}`,
        variables: {
          customerName: cust.fullName,
          bookingReference: updated.reference,
          speakerName: sp?.display_name || 'Assigned Speaker',
          eventName: updated.event_name,
          eventDate: updated.event_date,
          eventLocation: [updated.venue_city, updated.venue_state].filter(Boolean).join(', ') || 'India',
        },
        db,
      });
    }

    sendJson(res, 200, { success: true, booking: formatBooking(updated, db, { includeDetails: true }) });
  });
}
