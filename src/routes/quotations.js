import { config } from '../config.js';
import { getDb, runInTransaction, nowIso } from '../db/database.js';
import { AppError, sendJson, readJsonBody, getClientIp } from '../utils/http.js';
import {
  optionalIndianState,
  optionalPhoneE164,
  optionalPositiveNumber,
  optionalString,
  parseJsonSafe,
  requireEmail,
  requireEnum,
  requireString,
} from '../utils/validators.js';
import { checkRateLimit } from '../utils/security.js';
import { uuid } from '../utils/crypto.js';
import { requireAuth } from '../middleware/auth.js';
import { BOOKING_STATUS, NOTIFICATION_TYPE, ROLES } from '../utils/constants.js';
import { hasPermission, isAnyAdmin, requirePermission } from '../utils/permissions.js';
import { createNotification, logAdminActivity, notifyAdmins, recordStatusHistory } from '../utils/workflow.js';
import { dispatchTemplateEmail, getPlatformCareSettings } from '../utils/email-service.js';
import { generateQuotationPdfBuffer } from '../utils/pdf.js';

function genRef(prefix) {
  const year = new Date().getUTCFullYear();
  const code = uuid().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `${prefix}-${year}-${code}`;
}

function logQuotationHistory(tx, { quotationId = null, quotationRequestId = null, fromStatus = null, toStatus, actorId = null, actorRole = null, remarks = null }) {
  tx.prepare(`
    INSERT INTO quotation_status_history (id, quotation_id, quotation_request_id, from_status, to_status, actor_id, actor_role, remarks, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uuid(), quotationId, quotationRequestId, fromStatus, toStatus, actorId, actorRole, remarks, nowIso());
}

function formatQuotationRequest(row, db) {
  const speaker = row.speaker_id
    ? db.prepare('SELECT id, slug, display_name AS displayName, headline, photo_url AS photoUrl, city, state FROM speakers WHERE id = ?').get(row.speaker_id)
    : null;
  const assignee = row.assigned_admin_id
    ? db.prepare('SELECT id, full_name AS fullName, email FROM profiles WHERE id = ?').get(row.assigned_admin_id)
    : null;
  const linkedQuotation = db.prepare('SELECT id, quotation_number AS quotationNumber, status FROM quotations WHERE quotation_request_id = ? ORDER BY created_at DESC LIMIT 1').get(row.id);

  return {
    id: row.id,
    reference: row.reference,
    customerId: row.customer_id,
    speakerId: row.speaker_id,
    customerName: row.customer_name,
    organizationName: row.organization_name,
    email: row.email,
    phone: row.phone,
    eventName: row.event_name,
    eventType: row.event_type,
    eventDate: row.event_date,
    eventLocation: row.event_location,
    eventState: row.event_state,
    eventMode: row.event_mode,
    eventDurationMin: row.event_duration_min,
    expectedAudience: row.expected_audience,
    topicRequired: row.topic_required,
    additionalRequirements: row.additional_requirements,
    message: row.message,
    status: row.status,
    assignedAdminId: row.assigned_admin_id,
    assignedAdminName: assignee?.fullName || null,
    bookingRequestId: row.booking_request_id,
    speaker: speaker || null,
    speakerName: speaker?.displayName || 'Any suitable speaker',
    linkedQuotation: linkedQuotation || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatQuotation(row, db, { includeHistory = false } = {}) {
  const customer = db.prepare('SELECT id, full_name AS fullName, email, phone, company_name AS companyName, organization FROM profiles WHERE id = ?').get(row.customer_id);
  const speaker = row.speaker_id
    ? db.prepare('SELECT id, slug, display_name AS displayName, headline, photo_url AS photoUrl, city, state FROM speakers WHERE id = ?').get(row.speaker_id)
    : null;
  const items = db.prepare('SELECT id, label, category, amount, sort_order AS sortOrder FROM quotation_items WHERE quotation_id = ? ORDER BY sort_order ASC').all(row.id);
  const booking = row.booking_request_id
    ? db.prepare('SELECT id, reference, status FROM booking_requests WHERE id = ?').get(row.booking_request_id)
    : null;
  const reqRow = row.quotation_request_id
    ? db.prepare('SELECT id, reference, event_duration_min AS eventDurationMin, expected_audience AS expectedAudience, topic_required AS topicRequired FROM quotation_requests WHERE id = ?').get(row.quotation_request_id)
    : null;

  const out = {
    id: row.id,
    quotationNumber: row.quotation_number,
    quotationRequestId: row.quotation_request_id,
    requestReference: reqRow?.reference || null,
    customerId: row.customer_id,
    customerName: customer?.fullName || '',
    customerEmail: customer?.email || '',
    customerOrg: customer?.organization || customer?.companyName || '',
    speakerId: row.speaker_id,
    speakerName: speaker?.displayName || 'TBD',
    speaker: speaker || null,
    bookingRequestId: row.booking_request_id,
    booking: booking || null,
    eventName: row.event_name,
    eventType: row.event_type,
    eventDate: row.event_date,
    eventLocation: row.event_location,
    eventMode: row.event_mode,
    speakerFee: Number(row.speaker_fee || 0),
    travelCharges: Number(row.travel_charges || 0),
    accommodationCharges: Number(row.accommodation_charges || 0),
    otherCharges: Number(row.other_charges || 0),
    taxPercent: Number(row.tax_percent ?? 18),
    taxAmount: Number(row.tax_amount || 0),
    finalAmount: Number(row.final_amount || 0),
    currency: row.currency || 'INR',
    validityDate: row.validity_date,
    terms: row.terms,
    additionalInstructions: row.additional_instructions,
    status: row.status,
    sentAt: row.sent_at,
    viewedAt: row.viewed_at,
    respondedAt: row.responded_at,
    customerNote: row.customer_note,
    items,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (includeHistory) {
    out.history = db.prepare(`
      SELECT h.id, h.from_status AS fromStatus, h.to_status AS toStatus, h.actor_role AS actorRole, h.remarks, h.created_at AS createdAt, p.full_name AS actorName
      FROM quotation_status_history h
      LEFT JOIN profiles p ON p.id = h.actor_id
      WHERE h.quotation_id = ? OR (h.quotation_request_id IS NOT NULL AND h.quotation_request_id = ?)
      ORDER BY h.created_at DESC
    `).all(row.id, row.quotation_request_id || '__none__');
  }
  return out;
}

export function registerQuotationRoutes(router) {
  // ── 1. Submit Quotation Request (Customer — login required for ownership & tracking)
  router.post('/api/quotation-requests', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const ip = getClientIp(req);
    checkRateLimit(`qreq:${user.id}`, { max: 15, windowMs: 10 * 60_000, db, ip, userId: user.id, path: '/api/quotation-requests' });

    const body = await readJsonBody(req);
    if (body.website || body.hp) {
      throw new AppError(400, 'Submission rejected');
    }

    const customerName = requireString(body.customerName || user.fullName, 'customerName', { min: 2, max: 140 });
    const organizationName = optionalString(body.organizationName || user.companyName, 'organizationName', 180);
    const email = requireEmail(body.email || user.email);
    const phone = optionalPhoneE164(body.phone || user.phone || '', body.phoneCountry || 'IN', 'phone');
    if (!phone) {
      throw new AppError(400, 'Please enter a valid 10-digit Indian contact number.');
    }
    const eventName = requireString(body.eventName, 'eventName', { min: 2, max: 200 });
    const eventType = requireString(body.eventType || 'conference', 'eventType', { min: 2, max: 80 });
    const eventDate = requireString(body.eventDate, 'eventDate', { min: 8, max: 20 });
    if (Number.isNaN(new Date(eventDate).getTime())) {
      throw new AppError(400, 'Please provide a valid event date.');
    }
    const eventLocation = requireString(body.eventLocation, 'eventLocation', { min: 2, max: 200 });
    const eventState = optionalIndianState(body.eventState, 'eventState');
    const eventMode = requireEnum(String(body.eventMode || 'offline').toLowerCase(), ['offline', 'online', 'hybrid'], 'eventMode');
    const eventDurationMin = optionalPositiveNumber(body.eventDurationMin, 'eventDurationMin');
    const expectedAudience = optionalPositiveNumber(body.expectedAudience, 'expectedAudience');
    const speakerId = optionalString(body.speakerId, 'speakerId', 120);
    const topicRequired = optionalString(body.topicRequired, 'topicRequired', 240);
    const additionalRequirements = optionalString(body.additionalRequirements, 'additionalRequirements', 1500);
    const message = optionalString(body.message, 'message', 1500);

    let speaker = null;
    if (speakerId) {
      speaker = db.prepare('SELECT id, display_name FROM speakers WHERE (id = ? OR slug = ?) AND soft_deleted_at IS NULL').get(speakerId, speakerId);
      if (!speaker) throw new AppError(400, 'Selected speaker was not found.');
    }

    // Duplicate prevention within 2 minutes
    const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
    const dup = db.prepare(`
      SELECT id, reference FROM quotation_requests
      WHERE customer_id = ? AND LOWER(event_name) = LOWER(?) AND event_date = ? AND created_at >= ?
      LIMIT 1
    `).get(user.id, eventName, eventDate, twoMinAgo);
    if (dup) {
      throw new AppError(409, `A quotation request (${dup.reference}) for this exact event and date was just submitted.`);
    }

    const id = uuid();
    const reference = genRef('QR');
    const now = nowIso();

    runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO quotation_requests (
          id, reference, customer_id, speaker_id, customer_name, organization_name, email, phone,
          event_name, event_type, event_date, event_location, event_state, event_mode,
          event_duration_min, expected_audience, topic_required, additional_requirements, message,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Admin Review', ?, ?)
      `).run(
        id, reference, user.id, speaker?.id || null, customerName, organizationName, email, phone,
        eventName, eventType, eventDate, eventLocation, eventState, eventMode,
        eventDurationMin, expectedAudience, topicRequired, additionalRequirements, message,
        now, now
      );

      if (speaker?.id) {
        tx.prepare('INSERT OR IGNORE INTO quotation_request_speakers (id, quotation_request_id, speaker_id) VALUES (?, ?, ?)').run(uuid(), id, speaker.id);
      }

      logQuotationHistory(tx, {
        quotationRequestId: id,
        fromStatus: null,
        toStatus: 'Pending Admin Review',
        actorId: user.id,
        actorRole: user.role,
        remarks: `Quotation request submitted by ${customerName}.`,
      });

      notifyAdmins(tx, {
        type: NOTIFICATION_TYPE.BOOKING_SUBMITTED,
        title: `New quotation request: ${reference}`,
        body: `${customerName} requested a quotation for ${speaker?.displayName || 'a speaker'} ("${eventName}" on ${eventDate}).`,
      }, { permission: 'quotations' });
    });

    // Send acknowledgement to customer + notification to Super Admin (idempotent, logged)
    const care = getPlatformCareSettings(db);
    await dispatchTemplateEmail({
      templateKey: 'quotation_request_ack',
      to: email,
      recipientName: customerName,
      referenceType: 'quotation_request',
      referenceId: id,
      idempotencyKey: `qreq_ack:${id}`,
      variables: { reference, customerName, speakerName: speaker?.displayName || 'a recommended speaker', eventName, eventDate, eventLocation },
      db,
    });
    const adminRecipients = db.prepare(`
      SELECT DISTINCT p.email, p.full_name FROM profiles p
      JOIN user_roles ur ON ur.profile_id = p.id
      WHERE ur.role IN ('SUPER_ADMIN') AND ur.is_active = 1 AND p.user_status = 'ACTIVE'
    `).all();
    for (const adm of adminRecipients.slice(0, 3)) {
      await dispatchTemplateEmail({
        templateKey: 'quotation_request_admin',
        to: adm.email,
        recipientName: adm.full_name,
        referenceType: 'quotation_request',
        referenceId: id,
        idempotencyKey: `qreq_adm:${id}:${adm.email}`,
        variables: { reference, customerName, customerEmail: email, speakerName: speaker?.displayName || 'Any suitable speaker', eventName, eventDate, eventLocation },
        db,
      });
    }

    const created = db.prepare('SELECT * FROM quotation_requests WHERE id = ?').get(id);
    sendJson(res, 201, {
      success: true,
      quotationRequest: formatQuotationRequest(created, db),
      customerCareEmail: care.customerCareEmail,
      message: `Quotation request ${reference} submitted (Status: Pending Admin Review).`,
    });
  });

  // ── 2. List Quotation Requests
  router.get('/api/quotation-requests', async (req, res, { query }) => {
    const user = requireAuth(req);
    const db = getDb();
    const isAdminUser = isAnyAdmin(user) && hasPermission(user, 'quotations');
    const statusFilter = query.get('status')?.trim() || '';

    let rows;
    if (isAdminUser) {
      rows = statusFilter
        ? db.prepare('SELECT * FROM quotation_requests WHERE status = ? ORDER BY created_at DESC').all(statusFilter)
        : db.prepare('SELECT * FROM quotation_requests ORDER BY created_at DESC').all();
    } else {
      rows = db.prepare('SELECT * FROM quotation_requests WHERE customer_id = ? ORDER BY created_at DESC').all(user.id);
    }

    sendJson(res, 200, {
      success: true,
      requests: rows.map((r) => formatQuotationRequest(r, db)),
    });
  });

  // ── 3. Admin: assign sub-admin or update quotation request status
  router.patch('/api/quotation-requests/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'quotations');
    const body = await readJsonBody(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM quotation_requests WHERE id = ? OR reference = ?').get(params.id, params.id);
    if (!row) throw new AppError(404, 'Quotation request not found');

    const now = nowIso();
    const nextStatus = body.status !== undefined
      ? requireEnum(body.status, ['Pending Admin Review', 'Under Review', 'Draft', 'Quotation Sent', 'Accepted', 'Rejected', 'Expired', 'Cancelled'], 'status')
      : row.status;
    const assignedAdminId = body.assignedAdminId !== undefined ? (body.assignedAdminId || null) : row.assigned_admin_id;

    runInTransaction((tx) => {
      tx.prepare('UPDATE quotation_requests SET status = ?, assigned_admin_id = ?, updated_at = ? WHERE id = ?')
        .run(nextStatus, assignedAdminId, now, row.id);
      if (nextStatus !== row.status) {
        logQuotationHistory(tx, {
          quotationRequestId: row.id,
          fromStatus: row.status,
          toStatus: nextStatus,
          actorId: admin.id,
          actorRole: admin.role,
          remarks: optionalString(body.remarks, 'remarks', 500),
        });
      }
      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'QUOTATION_REQUEST_UPDATED',
        resource: 'quotation_request',
        resourceId: row.id,
        before: { status: row.status, assignedAdminId: row.assigned_admin_id },
        after: { status: nextStatus, assignedAdminId },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 200, {
      success: true,
      quotationRequest: formatQuotationRequest(db.prepare('SELECT * FROM quotation_requests WHERE id = ?').get(row.id), db),
    });
  });

  // ── 4. Admin: Create Draft Quotation (amounts remain PRIVATE until sent!)
  router.post('/api/quotations', async (req, res) => {
    const admin = requirePermission(req, 'quotations');
    const body = await readJsonBody(req);
    const db = getDb();
    const care = getPlatformCareSettings(db);

    const requestId = optionalString(body.quotationRequestId, 'quotationRequestId', 120);
    const reqRow = requestId
      ? db.prepare('SELECT * FROM quotation_requests WHERE id = ? OR reference = ?').get(requestId, requestId)
      : null;

    const customerId = reqRow?.customer_id || requireString(body.customerId, 'customerId');
    const speakerId = optionalString(body.speakerId, 'speakerId', 120) || reqRow?.speaker_id || null;
    const speaker = speakerId
      ? db.prepare('SELECT id, display_name FROM speakers WHERE id = ? OR slug = ?').get(speakerId, speakerId)
      : null;

    const eventName = requireString(body.eventName || reqRow?.event_name, 'eventName', { min: 2, max: 200 });
    const eventType = optionalString(body.eventType || reqRow?.event_type, 'eventType', 80) || 'conference';
    const eventDate = optionalString(body.eventDate || reqRow?.event_date, 'eventDate', 30);
    const eventLocation = optionalString(body.eventLocation || reqRow?.event_location, 'eventLocation', 200);
    const eventMode = optionalString(body.eventMode || reqRow?.event_mode, 'eventMode', 30) || 'offline';

    const speakerFee = optionalPositiveNumber(body.speakerFee, 'speakerFee') ?? 0;
    const travelCharges = optionalPositiveNumber(body.travelCharges, 'travelCharges') ?? 0;
    const accommodationCharges = optionalPositiveNumber(body.accommodationCharges, 'accommodationCharges') ?? 0;
    const otherCharges = optionalPositiveNumber(body.otherCharges, 'otherCharges') ?? 0;
    const taxPercent = body.taxPercent !== undefined && body.taxPercent !== ''
      ? (optionalPositiveNumber(body.taxPercent, 'taxPercent') ?? 0)
      : Number(care.defaultTaxPercent ?? 18);
    if (taxPercent > 100) {
      throw new AppError(400, 'Tax percentage must be between 0% and 100%.');
    }

    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const subtotal = round2(speakerFee + travelCharges + accommodationCharges + otherCharges);
    const taxAmount = round2(subtotal * (taxPercent / 100));
    const finalAmount = round2(subtotal + taxAmount);

    if (finalAmount <= 0) {
      throw new AppError(400, 'Quotation total must be greater than ₹0.');
    }

    const defaultValidity = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const validityDate = optionalString(body.validityDate, 'validityDate', 20) || defaultValidity;
    const terms = optionalString(body.terms, 'terms', 2000) || '50% advance may be required upon acceptance. Travel and accommodation outside city limits as stated. Final booking confirmation is issued upon manual payment verification.';
    const additionalInstructions = optionalString(body.additionalInstructions, 'additionalInstructions', 1500);

    const id = uuid();
    const quotationNumber = genRef('QT');
    const now = nowIso();

    runInTransaction((tx) => {
      tx.prepare(`
        INSERT INTO quotations (
          id, quotation_number, quotation_request_id, customer_id, speaker_id, event_name, event_type,
          event_date, event_location, event_mode, speaker_fee, travel_charges, accommodation_charges,
          other_charges, tax_percent, tax_amount, final_amount, currency, validity_date, terms,
          additional_instructions, status, created_by_id, updated_by_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, 'Draft', ?, ?, ?, ?)
      `).run(
        id, quotationNumber, reqRow?.id || null, customerId, speaker?.id || null, eventName, eventType,
        eventDate, eventLocation, eventMode, speakerFee, travelCharges, accommodationCharges,
        otherCharges, taxPercent, taxAmount, finalAmount, validityDate, terms,
        additionalInstructions, admin.id, admin.id, now, now
      );

      const lineItems = [
        ['Speaker Engagement Fee', 'fee', speakerFee],
        ['Travel Charges', 'travel', travelCharges],
        ['Accommodation Charges', 'accommodation', accommodationCharges],
        ['Other Additional Charges', 'other', otherCharges],
      ].filter(([, , amt]) => amt > 0 || amt === speakerFee);
      lineItems.forEach(([label, cat, amt], idx) => {
        tx.prepare('INSERT INTO quotation_items (id, quotation_id, label, category, amount, sort_order) VALUES (?, ?, ?, ?, ?, ?)').run(
          uuid(), id, label, cat, amt, idx + 1
        );
      });

      if (reqRow) {
        tx.prepare("UPDATE quotation_requests SET status = 'Draft', updated_at = ? WHERE id = ?").run(now, reqRow.id);
      }

      logQuotationHistory(tx, {
        quotationId: id,
        quotationRequestId: reqRow?.id || null,
        fromStatus: null,
        toStatus: 'Draft',
        actorId: admin.id,
        actorRole: admin.role,
        remarks: `Draft quotation ${quotationNumber} prepared.`,
      });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'QUOTATION_CREATED',
        resource: 'quotation',
        resourceId: id,
        after: { quotationNumber, speakerName: speaker?.display_name || null, finalAmount, status: 'Draft' },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 201, {
      success: true,
      quotation: formatQuotation(db.prepare('SELECT * FROM quotations WHERE id = ?').get(id), db, { includeHistory: true }),
    });
  });

  // ── 5. List Quotations (Customers NEVER see Draft quotations!)
  router.get('/api/quotations', async (req, res, { query }) => {
    const user = requireAuth(req);
    const db = getDb();
    const isAdminUser = isAnyAdmin(user) && hasPermission(user, 'quotations');
    const statusFilter = query.get('status')?.trim() || '';

    let rows;
    if (isAdminUser) {
      rows = statusFilter
        ? db.prepare('SELECT * FROM quotations WHERE status = ? ORDER BY created_at DESC').all(statusFilter)
        : db.prepare('SELECT * FROM quotations ORDER BY created_at DESC').all();
    } else {
      rows = db.prepare(`
        SELECT * FROM quotations
        WHERE customer_id = ? AND status != 'Draft'
        ORDER BY created_at DESC
      `).all(user.id);
    }
    sendJson(res, 200, { success: true, quotations: rows.map((r) => formatQuotation(r, db)) });
  });

  // ── 6. Get single Quotation (marks Sent -> Viewed on customer view)
  router.get('/api/quotations/:id', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM quotations WHERE id = ? OR quotation_number = ?').get(params.id, params.id);
    if (!row) throw new AppError(404, 'Quotation not found');

    const isAdminUser = isAnyAdmin(user) && hasPermission(user, 'quotations');
    if (!isAdminUser && row.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to view this quotation');
    }
    if (!isAdminUser && row.status === 'Draft') {
      throw new AppError(403, 'This quotation has not been sent yet.');
    }

    if (!isAdminUser && row.status === 'Sent') {
      const now = nowIso();
      runInTransaction((tx) => {
        tx.prepare("UPDATE quotations SET status = 'Viewed', viewed_at = ?, updated_at = ? WHERE id = ?").run(now, now, row.id);
        logQuotationHistory(tx, {
          quotationId: row.id,
          quotationRequestId: row.quotation_request_id,
          fromStatus: 'Sent',
          toStatus: 'Viewed',
          actorId: user.id,
          actorRole: user.role,
          remarks: 'Customer opened quotation.',
        });
      });
    }

    const fresh = db.prepare('SELECT * FROM quotations WHERE id = ?').get(row.id);
    sendJson(res, 200, { success: true, quotation: formatQuotation(fresh, db, { includeHistory: true }) });
  });

  // ── 7. Admin: Edit Draft Quotation
  router.patch('/api/quotations/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'quotations');
    const body = await readJsonBody(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM quotations WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Quotation not found');
    if (row.status !== 'Draft') {
      throw new AppError(400, 'Only Draft quotations can be edited. Cancel and create a revised quotation instead.');
    }

    const speakerFee = body.speakerFee !== undefined ? (optionalPositiveNumber(body.speakerFee, 'speakerFee') ?? 0) : Number(row.speaker_fee || 0);
    const travelCharges = body.travelCharges !== undefined ? (optionalPositiveNumber(body.travelCharges, 'travelCharges') ?? 0) : Number(row.travel_charges || 0);
    const accommodationCharges = body.accommodationCharges !== undefined ? (optionalPositiveNumber(body.accommodationCharges, 'accommodationCharges') ?? 0) : Number(row.accommodation_charges || 0);
    const otherCharges = body.otherCharges !== undefined ? (optionalPositiveNumber(body.otherCharges, 'otherCharges') ?? 0) : Number(row.other_charges || 0);
    const taxPercent = body.taxPercent !== undefined ? (optionalPositiveNumber(body.taxPercent, 'taxPercent') ?? 0) : Number(row.tax_percent ?? 18);
    if (taxPercent > 100) {
      throw new AppError(400, 'Tax percentage must be between 0% and 100%.');
    }

    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const subtotal = round2(speakerFee + travelCharges + accommodationCharges + otherCharges);
    const taxAmount = round2(subtotal * (taxPercent / 100));
    const finalAmount = round2(subtotal + taxAmount);
    if (finalAmount <= 0) throw new AppError(400, 'Quotation total must be greater than ₹0.');

    const validityDate = body.validityDate !== undefined ? optionalString(body.validityDate, 'validityDate', 20) : row.validity_date;
    const terms = body.terms !== undefined ? optionalString(body.terms, 'terms', 2000) : row.terms;
    const additionalInstructions = body.additionalInstructions !== undefined ? optionalString(body.additionalInstructions, 'additionalInstructions', 1500) : row.additional_instructions;
    const now = nowIso();

    runInTransaction((tx) => {
      tx.prepare(`
        UPDATE quotations
        SET speaker_fee = ?, travel_charges = ?, accommodation_charges = ?, other_charges = ?,
            tax_percent = ?, tax_amount = ?, final_amount = ?, validity_date = ?, terms = ?,
            additional_instructions = ?, updated_by_id = ?, updated_at = ?
        WHERE id = ?
      `).run(speakerFee, travelCharges, accommodationCharges, otherCharges, taxPercent, taxAmount, finalAmount, validityDate, terms, additionalInstructions, admin.id, now, row.id);

      tx.prepare('DELETE FROM quotation_items WHERE quotation_id = ?').run(row.id);
      const lineItems = [
        ['Speaker Engagement Fee', 'fee', speakerFee],
        ['Travel Charges', 'travel', travelCharges],
        ['Accommodation Charges', 'accommodation', accommodationCharges],
        ['Other Additional Charges', 'other', otherCharges],
      ].filter(([, , amt]) => amt > 0 || amt === speakerFee);
      lineItems.forEach(([label, cat, amt], idx) => {
        tx.prepare('INSERT INTO quotation_items (id, quotation_id, label, category, amount, sort_order) VALUES (?, ?, ?, ?, ?, ?)').run(uuid(), row.id, label, cat, amt, idx + 1);
      });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'QUOTATION_UPDATED',
        resource: 'quotation',
        resourceId: row.id,
        before: { finalAmount: row.final_amount },
        after: { finalAmount, validityDate },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 200, { success: true, quotation: formatQuotation(db.prepare('SELECT * FROM quotations WHERE id = ?').get(row.id), db, { includeHistory: true }) });
  });

  // ── 8. Admin: Send or Resend Quotation Email
  router.post('/api/quotations/:id/send', async (req, res, { params }) => {
    const admin = requirePermission(req, 'quotations');
    const db = getDb();
    const row = db.prepare('SELECT * FROM quotations WHERE id = ? OR quotation_number = ?').get(params.id, params.id);
    if (!row) throw new AppError(404, 'Quotation not found');
    if (['Accepted', 'Rejected', 'Cancelled'].includes(row.status)) {
      throw new AppError(400, `Cannot send a quotation that is already ${row.status}.`);
    }

    const isResend = ['Sent', 'Viewed'].includes(row.status);
    const now = nowIso();
    const nextStatus = isResend ? row.status : 'Sent';

    runInTransaction((tx) => {
      tx.prepare('UPDATE quotations SET status = ?, sent_at = ?, updated_by_id = ?, updated_at = ? WHERE id = ?')
        .run(nextStatus, now, admin.id, now, row.id);
      if (row.quotation_request_id) {
        tx.prepare("UPDATE quotation_requests SET status = 'Quotation Sent', updated_at = ? WHERE id = ?").run(now, row.quotation_request_id);
      }
      logQuotationHistory(tx, {
        quotationId: row.id,
        quotationRequestId: row.quotation_request_id,
        fromStatus: row.status,
        toStatus: nextStatus,
        actorId: admin.id,
        actorRole: admin.role,
        remarks: isResend ? 'Quotation re-sent to customer email.' : 'Quotation sent to customer email.',
      });
      createNotification(tx, {
        profileId: row.customer_id,
        type: NOTIFICATION_TYPE.GENERAL,
        title: `Quotation received: ${row.quotation_number}`,
        body: `Your quotation for "${row.event_name}" (INR ${Number(row.final_amount).toLocaleString('en-IN')}) is ready to review. Please accept or reject it in your dashboard.`,
      });
      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: isResend ? 'QUOTATION_RESENT' : 'QUOTATION_SENT',
        resource: 'quotation',
        resourceId: row.id,
        after: { quotationNumber: row.quotation_number, finalAmount: row.final_amount },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    const customer = db.prepare('SELECT full_name, email FROM profiles WHERE id = ?').get(row.customer_id);
    const speaker = row.speaker_id ? db.prepare('SELECT display_name FROM speakers WHERE id = ?').get(row.speaker_id) : null;
    const baseUrl = config.appUrl.replace(/\/$/, '');
    const emailRes = await dispatchTemplateEmail({
      templateKey: 'quotation_sent',
      to: customer?.email,
      recipientName: customer?.full_name,
      referenceType: 'quotation',
      referenceId: row.id,
      idempotencyKey: isResend ? `qt_resend:${row.id}:${Date.now()}` : `qt_sent:${row.id}`,
      variables: {
        customerName: customer?.full_name || 'Customer',
        quotationNumber: row.quotation_number,
        speakerName: speaker?.display_name || 'TBD',
        eventName: row.event_name,
        eventDate: row.event_date || 'TBD',
        finalAmount: `INR ${Number(row.final_amount).toLocaleString('en-IN')}`,
        validityDate: row.validity_date || 'N/A',
        viewUrl: `${baseUrl}/quotations/${encodeURIComponent(row.id)}`,
        pdfUrl: `${baseUrl}/api/quotations/${encodeURIComponent(row.id)}/pdf`,
      },
      db,
    });

    sendJson(res, 200, {
      success: true,
      emailStatus: emailRes,
      quotation: formatQuotation(db.prepare('SELECT * FROM quotations WHERE id = ?').get(row.id), db, { includeHistory: true }),
    });
  });

  // ── 9. Admin: Cancel Quotation
  router.post('/api/quotations/:id/cancel', async (req, res, { params }) => {
    const admin = requirePermission(req, 'quotations');
    const body = await readJsonBody(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM quotations WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Quotation not found');
    const remarks = optionalString(body.reason, 'reason', 500) || 'Cancelled by Admin.';
    const now = nowIso();

    runInTransaction((tx) => {
      tx.prepare("UPDATE quotations SET status = 'Cancelled', updated_by_id = ?, updated_at = ? WHERE id = ?").run(admin.id, now, row.id);
      if (row.quotation_request_id) {
        tx.prepare("UPDATE quotation_requests SET status = 'Cancelled', updated_at = ? WHERE id = ?").run(now, row.quotation_request_id);
      }
      logQuotationHistory(tx, {
        quotationId: row.id,
        quotationRequestId: row.quotation_request_id,
        fromStatus: row.status,
        toStatus: 'Cancelled',
        actorId: admin.id,
        actorRole: admin.role,
        remarks,
      });
      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'QUOTATION_CANCELLED',
        resource: 'quotation',
        resourceId: row.id,
        before: { status: row.status },
        after: { status: 'Cancelled', remarks },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 200, { success: true, quotation: formatQuotation(db.prepare('SELECT * FROM quotations WHERE id = ?').get(row.id), db, { includeHistory: true }) });
  });

  // ── 10. Customer: Accept, Reject, or Request Clarification
  router.post('/api/quotations/:id/respond', async (req, res, { params }) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const action = requireEnum(String(body.action || '').toLowerCase(), ['accept', 'reject', 'clarify'], 'action');
    const note = optionalString(body.note, 'note', 1000);
    const db = getDb();

    const row = db.prepare('SELECT * FROM quotations WHERE id = ? OR quotation_number = ?').get(params.id, params.id);
    if (!row) throw new AppError(404, 'Quotation not found');
    if (row.customer_id !== user.id) {
      throw new AppError(403, 'Only the recipient customer can respond to this quotation.');
    }
    if (!['Sent', 'Viewed'].includes(row.status)) {
      throw new AppError(400, `Cannot respond to a quotation while status is ${row.status}.`);
    }

    const now = nowIso();
    let createdBooking = null;

    if (action === 'clarify') {
      if (!note || note.length < 4) {
        throw new AppError(400, 'Please enter your clarification question (minimum 4 characters).');
      }
      runInTransaction((tx) => {
        tx.prepare('UPDATE quotations SET customer_note = ?, updated_at = ? WHERE id = ?').run(note, now, row.id);
        logQuotationHistory(tx, {
          quotationId: row.id,
          quotationRequestId: row.quotation_request_id,
          fromStatus: row.status,
          toStatus: row.status,
          actorId: user.id,
          actorRole: user.role,
          remarks: `Customer requested clarification: ${note}`,
        });
        notifyAdmins(tx, {
          type: NOTIFICATION_TYPE.BOOKING_QUESTION,
          title: `Clarification requested on ${row.quotation_number}`,
          body: `${user.fullName}: ${note}`,
        }, { permission: 'quotations' });
      });
      sendJson(res, 200, { success: true, status: row.status, message: 'Clarification request sent to our team.' });
      return;
    }

    if (action === 'reject') {
      runInTransaction((tx) => {
        tx.prepare("UPDATE quotations SET status = 'Rejected', customer_note = ?, responded_at = ?, updated_at = ? WHERE id = ?")
          .run(note, now, now, row.id);
        if (row.quotation_request_id) {
          tx.prepare("UPDATE quotation_requests SET status = 'Rejected', updated_at = ? WHERE id = ?").run(now, row.quotation_request_id);
        }
        logQuotationHistory(tx, {
          quotationId: row.id,
          quotationRequestId: row.quotation_request_id,
          fromStatus: row.status,
          toStatus: 'Rejected',
          actorId: user.id,
          actorRole: user.role,
          remarks: note ? `Customer rejected quotation: ${note}` : 'Customer rejected quotation.',
        });
        notifyAdmins(tx, {
          type: NOTIFICATION_TYPE.GENERAL,
          title: `Quotation rejected: ${row.quotation_number}`,
          body: `${user.fullName} declined ${row.quotation_number}.${note ? ` Note: ${note}` : ''}`,
        }, { permission: 'quotations' });
      });

      const admins = db.prepare(`SELECT DISTINCT p.email, p.full_name FROM profiles p JOIN user_roles ur ON ur.profile_id = p.id WHERE ur.role = 'SUPER_ADMIN' AND ur.is_active = 1`).all();
      for (const a of admins.slice(0, 2)) {
        await dispatchTemplateEmail({
          templateKey: 'quotation_rejected',
          to: a.email,
          recipientName: a.full_name,
          referenceType: 'quotation',
          referenceId: row.id,
          idempotencyKey: `qt_rej:${row.id}:${a.email}`,
          variables: { quotationNumber: row.quotation_number, eventName: row.event_name, customerName: user.fullName, customerNote: note || 'No note provided' },
          db,
        });
      }

      sendJson(res, 200, {
        success: true,
        quotation: formatQuotation(db.prepare('SELECT * FROM quotations WHERE id = ?').get(row.id), db, { includeHistory: true }),
      });
      return;
    }

    // action === 'accept': atomically create/update corresponding booking record (NOT confirmed yet — awaits manual payment verification!)
    const bookingId = row.booking_request_id || uuid();
    const bookingRef = genRef('BK');
    const qReq = row.quotation_request_id
      ? db.prepare('SELECT * FROM quotation_requests WHERE id = ?').get(row.quotation_request_id)
      : null;

    runInTransaction((tx) => {
      if (!row.booking_request_id) {
        tx.prepare(`
          INSERT INTO booking_requests (
            id, reference, customer_id, status, previous_status, status_changed_at,
            organization_name, event_name, event_type, event_date, event_mode,
            venue_city, venue_state, country, expected_audience, session_duration_min,
            notes, preferred_speaker_id, selected_speaker_id, allocation_status,
            agreed_amount, tax_amount, discount_amount, final_amount,
            contact_name, contact_email, contact_phone, request_source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'India', ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, 0, ?, ?, ?, ?, 'QUOTATION', ?, ?)
        `).run(
          bookingId,
          bookingRef,
          user.id,
          BOOKING_STATUS.QUOTATION_ACCEPTED,
          BOOKING_STATUS.QUOTATION_SENT,
          now,
          qReq?.organization_name || user.companyName || null,
          row.event_name,
          row.event_type || 'conference',
          row.event_date || now.slice(0, 10),
          row.event_mode || 'offline',
          row.event_location || qReq?.event_location || null,
          qReq?.event_state || null,
          qReq?.expected_audience || null,
          qReq?.event_duration_min || null,
          qReq?.additional_requirements || qReq?.message || null,
          row.speaker_id,
          row.speaker_id,
          Number(row.speaker_fee || 0) + Number(row.travel_charges || 0) + Number(row.accommodation_charges || 0) + Number(row.other_charges || 0),
          Number(row.tax_amount || 0),
          Number(row.final_amount || 0),
          qReq?.customer_name || user.fullName,
          qReq?.email || user.email,
          qReq?.phone || user.phone || null,
          now,
          now
        );
        recordStatusHistory(tx, {
          bookingRequestId: bookingId,
          fromStatus: BOOKING_STATUS.QUOTATION_SENT,
          toStatus: BOOKING_STATUS.QUOTATION_ACCEPTED,
          actorRole: user.role,
          actorId: user.id,
          reason: `Customer accepted quotation ${row.quotation_number}. Ready to request payment instructions.`,
        });
      }

      tx.prepare("UPDATE quotations SET status = 'Accepted', booking_request_id = ?, customer_note = ?, responded_at = ?, updated_at = ? WHERE id = ?")
        .run(bookingId, note, now, now, row.id);
      if (row.quotation_request_id) {
        tx.prepare("UPDATE quotation_requests SET status = 'Accepted', booking_request_id = ?, updated_at = ? WHERE id = ?")
          .run(bookingId, now, row.quotation_request_id);
      }
      logQuotationHistory(tx, {
        quotationId: row.id,
        quotationRequestId: row.quotation_request_id,
        fromStatus: row.status,
        toStatus: 'Accepted',
        actorId: user.id,
        actorRole: user.role,
        remarks: note ? `Customer accepted quotation: ${note}` : 'Customer accepted quotation.',
      });
      createNotification(tx, {
        profileId: user.id,
        bookingRequestId: bookingId,
        type: NOTIFICATION_TYPE.GENERAL,
        title: `Quotation accepted: ${row.quotation_number}`,
        body: `Booking ${bookingRef} created! Click "Request Payment Instructions" to coordinate payment with our customer-care team.`,
      });
      notifyAdmins(tx, {
        bookingRequestId: bookingId,
        type: NOTIFICATION_TYPE.GENERAL,
        title: `Quotation accepted: ${row.quotation_number}`,
        body: `${user.fullName} accepted quotation ${row.quotation_number} (INR ${Number(row.final_amount).toLocaleString('en-IN')}). Booking ${bookingRef} awaiting payment instructions.`,
      }, { permission: 'quotations' });
      createdBooking = tx.prepare('SELECT id, reference, status, final_amount AS finalAmount FROM booking_requests WHERE id = ?').get(bookingId);
    });

    const speaker = row.speaker_id ? db.prepare('SELECT display_name FROM speakers WHERE id = ?').get(row.speaker_id) : null;
    await dispatchTemplateEmail({
      templateKey: 'quotation_accepted',
      to: user.email,
      recipientName: user.fullName,
      referenceType: 'quotation',
      referenceId: row.id,
      idempotencyKey: `qt_acc:${row.id}`,
      variables: {
        customerName: user.fullName,
        quotationNumber: row.quotation_number,
        speakerName: speaker?.display_name || 'Speaker',
        eventName: row.event_name,
      },
      db,
    });

    sendJson(res, 200, {
      success: true,
      booking: createdBooking,
      quotation: formatQuotation(db.prepare('SELECT * FROM quotations WHERE id = ?').get(row.id), db, { includeHistory: true }),
      message: `Quotation accepted! Booking ${createdBooking?.reference || ''} created. You can now request payment instructions.`,
    });
  });

  // ── 11. Download Quotation PDF (real generated PDF binary, RBAC enforced!)
  router.get('/api/quotations/:id/pdf', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM quotations WHERE id = ? OR quotation_number = ?').get(params.id, params.id);
    if (!row) throw new AppError(404, 'Quotation not found');

    const isAdminUser = isAnyAdmin(user) && hasPermission(user, 'quotations');
    if (!isAdminUser && row.customer_id !== user.id) {
      throw new AppError(403, 'Not authorized to download this quotation');
    }
    if (!isAdminUser && row.status === 'Draft') {
      throw new AppError(403, 'Draft quotations cannot be downloaded by customers.');
    }

    const q = formatQuotation(row, db);
    const customer = db.prepare('SELECT full_name AS fullName, email, phone, company_name AS companyName, organization FROM profiles WHERE id = ?').get(row.customer_id);
    const speaker = row.speaker_id ? db.prepare('SELECT display_name AS displayName FROM speakers WHERE id = ?').get(row.speaker_id) : null;
    const organization = getPlatformCareSettings(db);

    const pdfBuf = generateQuotationPdfBuffer({ quotation: q, customer, speaker, organization });
    const safeFile = `${row.quotation_number.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${safeFile}"`,
      'Content-Length': pdfBuf.length,
      'Cache-Control': 'private, no-store',
    });
    res.end(pdfBuf);
  });
}
