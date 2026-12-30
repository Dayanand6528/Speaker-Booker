import { getDb, nowIso } from '../db/database.js';
import { AppError, sendJson, readJsonBody } from '../utils/http.js';
import { requireString, optionalString, requireDateString, requireEnum } from '../utils/validators.js';
import { uuid } from '../utils/crypto.js';
import { getAuthUser, hasRole, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../utils/constants.js';
import { hasPermission, isAnyAdmin } from '../utils/permissions.js';
import { logAdminActivity } from '../utils/workflow.js';

const AVAIL_STATUSES = ['AVAILABLE', 'TENTATIVE', 'UNAVAILABLE', 'CONFIRMED'];

export function registerAvailabilityRoutes(router) {
  router.get('/api/availability', async (req, res, { query }) => {
    const db = getDb();
    const user = getAuthUser(req);
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const speakerId = query.get('speakerId');
    const date = query.get('date');
    const isAvailable = query.get('isAvailable');
    const isOwnerSpeaker = Boolean(!isAdmin && speakerId && user?.speaker?.id === speakerId);
    const canSeePrivate = isAdmin || isOwnerSpeaker;

    const cond = canSeePrivate ? [] : [`a.status IN ('AVAILABLE', 'TENTATIVE')`, 'a.is_available = 1'];
    const params = [];
    if (speakerId) {
      cond.push('a.speaker_id = ?');
      params.push(speakerId);
    }
    if (date) {
      cond.push('a.date = ?');
      params.push(date);
    }
    if (isAvailable !== null && isAvailable !== '') {
      cond.push('a.is_available = ?');
      params.push(isAvailable === 'true' ? 1 : 0);
    }

    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const rows = db.prepare(`
      SELECT
        a.id, a.speaker_id AS speakerId, a.date, a.start_time AS startTime,
        a.end_time AS endTime, a.timezone, a.is_available AS isAvailable, a.status,
        ${canSeePrivate ? 'a.note,' : 'NULL AS note,'}
        s.display_name AS speakerName
      FROM speaker_availability a
      JOIN speakers s ON s.id = a.speaker_id
      ${where}
      ORDER BY a.date ASC, a.start_time ASC
    `).all(...params).map((r) => ({ ...r, isAvailable: Boolean(r.isAvailable), status: r.status || 'AVAILABLE' }));

    sendJson(res, 200, { success: true, availability: rows });
  });

  router.post('/api/availability', async (req, res) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const speakerId = requireString(body.speakerId, 'speakerId');

    const db = getDb();
    const speaker = db.prepare('SELECT id, profile_id, display_name FROM speakers WHERE id = ? AND soft_deleted_at IS NULL').get(speakerId);
    if (!speaker) throw new AppError(404, 'Speaker not found');

    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const canEdit = isAdmin || speaker.profile_id === user.id;
    if (!canEdit) throw new AppError(403, 'Not authorized to manage this speaker availability');

    const date = requireDateString(body.date, 'date').slice(0, 10);
    const startTime = requireString(body.startTime || '09:30', 'startTime', { min: 4, max: 8 });
    const endTime = requireString(body.endTime || '17:00', 'endTime', { min: 4, max: 8 });
    if (startTime >= endTime) {
      throw new AppError(400, 'End time must be after start time');
    }
    const timezone = optionalString(body.timezone, 'timezone', 60) || 'Asia/Kolkata';
    const note = optionalString(body.note ?? body.notes, 'note', 500);
    const status = body.status ? requireEnum(body.status, AVAIL_STATUSES, 'status') : (body.isAvailable === false ? 'UNAVAILABLE' : 'AVAILABLE');
    if (status === 'CONFIRMED' && !isAdmin) {
      throw new AppError(403, 'Only Admin can mark a date as CONFIRMED after booking approval');
    }
    const isAvailable = ['AVAILABLE', 'TENTATIVE'].includes(status) ? 1 : 0;

    const id = uuid();
    db.prepare(`
      INSERT INTO speaker_availability (id, speaker_id, date, start_time, end_time, timezone, is_available, status, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, speakerId, date, startTime, endTime, timezone, isAvailable, status, note);

    if (isAdmin) {
      logAdminActivity(db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'AVAILABILITY_ADDED',
        resource: 'speaker_availability',
        resourceId: id,
        after: { speaker: speaker.display_name, date, status, startTime, endTime },
      });
    }

    sendJson(res, 201, {
      success: true,
      availability: { id, speakerId, date, startTime, endTime, timezone, isAvailable: Boolean(isAvailable), status, note },
    });
  });

  router.put('/api/availability/:id', async (req, res, { params }) => {
    const user = requireAuth(req);
    const body = await readJsonBody(req);
    const db = getDb();
    const row = db.prepare(`
      SELECT a.*, s.profile_id FROM speaker_availability a
      JOIN speakers s ON s.id = a.speaker_id
      WHERE a.id = ?
    `).get(params.id);
    if (!row) throw new AppError(404, 'Availability slot not found');

    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const canEdit = isAdmin || row.profile_id === user.id;
    if (!canEdit) throw new AppError(403, 'Not authorized to update this slot');
    if (row.status === 'CONFIRMED' && !isAdmin) {
      throw new AppError(403, 'Confirmed bookings are locked and can only be modified by Admin');
    }

    const status = body.status ? requireEnum(body.status, AVAIL_STATUSES, 'status') : (body.isAvailable !== undefined ? (body.isAvailable ? 'AVAILABLE' : 'UNAVAILABLE') : row.status);
    if (status === 'CONFIRMED' && !isAdmin) {
      throw new AppError(403, 'Only Admin can mark a date as CONFIRMED');
    }
    const startTime = body.startTime !== undefined ? requireString(body.startTime, 'startTime', { min: 4, max: 8 }) : row.start_time;
    const endTime = body.endTime !== undefined ? requireString(body.endTime, 'endTime', { min: 4, max: 8 }) : row.end_time;
    if (startTime >= endTime) {
      throw new AppError(400, 'End time must be after start time');
    }
    const isAvailable = ['AVAILABLE', 'TENTATIVE'].includes(status) ? 1 : 0;
    const note = body.note !== undefined || body.notes !== undefined
      ? optionalString(body.note ?? body.notes, 'note', 500)
      : row.note;

    db.prepare('UPDATE speaker_availability SET start_time = ?, end_time = ?, is_available = ?, status = ?, note = ? WHERE id = ?').run(startTime, endTime, isAvailable, status, note, params.id);
    sendJson(res, 200, {
      success: true,
      availability: {
        id: row.id,
        speakerId: row.speaker_id,
        date: row.date,
        startTime,
        endTime,
        timezone: row.timezone,
        isAvailable: Boolean(isAvailable),
        status,
        note,
        updatedAt: nowIso(),
      },
    });
  });

  router.delete('/api/availability/:id', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare(`
      SELECT a.id, a.status, s.profile_id FROM speaker_availability a
      JOIN speakers s ON s.id = a.speaker_id
      WHERE a.id = ?
    `).get(params.id);
    if (!row) throw new AppError(404, 'Availability slot not found');
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const canEdit = isAdmin || row.profile_id === user.id;
    if (!canEdit) throw new AppError(403, 'Not authorized to delete this slot');
    if (row.status === 'CONFIRMED' && !isAdmin) {
      throw new AppError(403, 'Confirmed bookings cannot be removed by speaker; contact Admin');
    }
    db.prepare('DELETE FROM speaker_availability WHERE id = ?').run(params.id);
    sendJson(res, 200, { success: true });
  });

  // ---------------- Admin Availability Calendar ----------------
  const ADMIN_AVAIL_STATUSES = ['AVAILABLE', 'BUSY', 'UNAVAILABLE'];

  router.get('/api/admin-availability', async (req, res, { query }) => {
    const db = getDb();
    const isAdmin = hasRole(getAuthUser(req), ROLES.SUPER_ADMIN);
    const date = query.get('date');
    const cond = isAdmin ? [] : [`a.status = 'AVAILABLE'`];
    const params = [];
    if (date) {
      cond.push('a.date = ?');
      params.push(date);
    }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const rows = db.prepare(`
      SELECT
        a.id, a.admin_id AS adminId, a.date, a.start_time AS startTime, a.end_time AS endTime,
        a.timezone, a.status, a.public_note AS publicNote,
        ${isAdmin ? 'a.note,' : 'NULL AS note,'}
        p.full_name AS adminName
      FROM admin_availability a
      LEFT JOIN profiles p ON p.id = a.admin_id
      ${where}
      ORDER BY a.date ASC, a.start_time ASC
    `).all(...params);
    sendJson(res, 200, { success: true, availability: rows });
  });

  router.post('/api/admin-availability', async (req, res) => {
    const admin = requireAuth(req);
    if (!hasRole(admin, ROLES.SUPER_ADMIN)) throw new AppError(403, 'Admin access required');
    const body = await readJsonBody(req);
    const date = requireDateString(body.date, 'date').slice(0, 10);
    const startTime = requireString(body.startTime || '10:00', 'startTime', { min: 4, max: 8 });
    const endTime = requireString(body.endTime || '18:00', 'endTime', { min: 4, max: 8 });
    if (startTime >= endTime) throw new AppError(400, 'End time must be after start time');
    const timezone = optionalString(body.timezone, 'timezone', 60) || 'Asia/Kolkata';
    const status = body.status ? requireEnum(body.status, ADMIN_AVAIL_STATUSES, 'status') : 'AVAILABLE';
    const publicNote = optionalString(body.publicNote, 'publicNote', 240);
    const note = optionalString(body.note, 'note', 500);
    const id = uuid();
    const now = nowIso();
    const db = getDb();

    db.prepare(`
      INSERT INTO admin_availability (id, admin_id, date, start_time, end_time, timezone, status, public_note, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, admin.id, date, startTime, endTime, timezone, status, publicNote, note, now, now);

    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'ADMIN_AVAILABILITY_ADDED',
      resource: 'admin_availability',
      resourceId: id,
      after: { date, startTime, endTime, status, publicNote },
    });

    sendJson(res, 201, {
      success: true,
      availability: { id, adminId: admin.id, adminName: admin.fullName, date, startTime, endTime, timezone, status, publicNote, note },
    });
  });

  router.put('/api/admin-availability/:id', async (req, res, { params }) => {
    const admin = requireAuth(req);
    if (!hasRole(admin, ROLES.SUPER_ADMIN)) throw new AppError(403, 'Admin access required');
    const db = getDb();
    const row = db.prepare('SELECT * FROM admin_availability WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Admin availability slot not found');
    const body = await readJsonBody(req);
    const status = body.status ? requireEnum(body.status, ADMIN_AVAIL_STATUSES, 'status') : row.status;
    const startTime = body.startTime !== undefined ? requireString(body.startTime, 'startTime', { min: 4, max: 8 }) : row.start_time;
    const endTime = body.endTime !== undefined ? requireString(body.endTime, 'endTime', { min: 4, max: 8 }) : row.end_time;
    if (startTime >= endTime) throw new AppError(400, 'End time must be after start time');
    const publicNote = body.publicNote !== undefined ? optionalString(body.publicNote, 'publicNote', 240) : row.public_note;
    const note = body.note !== undefined ? optionalString(body.note, 'note', 500) : row.note;
    const now = nowIso();
    db.prepare('UPDATE admin_availability SET start_time = ?, end_time = ?, status = ?, public_note = ?, note = ?, updated_at = ? WHERE id = ?')
      .run(startTime, endTime, status, publicNote, note, now, params.id);
    sendJson(res, 200, { success: true, availability: { ...row, startTime, endTime, status, publicNote, note, updatedAt: now } });
  });

  router.delete('/api/admin-availability/:id', async (req, res, { params }) => {
    const admin = requireAuth(req);
    if (!hasRole(admin, ROLES.SUPER_ADMIN)) throw new AppError(403, 'Admin access required');
    const db = getDb();
    const existing = db.prepare('SELECT id FROM admin_availability WHERE id = ?').get(params.id);
    if (!existing) throw new AppError(404, 'Admin availability slot not found');
    db.prepare('DELETE FROM admin_availability WHERE id = ?').run(params.id);
    sendJson(res, 200, { success: true });
  });
}
