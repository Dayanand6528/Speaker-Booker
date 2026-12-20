import { config } from '../config.js';
import { getDb } from '../db/database.js';
import { sendJson } from '../utils/http.js';
import { requireRole } from '../middleware/auth.js';
import { ROLES } from '../utils/constants.js';
import { parseJsonSafe } from '../utils/validators.js';

export function registerDashboardRoutes(router) {
  router.get('/api/dashboard/stats', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
    const db = getDb();

    const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM profiles').get().c;
    const totalBookings = db.prepare('SELECT COUNT(*) AS c FROM booking_requests').get().c;
    const pendingRequests = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status IN ('SUBMITTED','UNDER_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','SPEAKER_AVAILABILITY_CHECKING')`).get().c;
    const awaitingPayment = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status IN ('PAYMENT_REQUESTED','PAYMENT_PENDING')`).get().c;
    const readyToConfirm = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status = 'PAYMENT_VERIFIED'`).get().c;
    const confirmedBookings = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status IN ('BOOKING_CONFIRMED','BOOKING_COMPLETED')`).get().c;
    const completedEvents = db.prepare(`SELECT COUNT(*) AS c FROM booking_requests WHERE status = 'BOOKING_COMPLETED'`).get().c;
    const totalSpeakers = db.prepare('SELECT COUNT(*) AS c FROM speakers WHERE soft_deleted_at IS NULL').get().c;
    const publishedSpeakers = db.prepare(`SELECT COUNT(*) AS c FROM speakers WHERE soft_deleted_at IS NULL AND is_public = 1 AND speaker_status = 'ACTIVE'`).get().c;
    const verifiedSpeakers = db.prepare(`SELECT COUNT(*) AS c FROM speakers WHERE soft_deleted_at IS NULL AND verification_status = 'VERIFIED'`).get().c;
    const revenueCaptured = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM payment_requests WHERE status = 'CAPTURED'`).get().total;
    const refundsTotal = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM refund_requests WHERE status = 'PROCESSED'`).get().total;
    const openTickets = db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE status IN ('OPEN','IN_PROGRESS')`).get().c;
    const pendingTestimonials = db.prepare('SELECT COUNT(*) AS c FROM testimonials WHERE is_published = 0').get().c;
    const securityAlerts = db.prepare(`SELECT COUNT(*) AS c FROM security_events WHERE severity IN ('HIGH', 'CRITICAL')`).get().c;
    const conversionRate = totalBookings ? Math.round((confirmedBookings / totalBookings) * 100) : 0;

    const statusBreakdown = db.prepare(`SELECT status, COUNT(*) AS count FROM booking_requests GROUP BY status ORDER BY count DESC`).all();
    const paymentDistribution = db.prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total FROM payment_requests GROUP BY status`).all();
    const monthlyBookings = db.prepare(`
      SELECT SUBSTR(created_at, 1, 7) AS month, COUNT(*) AS count, COALESCE(SUM(COALESCE(final_amount, budget_amount, 0)), 0) AS value
      FROM booking_requests
      GROUP BY month ORDER BY month ASC LIMIT 12
    `).all();

    sendJson(res, 200, {
      totalUsers,
      totalBookings,
      pendingRequests,
      awaitingPayment,
      readyToConfirm,
      confirmedBookings,
      completedEvents,
      totalSpeakers,
      publishedSpeakers,
      verifiedSpeakers,
      revenueCaptured,
      refundsTotal,
      conversionRate,
      openTickets,
      pendingTestimonials,
      securityAlerts,
      statusBreakdown,
      paymentDistribution,
      monthlyBookings,
      system: {
        nodeVersion: process.version,
        database: 'SQLite (node:sqlite)',
        razorpayMode: config.isRazorpayLive ? 'live' : 'sandbox',
        supabaseConfigured: config.isSupabaseConfigured,
        redisConfigured: config.isRedisConfigured,
      },
    });
  });

  router.get('/api/dashboard/activity', async (req, res) => {
    requireRole(req, ROLES.SUPER_ADMIN);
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
    requireRole(req, ROLES.SUPER_ADMIN);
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
      LIMIT 60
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
