import { getDb, nowIso } from '../db/database.js';
import { AppError, sendJson } from '../utils/http.js';
import { requireAuth } from '../middleware/auth.js';

export function registerNotificationRoutes(router) {
  router.get('/api/notifications', async (req, res, { query }) => {
    const user = requireAuth(req);
    const db = getDb();
    const unreadOnly = query.get('unreadOnly') === 'true';

    const where = unreadOnly ? 'WHERE profile_id = ? AND read_at IS NULL' : 'WHERE profile_id = ?';
    const notifications = db.prepare(`
      SELECT id, booking_request_id AS bookingRequestId, type, channel, title, body, read_at AS readAt, created_at AS createdAt
      FROM notifications
      ${where}
      ORDER BY created_at DESC
      LIMIT 50
    `).all(user.id);

    const unreadCount = db.prepare('SELECT COUNT(*) AS count FROM notifications WHERE profile_id = ? AND read_at IS NULL').get(user.id).count;

    sendJson(res, 200, { success: true, notifications, unreadCount });
  });

  router.put('/api/notifications/read-all', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    db.prepare('UPDATE notifications SET read_at = ? WHERE profile_id = ? AND read_at IS NULL').run(nowIso(), user.id);
    sendJson(res, 200, { success: true });
  });

  router.put('/api/notifications/:id/read', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const notif = db.prepare('SELECT id, profile_id FROM notifications WHERE id = ?').get(params.id);
    if (!notif) throw new AppError(404, 'Notification not found');
    if (notif.profile_id !== user.id) throw new AppError(403, 'Not authorized');

    db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(nowIso(), params.id);
    sendJson(res, 200, { success: true });
  });
}
