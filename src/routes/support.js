import { getDb, nowIso } from '../db/database.js';
import { AppError, getClientIp, sendJson, readJsonBody } from '../utils/http.js';
import { checkRateLimit } from '../utils/security.js';
import { requireString, optionalString, requireEnum } from '../utils/validators.js';
import { uuid } from '../utils/crypto.js';
import { getAuthUser, hasRole, requireAuth, requireRole } from '../middleware/auth.js';
import { ROLES, TICKET_PRIORITY, TICKET_STATUS } from '../utils/constants.js';
import { logAdminActivity } from '../utils/workflow.js';

export function registerSupportRoutes(router) {
  // Support tickets
  router.get('/api/tickets', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const isAdmin = hasRole(user, ROLES.SUPER_ADMIN);
    const rows = isAdmin
      ? db.prepare(`
          SELECT t.id, t.profile_id AS profileId, t.booking_request_id AS bookingRequestId,
                 t.subject, t.description, t.status, t.priority, t.created_at AS createdAt,
                 t.resolved_at AS resolvedAt, p.full_name AS customerName, p.email AS customerEmail
          FROM support_tickets t
          LEFT JOIN profiles p ON p.id = t.profile_id
          ORDER BY t.created_at DESC
        `).all()
      : db.prepare(`
          SELECT id, booking_request_id AS bookingRequestId, subject, description, status, priority,
                 created_at AS createdAt, resolved_at AS resolvedAt
          FROM support_tickets WHERE profile_id = ? ORDER BY created_at DESC
        `).all(user.id);
    sendJson(res, 200, { success: true, tickets: rows });
  });

  router.post('/api/tickets', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    checkRateLimit(`ticket:${user.id}`, { max: 15, windowMs: 10 * 60_000, db, ip: getClientIp(req), userId: user.id, path: '/api/tickets' });
    const body = await readJsonBody(req);
    const subject = requireString(body.subject, 'subject', { min: 3, max: 200 });
    const description = requireString(body.description, 'description', { min: 5, max: 3000 });
    const bookingRequestId = optionalString(body.bookingRequestId, 'bookingRequestId', 100);
    const priority = body.priority ? requireEnum(body.priority, TICKET_PRIORITY, 'priority') : TICKET_PRIORITY.NORMAL;

    if (bookingRequestId) {
      const br = db.prepare('SELECT id, customer_id FROM booking_requests WHERE id = ?').get(bookingRequestId);
      if (!br) throw new AppError(404, 'Referenced booking not found');
      if (!hasRole(user, ROLES.SUPER_ADMIN) && br.customer_id !== user.id) {
        throw new AppError(403, 'Not authorized to reference this booking');
      }
    }

    const id = uuid();
    const now = nowIso();
    db.prepare(`
      INSERT INTO support_tickets (id, profile_id, booking_request_id, subject, description, status, priority, created_at)
      VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?)
    `).run(id, user.id, bookingRequestId, subject, description, priority, now);

    sendJson(res, 201, {
      success: true,
      ticket: { id, subject, description, status: TICKET_STATUS.OPEN, priority, bookingRequestId, createdAt: now },
    });
  });

  router.patch('/api/tickets/:id', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const status = requireEnum(body.status, TICKET_STATUS, 'status');
    const db = getDb();
    const row = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Ticket not found');

    const resolvedAt = status === TICKET_STATUS.RESOLVED || status === TICKET_STATUS.CLOSED ? nowIso() : null;
    db.prepare('UPDATE support_tickets SET status = ?, resolved_at = ? WHERE id = ?').run(status, resolvedAt, params.id);
    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'TICKET_UPDATED',
      resource: 'support_ticket',
      resourceId: params.id,
      before: { status: row.status },
      after: { status },
    });
    sendJson(res, 200, { success: true, ticket: db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(params.id) });
  });

  // Testimonials (public sees published only; admin sees all)
  router.get('/api/testimonials', async (req, res) => {
    const user = getAuthUser(req);
    const isAdmin = hasRole(user, ROLES.SUPER_ADMIN);
    const db = getDb();
    const where = isAdmin ? '' : 'WHERE t.is_published = 1';
    const rows = db.prepare(`
      SELECT
        t.id, t.speaker_id AS speakerId, t.booking_request_id AS bookingRequestId,
        t.customer_name AS customerName,
        t.customer_role AS customerRole, t.rating, t.body, t.is_published AS isPublished,
        t.created_at AS createdAt, s.display_name AS speakerName
      FROM testimonials t
      LEFT JOIN speakers s ON s.id = t.speaker_id
      ${where}
      ORDER BY t.created_at DESC
    `).all().map((t) => ({ ...t, isPublished: Boolean(t.isPublished) }));

    sendJson(res, 200, { success: true, testimonials: rows });
  });

  router.post('/api/testimonials', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new AppError(400, 'Rating must be an integer between 1 and 5');
    }
    const text = requireString(body.body, 'body', { min: 10, max: 1500 });
    const bookingRequestId = requireString(body.bookingRequestId, 'bookingRequestId', { min: 3, max: 100 });
    const customerName = optionalString(body.customerName, 'customerName', 120) || user.fullName;
    const customerRole = optionalString(body.customerRole, 'customerRole', 120) || user.jobTitle || null;
    const requestedSpeakerId = optionalString(body.speakerId, 'speakerId', 100);
    const isPublished = hasRole(user, ROLES.SUPER_ADMIN) && body.isPublished ? 1 : 0;

    const db = getDb();
    const booking = db.prepare('SELECT id, customer_id, selected_speaker_id, status FROM booking_requests WHERE id = ? OR reference = ?').get(bookingRequestId, bookingRequestId);
    if (!booking) {
      throw new AppError(404, 'Booking not found');
    }
    // STRICT RULE: Only the customer who had a successful booking with that speaker can leave a review.
    if (booking.customer_id !== user.id) {
      throw new AppError(403, 'Only the customer who completed this booking can review the speaker.');
    }
    if (!['BOOKING_CONFIRMED', 'BOOKING_COMPLETED'].includes(booking.status)) {
      throw new AppError(403, 'Only successful confirmed or completed bookings are eligible to submit a review.');
    }
    if (!booking.selected_speaker_id) {
      throw new AppError(400, 'No speaker is allocated to this booking.');
    }
    if (requestedSpeakerId && requestedSpeakerId !== booking.selected_speaker_id) {
      throw new AppError(403, 'You can only review the speaker assigned to your successful booking.');
    }
    const existingReview = db.prepare('SELECT id FROM testimonials WHERE booking_request_id = ?').get(booking.id);
    if (existingReview) {
      throw new AppError(409, 'A review has already been submitted for this booking.');
    }

    const speakerId = booking.selected_speaker_id;
    const id = uuid();
    const now = nowIso();
    db.prepare(`
      INSERT INTO testimonials (id, speaker_id, booking_request_id, customer_name, customer_role, rating, body, is_published, approved_by_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, speakerId, booking.id, customerName, customerRole, rating, text, isPublished, isPublished ? user.id : null, now);

    sendJson(res, 201, {
      success: true,
      testimonial: { id, speakerId, bookingRequestId: booking.id, customerName, customerRole, rating, body: text, isPublished: Boolean(isPublished), createdAt: now },
    });
  });

  router.patch('/api/testimonials/:id', async (req, res, { params }) => {
    const admin = requireRole(req, ROLES.SUPER_ADMIN);
    const body = await readJsonBody(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM testimonials WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Testimonial not found');

    const isPublished = body.isPublished ? 1 : 0;
    db.prepare('UPDATE testimonials SET is_published = ?, approved_by_id = ? WHERE id = ?').run(isPublished, isPublished ? admin.id : null, params.id);
    sendJson(res, 200, { success: true, isPublished: Boolean(isPublished) });
  });
}
