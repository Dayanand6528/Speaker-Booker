import { config } from '../config.js';
import { getDb } from '../db/database.js';
import { sendJson } from '../utils/http.js';
import { requireAnyAdmin, requirePermission } from '../utils/permissions.js';
import { parseJsonSafe } from '../utils/validators.js';

export function registerDashboardRoutes(router) {
  router.get('/api/dashboard/stats', async (req, res) => {
    requireAnyAdmin(req);
    const db = getDb();

    const totalSpeakers = db.prepare('SELECT COUNT(*) AS c FROM speakers WHERE soft_deleted_at IS NULL').get().c;
    const activeSpeakers = db.prepare(`SELECT COUNT(*) AS c FROM speakers WHERE soft_deleted_at IS NULL AND is_public = 1 AND speaker_status = 'ACTIVE'`).get().c;
    const newQuotationRequests = db.prepare(`SELECT COUNT(*) AS c FROM quotation_requests WHERE status IN ('Pending Admin Review', 'Under Review')`).get().c;
    const pendingQuotations = db.prepare(`SELECT COUNT(*) AS c FROM quotations WHERE status IN ('Draft', 'Sent', 'Viewed')`).get().c;
    const acceptedQuotations = db.prepare(`SELECT COUNT(*) AS c FROM quotations WHERE status = 'Accepted'`).get().c;
    const activeBookings = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status NOT IN ('REJECTED', 'BOOKING_CANCELLED', 'REFUNDED', 'BOOKING_COMPLETED')`).get().c;
    const pendingPaymentVerifications = db.prepare(`SELECT COUNT(*) AS c FROM payment_requests WHERE status IN ('PENDING', 'UNDER_VERIFICATION', 'PROOF_REQUESTED', 'AUTHENTICATED', 'CREATED')`).get().c;
    const confirmedPayments = db.prepare(`SELECT COUNT(*) AS c FROM payment_requests WHERE status = 'CAPTURED'`).get().c;
    const pendingRefundRequests = db.prepare(`SELECT COUNT(*) AS c FROM refund_requests WHERE status IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING')`).get().c;

    const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM profiles').get().c;
    const totalBookings = db.prepare('SELECT COUNT(*) AS c FROM booking_requests').get().c;
    const confirmedBookings = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status IN ('BOOKING_CONFIRMED','BOOKING_COMPLETED')`).get().c;
    const revenueCaptured = db.prepare(`SELECT COALESCE(SUM(COALESCE(NULLIF(amount_received, 0), amount)), 0) AS total FROM payment_requests WHERE status = 'CAPTURED'`).get().total;
    const refundsTotal = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM refund_requests WHERE status IN ('PROCESSED','REFUNDED','PARTIALLY_REFUNDED')`).get().total;

    sendJson(res, 200, {
      // 9 Focused Operational Summary Cards
      totalSpeakers,
      activeSpeakers,
      newQuotationRequests,
      pendingQuotations,
      acceptedQuotations,
      activeBookings,
      pendingPaymentVerifications,
      confirmedPayments,
      pendingRefundRequests,
      // Auxiliary operational totals
      totalUsers,
      totalBookings,
      confirmedBookings,
      revenueCaptured,
      refundsTotal,
      system: {
        nodeVersion: process.version,
        paymentMode: 'manual_verification',
        supabaseConfigured: config.isSupabaseConfigured,
      },
    });
  });

  router.get('/api/dashboard/activity', async (req, res) => {
    requireAnyAdmin(req);
    const db = getDb();

    const rows = db.prepare(`
      SELECT
        h.id, h.booking_request_id AS bookingRequestId, h.from_status AS fromStatus,
        h.to_status AS toStatus, h.actor_role AS actorRole, h.reason, h.created_at AS createdAt,
        b.reference AS bookingReference, b.event_name AS eventName,
        p.full_name AS actorName
      FROM booking_status_history h
      JOIN booking_requests b ON b.id = h.booking_request_id
      LEFT JOIN profiles p ON p.id = h.actor_id
      ORDER BY h.created_at DESC
      LIMIT 25
    `).all();

    sendJson(res, 200, { activity: rows });
  });

  router.get('/api/dashboard/audit-logs', async (req, res) => {
    requirePermission(req, 'reports');
    const db = getDb();

    const logs = db.prepare(`
      SELECT
        l.id, l.actor_id AS actorId, l.actor_role AS actorRole, l.action, l.resource,
        l.resource_id AS resourceId, l.before_json AS beforeJson, l.after_json AS afterJson,
        l.ip_address AS ipAddress, l.created_at AS createdAt,
        p.full_name AS actorName, p.email AS actorEmail
      FROM admin_activity_logs l
      LEFT JOIN profiles p ON p.id = l.actor_id
      ORDER BY l.created_at DESC
      LIMIT 100
    `).all().map((l) => ({
      id: l.id,
      actorId: l.actorId,
      actorName: l.actorName || 'System',
      actorEmail: l.actorEmail || null,
      actorRole: l.actorRole,
      action: l.action,
      resource: l.resource,
      resourceId: l.resourceId,
      before: parseJsonSafe(l.beforeJson, null),
      after: parseJsonSafe(l.afterJson, null),
      ipAddress: l.ipAddress,
      createdAt: l.createdAt,
    }));

    sendJson(res, 200, { logs });
  });
}
