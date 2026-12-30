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
  requireEnum,
  requireString,
} from '../utils/validators.js';
import { ALL_INDIA_STATES_AND_UTS } from '../utils/india.js';
import { checkRateLimit, validateSafeExternalUrl } from '../utils/security.js';
import { slugify, uuid } from '../utils/crypto.js';
import { getAuthUser, hasRole, requireAuth, requireRole } from '../middleware/auth.js';
import { ROLES, SPEAKER_STATUS, VERIFICATION_STATUS } from '../utils/constants.js';
import { hasPermission, isAnyAdmin, requirePermission } from '../utils/permissions.js';
import { logAdminActivity } from '../utils/workflow.js';
import { decryptField, encryptField, recordEncryptionMetadata } from '../utils/encryption.js';

function formatSpeaker(row, db, { includeDetails = false, isAdmin = false } = {}) {
  const categories = parseJsonSafe(row.categories_json, []);
  const expertiseAreas = parseJsonSafe(row.expertise_areas_json, []);
  const languages = parseJsonSafe(row.languages_json, []);
  const presentationTopics = parseJsonSafe(row.presentation_topics_json, []);
  const organizations = parseJsonSafe(row.organizations_json, []);
  const audienceTypes = parseJsonSafe(row.audience_types_json, []);
  const previousEngagements = parseJsonSafe(row.previous_engagements_json, []);
  const socialLinks = parseJsonSafe(row.social_links_json, {});

  const industries = parseJsonSafe(row.industries_json, []);
  const awards = parseJsonSafe(row.awards_json, []);
  const preferredFormats = parseJsonSafe(row.preferred_formats_json, []);
  const eventModes = parseJsonSafe(row.event_modes_json, ['offline', 'online']);

  const base = {
    id: row.id,
    slug: row.slug,
    name: row.display_name,
    displayName: row.display_name,
    headline: row.headline,
    title: row.headline,
    shortBio: row.short_bio,
    bio: row.short_bio,
    longBio: row.long_bio || row.short_bio,
    categories,
    expertiseAreas,
    expertise: expertiseAreas,
    languages,
    presentationTopics,
    organizations,
    industries,
    awards,
    preferredFormats,
    eventModes,
    audienceTypes,
    previousEngagements,
    isTedxSpeaker: Boolean(row.is_tedx_speaker),
    tedxTalks: row.tedx_talks || null,
    yearsOfExperience: row.years_of_experience ?? 10,
    education: row.education || null,
    websiteUrl: row.website_url || null,
    socialLinks,
    publicContactEmail: row.public_contact_email || null,
    verified: row.verification_status === VERIFICATION_STATUS.VERIFIED,
    verificationStatus: row.verification_status,
    speakerStatus: row.speaker_status,
    isPublic: Boolean(row.is_public),
    isFeatured: Boolean(row.is_featured),
    availabilityLabel: row.availability_label || 'Available on Request',
    photoUrl: row.photo_url || null,
    heroImageUrl: row.hero_image_url || null,
    videoUrl: row.video_url || null,
    city: row.city || null,
    state: row.state || null,
    country: 'India',
    travelRequired: Boolean(row.travel_required),
    ratingAverage: row.rating_average || 0,
    ratingCount: row.rating_count || 0,
    bookingCount: row.booking_count || 0,
    createdAt: row.created_at,
  };

  // STRICT PRIVACY & BUSINESS RULE:
  // Speaker fees, hourly rates, payment terms, private contacts, pricing notes, and payout credentials
  // are NEVER exposed on any public page or public API response! Admin/Sub-Admin only.
  if (isAdmin) {
    const feeMin = row.fee_range_min;
    const feeMax = row.fee_range_max;
    base.feeRangeMin = feeMin;
    base.feeRangeMax = feeMax;
    base.feeRange =
      feeMin && feeMax
        ? `${row.currency} ${Number(feeMin).toLocaleString('en-IN')} – ${Number(feeMax).toLocaleString('en-IN')}`
        : feeMin
          ? `From ${row.currency} ${Number(feeMin).toLocaleString('en-IN')}`
          : 'Not set';
    base.hourlyRate = row.hourly_rate ?? null;
    base.publicPaymentDetails = row.public_payment_details || null;
    base.showPublicPaymentDetails = Boolean(row.show_public_payment_details ?? 0);
    base.currency = row.currency;
    base.adminContactEmail = decryptField(row.admin_contact_email, { table: 'speakers', column: 'admin_contact_email' }) || null;
    base.adminContactPhone = decryptField(row.admin_contact_phone, { table: 'speakers', column: 'admin_contact_phone' }) || null;
    base.adminPricingNotes = decryptField(row.admin_pricing_notes, { table: 'speakers', column: 'admin_pricing_notes' }) || null;
    base.payoutUpiId = decryptField(row.payout_upi_id, { table: 'speakers', column: 'payout_upi_id' }) || null;
    base.payoutAccountHolder = decryptField(row.payout_account_holder, { table: 'speakers', column: 'payout_account_holder' }) || null;
    base.payoutBankName = decryptField(row.payout_bank_name, { table: 'speakers', column: 'payout_bank_name' }) || null;
    base.payoutAccountNumber = decryptField(row.payout_account_number, { table: 'speakers', column: 'payout_account_number' }) || null;
    base.payoutIfsc = decryptField(row.payout_ifsc, { table: 'speakers', column: 'payout_ifsc' }) || null;
  }

  if (!includeDetails) return base;

  const expertiseDetails = db.prepare(`
    SELECT id, topic, description, years_of_experience AS yearsOfExperience, proficiency
    FROM speaker_expertise WHERE speaker_id = ? ORDER BY sort_order ASC
  `).all(row.id);

  const achievements = db.prepare(`
    SELECT id, title, description, issuer, date, evidence_url AS evidenceUrl, is_verified AS isVerified
    FROM speaker_achievements WHERE speaker_id = ? ORDER BY date DESC
  `).all(row.id).map((a) => ({ ...a, isVerified: Boolean(a.isVerified) }));

  const media = db.prepare(`
    SELECT id, kind, url, thumbnail_url AS thumbnailUrl, title, duration_sec AS durationSec
    FROM speaker_media WHERE speaker_id = ? ORDER BY sort_order ASC
  `).all(row.id);

  const today = new Date().toISOString().slice(0, 10);
  const availability = db.prepare(`
    SELECT id, date, start_time AS startTime, end_time AS endTime, timezone, is_available AS isAvailable, status, note
    FROM speaker_availability
    WHERE speaker_id = ? AND is_available = 1 AND date >= ? AND status IN ('AVAILABLE', 'TENTATIVE')
    ORDER BY date ASC
    LIMIT 18
  `).all(row.id, today).map((s) => ({ ...s, isAvailable: Boolean(s.isAvailable) }));

  const testimonials = db.prepare(`
    SELECT id, customer_name AS customerName, customer_role AS customerRole, rating, body, created_at AS createdAt
    FROM testimonials
    WHERE speaker_id = ? AND is_published = 1
    ORDER BY created_at DESC
    LIMIT 6
  `).all(row.id);

  return { ...base, expertiseDetails, achievements, media, availability, testimonials };
}

export function registerSpeakerRoutes(router) {
  router.get('/api/speakers/categories', async (req, res) => {
    const user = getAuthUser(req);
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const db = getDb();
    const where = isAdmin ? '' : 'WHERE c.is_active = 1';
    const rows = db.prepare(`
      SELECT
        c.id, c.code, c.name, c.slug, c.description, c.icon, c.sort_order AS sortOrder, c.is_active AS isActive,
        COUNT(DISTINCT CASE WHEN s.is_public = 1 AND s.speaker_status = 'ACTIVE' AND s.soft_deleted_at IS NULL THEN s.id END) AS speakerCount
      FROM speaker_categories c
      LEFT JOIN speaker_category_relations r ON r.category_id = c.id
      LEFT JOIN speakers s ON s.id = r.speaker_id
      ${where}
      GROUP BY c.id
      ORDER BY c.sort_order ASC, c.name ASC
    `).all().map((c) => ({ ...c, isActive: Boolean(c.isActive) }));
    sendJson(res, 200, { categories: rows });
  });

  // Admin/Sub-Admin: create custom category
  router.post('/api/speakers/categories', async (req, res) => {
    const admin = requirePermission(req, 'speakers');
    const body = await readJsonBody(req);
    const name = requireString(body.name, 'name', { min: 2, max: 100 });
    const description = optionalString(body.description, 'description', 400);
    const icon = optionalString(body.icon, 'icon', 40) || 'star';
    const code = (body.code ? String(body.code) : name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
    const slug = slugify(name);

    const db = getDb();
    const dup = db.prepare('SELECT id FROM speaker_categories WHERE code = ? OR slug = ?').get(code, slug);
    if (dup) throw new AppError(409, 'Category with this name or code already exists');

    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM speaker_categories').get().m;
    const id = uuid();
    db.prepare(`
      INSERT INTO speaker_categories (id, code, name, slug, description, icon, sort_order, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `).run(id, code, name, slug, description, icon, maxOrder + 1);

    logAdminActivity(db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: 'CATEGORY_CREATED',
      resource: 'speaker_category',
      resourceId: id,
      after: { name, code, slug },
    });

    sendJson(res, 201, { success: true, category: { id, code, name, slug, description, icon, sortOrder: maxOrder + 1, isActive: true, speakerCount: 0 } });
  });

  // Admin/Sub-Admin: toggle/update category
  router.patch('/api/speakers/categories/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'speakers');
    const body = await readJsonBody(req);
    const db = getDb();
    const existing = db.prepare('SELECT * FROM speaker_categories WHERE id = ?').get(params.id);
    if (!existing) throw new AppError(404, 'Category not found');

    const name = body.name !== undefined ? requireString(body.name, 'name', { min: 2, max: 100 }) : existing.name;
    const description = body.description !== undefined ? optionalString(body.description, 'description', 400) : existing.description;
    const isActive = body.isActive === undefined ? existing.is_active : body.isActive ? 1 : 0;

    db.prepare('UPDATE speaker_categories SET name = ?, description = ?, is_active = ? WHERE id = ?').run(name, description, isActive, params.id);
    logAdminActivity(db, { actorId: admin.id, actorRole: admin.role, action: 'CATEGORY_UPDATED', resource: 'speaker_category', resourceId: params.id, after: { name, isActive: Boolean(isActive) } });
    sendJson(res, 200, { success: true, category: { ...existing, name, description, isActive: Boolean(isActive) } });
  });

  router.get('/api/speakers', async (req, res, { query }) => {
    const db = getDb();
    const user = getAuthUser(req);
    const ip = getClientIp(req);
    if (query.get('search')) {
      checkRateLimit(`search:${ip}`, { max: 90, windowMs: 60_000, db, ip, userId: user?.id || null, path: '/api/speakers' });
    }
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const includeAll = isAdmin && query.get('all') === 'true';

    const category = query.get('category')?.trim() || '';
    const topic = query.get('topic')?.trim() || '';
    const expertise = query.get('expertise')?.trim() || '';
    const industry = query.get('industry')?.trim() || '';
    const mode = query.get('mode')?.trim().toLowerCase() || '';
    const availability = query.get('availability')?.trim().toLowerCase() || '';
    const featured = query.get('featured');
    const search = query.get('search')?.trim() || '';
    const city = query.get('city')?.trim() || '';
    const state = query.get('state')?.trim() || '';
    const language = query.get('language')?.trim() || '';
    const minExperience = query.get('minExperience') || query.get('minExp');
    const eventType = query.get('eventType')?.trim().toLowerCase() || '';
    const sortBy = query.get('sort')?.trim().toLowerCase() || 'popular';
    const rawPageStr = query.get('page');
    const rawLimitStr = query.get('limit');
    const paginate = Boolean((rawPageStr && rawPageStr.trim() !== '') || (rawLimitStr && rawLimitStr.trim() !== ''));
    const rawPage = rawPageStr ? Number(rawPageStr) : 1;
    const rawLimit = rawLimitStr ? Number(rawLimitStr) : 12;
    const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 12;
    const offset = (page - 1) * limit;
    const tedx = query.get('tedx');
    const verified = query.get('verified');

    const conditions = ['s.soft_deleted_at IS NULL'];
    const params = [];

    if (!includeAll) {
      conditions.push(`s.is_public = 1 AND s.speaker_status = 'ACTIVE'`);
    }
    if (category) {
      conditions.push(`EXISTS (
        SELECT 1 FROM speaker_category_relations scr
        JOIN speaker_categories sc ON sc.id = scr.category_id
        WHERE scr.speaker_id = s.id AND (sc.slug = ? OR sc.code = ?)
      )`);
      params.push(category, category);
    }
    if (city) {
      conditions.push('LOWER(s.city) = LOWER(?)');
      params.push(city);
    }
    if (state) {
      conditions.push('LOWER(COALESCE(s.state, \'\')) = LOWER(?)');
      params.push(state);
    }
    if (language) {
      conditions.push('LOWER(s.languages_json) LIKE ?');
      params.push(`%${language.toLowerCase()}%`);
    }
    if (minExperience && Number.isFinite(Number(minExperience))) {
      conditions.push('COALESCE(s.years_of_experience, 0) >= ?');
      params.push(Number(minExperience));
    }
    if (tedx === 'true') {
      conditions.push('s.is_tedx_speaker = 1');
    }
    if (verified === 'true') {
      conditions.push(`s.verification_status = 'VERIFIED'`);
    }
    if (topic) {
      const likeTopic = `%${topic.toLowerCase()}%`;
      conditions.push(`(LOWER(COALESCE(s.presentation_topics_json, '[]')) LIKE ? OR LOWER(COALESCE(s.expertise_areas_json, '[]')) LIKE ?)`);
      params.push(likeTopic, likeTopic);
    }
    if (expertise) {
      conditions.push(`LOWER(COALESCE(s.expertise_areas_json, '[]')) LIKE ?`);
      params.push(`%${expertise.toLowerCase()}%`);
    }
    if (industry) {
      conditions.push(`(LOWER(COALESCE(s.industries_json, '[]')) LIKE ? OR LOWER(COALESCE(s.organizations_json, '[]')) LIKE ?)`);
      params.push(`%${industry.toLowerCase()}%`, `%${industry.toLowerCase()}%`);
    }
    if (mode && ['online', 'offline', 'hybrid'].includes(mode)) {
      conditions.push(`LOWER(COALESCE(s.event_modes_json, '["offline","online"]')) LIKE ?`);
      params.push(`%${mode}%`);
    }
    if (eventType) {
      const likeEt = `%${eventType}%`;
      conditions.push(`(LOWER(COALESCE(s.preferred_formats_json, '[]')) LIKE ? OR LOWER(COALESCE(s.presentation_topics_json, '[]')) LIKE ? OR LOWER(COALESCE(s.short_bio, '')) LIKE ? OR LOWER(COALESCE(s.headline, '')) LIKE ?)`);
      params.push(likeEt, likeEt, likeEt, likeEt);
    }
    if (availability) {
      conditions.push(`LOWER(COALESCE(s.availability_label, 'Available on Request')) LIKE ?`);
      params.push(`%${availability}%`);
    }
    if (featured === 'true') {
      conditions.push('s.is_featured = 1');
    }
    if (search) {
      const like = `%${search.toLowerCase()}%`;
      conditions.push(`(
        LOWER(s.display_name) LIKE ? OR
        LOWER(s.headline) LIKE ? OR
        LOWER(s.short_bio) LIKE ? OR
        LOWER(s.expertise_areas_json) LIKE ? OR
        LOWER(COALESCE(s.presentation_topics_json, '[]')) LIKE ? OR
        LOWER(COALESCE(s.city, '')) LIKE ? OR
        LOWER(COALESCE(s.state, '')) LIKE ?
      )`);
      params.push(like, like, like, like, like, like, like);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const orderClause =
      sortBy === 'name'
        ? 'ORDER BY LOWER(s.display_name) ASC'
        : sortBy === 'experience'
          ? 'ORDER BY COALESCE(s.years_of_experience, 0) DESC, LOWER(s.display_name) ASC'
          : sortBy === 'newest'
            ? 'ORDER BY s.created_at DESC'
            : 'ORDER BY s.is_featured DESC, s.rating_average DESC, s.booking_count DESC, s.created_at DESC';

    const total = db.prepare(`SELECT COUNT(*) AS c FROM speakers s ${whereClause}`).get(...params).c;
    const rows = paginate
      ? db.prepare(`SELECT s.* FROM speakers s ${whereClause} ${orderClause} LIMIT ? OFFSET ?`).all(...params, limit, offset)
      : db.prepare(`SELECT s.* FROM speakers s ${whereClause} ${orderClause}`).all(...params);

    const cities = db.prepare(`
      SELECT DISTINCT city FROM speakers WHERE city IS NOT NULL AND city != '' AND is_public = 1 AND speaker_status = 'ACTIVE' AND soft_deleted_at IS NULL ORDER BY city ASC
    `).all().map((r) => r.city);

    const languagesSet = new Set();
    const topicsSet = new Set();
    const expertiseSet = new Set();
    const industriesSet = new Set();
    db.prepare(`SELECT languages_json, presentation_topics_json, expertise_areas_json, industries_json, organizations_json FROM speakers WHERE is_public = 1 AND speaker_status = 'ACTIVE' AND soft_deleted_at IS NULL`).all()
      .forEach((r) => {
        parseJsonSafe(r.languages_json, []).forEach((l) => { if (l) languagesSet.add(l); });
        parseJsonSafe(r.presentation_topics_json, []).forEach((t) => { if (t) topicsSet.add(t); });
        parseJsonSafe(r.expertise_areas_json, []).forEach((t) => { if (t) { topicsSet.add(t); expertiseSet.add(t); } });
        parseJsonSafe(r.industries_json, []).forEach((i) => { if (i) industriesSet.add(i); });
        parseJsonSafe(r.organizations_json, []).forEach((i) => { if (i) industriesSet.add(i); });
      });

    sendJson(res, 200, {
      speakers: rows.map((r) => formatSpeaker(r, db, { isAdmin: includeAll })),
      pagination: paginate ? { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } : { page: 1, limit: total || 1, total, pages: 1 },
      cities,
      states: ALL_INDIA_STATES_AND_UTS,
      languages: [...languagesSet].sort(),
      topics: [...topicsSet].sort((a, b) => a.localeCompare(b)),
      expertise: [...expertiseSet].sort((a, b) => a.localeCompare(b)),
      industries: [...industriesSet].sort((a, b) => a.localeCompare(b)),
    });
  });

  // Authenticated speaker: view/manage own hourly rate, public payment terms, encrypted payout credentials, and penalties
  router.get('/api/speakers/me/payment-settings', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare('SELECT * FROM speakers WHERE profile_id = ? AND soft_deleted_at IS NULL').get(user.id);
    if (!row) throw new AppError(404, 'No speaker profile linked to this account');

    const penalties = db.prepare(`
      SELECT p.id, p.booking_request_id AS bookingRequestId, p.base_charge AS baseCharge,
             p.penalty_percent AS penaltyPercent, p.penalty_amount AS penaltyAmount,
             p.currency, p.reason, p.status, p.resolved_at AS resolvedAt, p.created_at AS createdAt,
             b.reference AS bookingReference, b.event_name AS eventName
      FROM speaker_penalties p
      JOIN booking_requests b ON b.id = p.booking_request_id
      WHERE p.speaker_id = ?
      ORDER BY p.created_at DESC
    `).all(row.id);

    sendJson(res, 200, {
      success: true,
      settings: {
        speakerId: row.id,
        slug: row.slug,
        hourlyRate: row.hourly_rate ?? null,
        publicPaymentDetails: row.public_payment_details || '',
        showPublicPaymentDetails: Boolean(row.show_public_payment_details ?? 1),
        payoutUpiId: decryptField(row.payout_upi_id, { table: 'speakers', column: 'payout_upi_id' }) || '',
        payoutAccountHolder: decryptField(row.payout_account_holder, { table: 'speakers', column: 'payout_account_holder' }) || '',
        payoutBankName: decryptField(row.payout_bank_name, { table: 'speakers', column: 'payout_bank_name' }) || '',
        payoutAccountNumber: decryptField(row.payout_account_number, { table: 'speakers', column: 'payout_account_number' }) || '',
        payoutIfsc: decryptField(row.payout_ifsc, { table: 'speakers', column: 'payout_ifsc' }) || '',
      },
      penalties,
    });
  });

  router.put('/api/speakers/me/payment-settings', async (req, res) => {
    const user = requireAuth(req);
    const db = getDb();
    const row = db.prepare('SELECT id, display_name FROM speakers WHERE profile_id = ? AND soft_deleted_at IS NULL').get(user.id);
    if (!row) throw new AppError(404, 'No speaker profile linked to this account');

    const body = await readJsonBody(req);
    const hourlyRate = optionalPositiveNumber(body.hourlyRate, 'hourlyRate');
    const publicPaymentDetails = optionalString(body.publicPaymentDetails, 'publicPaymentDetails', 1000);
    const showPublicPaymentDetails = body.showPublicPaymentDetails === undefined ? 1 : (body.showPublicPaymentDetails ? 1 : 0);

    const upiPlain = optionalString(body.payoutUpiId, 'payoutUpiId', 120);
    if (upiPlain && !/^[a-zA-Z0-9._-]{2,80}@[a-zA-Z0-9.-]{2,40}$/.test(upiPlain)) {
      throw new AppError(400, 'Enter a valid UPI ID (e.g. name@okaxis)');
    }
    const holderPlain = optionalString(body.payoutAccountHolder, 'payoutAccountHolder', 140);
    const bankPlain = optionalString(body.payoutBankName, 'payoutBankName', 140);
    const accPlain = optionalString(body.payoutAccountNumber, 'payoutAccountNumber', 40);
    if (accPlain && !/^[0-9]{6,22}$/.test(accPlain)) {
      throw new AppError(400, 'Bank account number must be 6–22 digits only');
    }
    const ifscPlain = optionalString(body.payoutIfsc, 'payoutIfsc', 20)?.toUpperCase() || null;
    if (ifscPlain && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscPlain)) {
      throw new AppError(400, 'Enter a valid 11-character Indian IFSC code (e.g. HDFC0001234)');
    }

    const encUpi = upiPlain ? encryptField(upiPlain, { table: 'speakers', column: 'payout_upi_id' }) : null;
    const encHolder = holderPlain ? encryptField(holderPlain, { table: 'speakers', column: 'payout_account_holder' }) : null;
    const encBank = bankPlain ? encryptField(bankPlain, { table: 'speakers', column: 'payout_bank_name' }) : null;
    const encAcc = accPlain ? encryptField(accPlain, { table: 'speakers', column: 'payout_account_number' }) : null;
    const encIfsc = ifscPlain ? encryptField(ifscPlain, { table: 'speakers', column: 'payout_ifsc' }) : null;

    runInTransaction((tx) => {
      tx.prepare(`
        UPDATE speakers
        SET hourly_rate = ?, public_payment_details = ?, show_public_payment_details = ?,
            payout_upi_id = ?, payout_account_holder = ?, payout_bank_name = ?,
            payout_account_number = ?, payout_ifsc = ?, updated_at = ?
        WHERE id = ?
      `).run(hourlyRate, publicPaymentDetails, showPublicPaymentDetails, encUpi, encHolder, encBank, encAcc, encIfsc, nowIso(), row.id);

      if (encUpi) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: row.id, columnName: 'payout_upi_id', purpose: 'speaker_payout_upi' });
      if (encHolder) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: row.id, columnName: 'payout_account_holder', purpose: 'speaker_payout_holder' });
      if (encBank) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: row.id, columnName: 'payout_bank_name', purpose: 'speaker_payout_bank' });
      if (encAcc) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: row.id, columnName: 'payout_account_number', purpose: 'speaker_payout_account_no' });
      if (encIfsc) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: row.id, columnName: 'payout_ifsc', purpose: 'speaker_payout_ifsc' });
    });

    sendJson(res, 200, {
      success: true,
      message: 'Payment settings saved (payout credentials encrypted with AES-256-GCM).',
      settings: {
        speakerId: row.id,
        hourlyRate,
        publicPaymentDetails: publicPaymentDetails || '',
        showPublicPaymentDetails: Boolean(showPublicPaymentDetails),
        payoutUpiId: upiPlain || '',
        payoutAccountHolder: holderPlain || '',
        payoutBankName: bankPlain || '',
        payoutAccountNumber: accPlain || '',
        payoutIfsc: ifscPlain || '',
      },
    });
  });

  // Controlled Speaker Update Requests (Speaker submits; Admin/Sub-Admin reviews & approves)
  router.get('/api/speaker-update-requests', async (req, res) => {
    requirePermission(req, 'speakers');
    const db = getDb();
    const rows = db.prepare(`
      SELECT r.id, r.speaker_id AS speakerId, r.payload_json AS payloadJson, r.status,
             r.admin_note AS adminNote, r.created_at AS createdAt,
             s.display_name AS speakerName, p.email AS submittedByEmail
      FROM speaker_update_requests r
      JOIN speakers s ON s.id = r.speaker_id
      JOIN profiles p ON p.id = r.profile_id
      ORDER BY r.created_at DESC
    `).all().map((r) => ({ ...r, payload: parseJsonSafe(r.payloadJson, {}) }));
    sendJson(res, 200, { requests: rows });
  });

  router.post('/api/speakers/:id/update-requests', async (req, res, { params }) => {
    const user = requireAuth(req);
    const db = getDb();
    const speaker = db.prepare('SELECT id, profile_id FROM speakers WHERE id = ?').get(params.id);
    if (!speaker) throw new AppError(404, 'Speaker not found');
    if (!isAnyAdmin(user) && speaker.profile_id !== user.id) {
      throw new AppError(403, 'Not authorized to submit updates for this speaker');
    }

    const body = await readJsonBody(req);
    const allowedPayload = {};
    if (body.headline !== undefined) allowedPayload.headline = requireString(body.headline, 'headline', { min: 2, max: 200 });
    if (body.shortBio !== undefined) allowedPayload.shortBio = requireString(body.shortBio, 'shortBio', { min: 10, max: 1500 });
    if (body.longBio !== undefined) allowedPayload.longBio = optionalString(body.longBio, 'longBio', 5000);
    if (body.education !== undefined) allowedPayload.education = optionalString(body.education, 'education', 500);
    if (body.websiteUrl !== undefined) allowedPayload.websiteUrl = validateSafeExternalUrl(body.websiteUrl, 'websiteUrl');
    if (!Object.keys(allowedPayload).length) throw new AppError(400, 'No valid fields provided for update request');

    const id = uuid();
    db.prepare(`
      INSERT INTO speaker_update_requests (id, speaker_id, profile_id, payload_json, status, created_at)
      VALUES (?, ?, ?, ?, 'PENDING', ?)
    `).run(id, speaker.id, user.id, JSON.stringify(allowedPayload), nowIso());
    sendJson(res, 201, { success: true, id, status: 'PENDING', message: 'Profile update submitted for Admin approval.' });
  });

  router.patch('/api/speaker-update-requests/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'speakers');
    const body = await readJsonBody(req);
    const decision = requireEnum(body.decision, ['APPROVED', 'REJECTED'], 'decision');
    const adminNote = optionalString(body.adminNote, 'adminNote', 500);

    const db = getDb();
    const row = db.prepare('SELECT * FROM speaker_update_requests WHERE id = ?').get(params.id);
    if (!row) throw new AppError(404, 'Update request not found');
    const now = nowIso();

    runInTransaction((tx) => {
      tx.prepare('UPDATE speaker_update_requests SET status = ?, admin_note = ?, reviewed_by_id = ?, reviewed_at = ? WHERE id = ?').run(
        decision,
        adminNote,
        admin.id,
        now,
        params.id
      );
      if (decision === 'APPROVED') {
        const p = parseJsonSafe(row.payload_json, {});
        const map = { headline: 'headline', shortBio: 'short_bio', longBio: 'long_bio', education: 'education', websiteUrl: 'website_url' };
        const sets = [];
        const vals = [];
        Object.entries(map).forEach(([k, col]) => {
          if (p[k] !== undefined) {
            sets.push(`${col} = ?`);
            vals.push(p[k]);
          }
        });
        if (sets.length) {
          sets.push('updated_at = ?');
          vals.push(now);
          tx.prepare(`UPDATE speakers SET ${sets.join(', ')} WHERE id = ?`).run(...vals, row.speaker_id);
        }
      }
      logAdminActivity(tx, { actorId: admin.id, actorRole: admin.role, action: `SPEAKER_UPDATE_${decision}`, resource: 'speaker_update_request', resourceId: params.id, after: { decision, adminNote } });
    });

    sendJson(res, 200, { success: true, status: decision });
  });

  router.get('/api/speakers/:idOrSlug', async (req, res, { params }) => {
    const db = getDb();
    const user = getAuthUser(req);
    const isAdmin = isAnyAdmin(user) && hasPermission(user, 'speakers');
    const row = db.prepare(`SELECT * FROM speakers WHERE (id = ? OR slug = ?) AND soft_deleted_at IS NULL`).get(params.idOrSlug, params.idOrSlug);
    if (!row) throw new AppError(404, 'Speaker not found');
    if (!isAdmin && (!row.is_public || row.speaker_status !== SPEAKER_STATUS.ACTIVE)) {
      throw new AppError(404, 'Speaker not found');
    }
    const speaker = formatSpeaker(row, db, { includeDetails: true, isAdmin });
    if (isAdmin) {
      const hasQ = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='quotation_requests'").get();
      if (hasQ) {
        speaker.associatedQuotationRequests = db.prepare(`
          SELECT id, reference, customer_name AS customerName, event_name AS eventName, event_date AS eventDate, status, created_at AS createdAt
          FROM quotation_requests WHERE speaker_id = ? ORDER BY created_at DESC LIMIT 20
        `).all(row.id);
      }
    }
    sendJson(res, 200, { speaker });
  });

  // Admin/Sub-Admin: create speaker
  router.post('/api/speakers', async (req, res) => {
    const admin = requirePermission(req, 'speakers');
    const body = await readJsonBody(req);

    const displayName = requireString(body.displayName || body.name, 'displayName', { min: 2, max: 140 });
    const headline = requireString(body.headline || body.title, 'headline', { min: 2, max: 200 });
    const shortBio = requireString(body.shortBio || body.bio, 'shortBio', { min: 10, max: 1500 });
    const longBio = optionalString(body.longBio, 'longBio', 5000);
    const city = optionalString(body.city, 'city', 100);
    const state = optionalIndianState(body.state, 'state');
    const country = assertIndiaCountry(body.country, 'country');
    const feeMin = optionalPositiveNumber(body.feeRangeMin, 'feeRangeMin');
    const feeMax = optionalPositiveNumber(body.feeRangeMax, 'feeRangeMax');
    if (feeMin !== null && feeMax !== null && feeMin > feeMax) {
      throw new AppError(400, 'feeRangeMin cannot exceed feeRangeMax');
    }
    const currency = optionalString(body.currency, 'currency', 10) || 'INR';
    const photoUrl = validateSafeExternalUrl(optionalString(body.photoUrl, 'photoUrl', 500), 'photoUrl');
    const videoUrl = validateSafeExternalUrl(optionalString(body.videoUrl, 'videoUrl', 500), 'videoUrl');
    const websiteUrl = validateSafeExternalUrl(optionalString(body.websiteUrl, 'websiteUrl', 500), 'websiteUrl');
    const yearsOfExperience = optionalPositiveNumber(body.yearsOfExperience, 'yearsOfExperience') ?? 10;
    const education = optionalString(body.education, 'education', 500);
    const isTedxSpeaker = body.isTedxSpeaker ? 1 : 0;
    const tedxTalks = optionalString(body.tedxTalks, 'tedxTalks', 500);
    const adminContactEmailPlain = optionalEmail(body.adminContactEmail, 'adminContactEmail');
    const adminContactPhonePlain = optionalPhoneE164(body.adminContactPhone, 'IN', 'adminContactPhone');
    const adminPricingNotesPlain = optionalString(body.adminPricingNotes, 'adminPricingNotes', 1000);
    const adminContactEmail = adminContactEmailPlain ? encryptField(adminContactEmailPlain, { table: 'speakers', column: 'admin_contact_email' }) : null;
    const adminContactPhone = adminContactPhonePlain ? encryptField(adminContactPhonePlain, { table: 'speakers', column: 'admin_contact_phone' }) : null;
    const adminPricingNotes = adminPricingNotesPlain ? encryptField(adminPricingNotesPlain, { table: 'speakers', column: 'admin_pricing_notes' }) : null;
    const publicContactEmail = optionalEmail(body.publicContactEmail, 'publicContactEmail');

    const categories = Array.isArray(body.categories) ? body.categories.filter(Boolean) : [];
    const expertiseAreas = Array.isArray(body.expertiseAreas)
      ? body.expertiseAreas.filter(Boolean)
      : typeof body.expertiseAreas === 'string'
        ? body.expertiseAreas.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const languages = Array.isArray(body.languages)
      ? body.languages.filter(Boolean)
      : typeof body.languages === 'string'
        ? body.languages.split(',').map((s) => s.trim()).filter(Boolean)
        : ['English'];
    const topics = Array.isArray(body.presentationTopics)
      ? body.presentationTopics.filter(Boolean)
      : typeof body.presentationTopics === 'string'
        ? body.presentationTopics.split('\n').map((s) => s.trim()).filter(Boolean)
        : [];
    const industries = Array.isArray(body.industries)
      ? body.industries.filter(Boolean)
      : typeof body.industries === 'string'
        ? body.industries.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const awards = Array.isArray(body.awards)
      ? body.awards.filter(Boolean)
      : typeof body.awards === 'string'
        ? body.awards.split('\n').map((s) => s.trim()).filter(Boolean)
        : [];
    const preferredFormats = Array.isArray(body.preferredFormats)
      ? body.preferredFormats.filter(Boolean)
      : typeof body.preferredFormats === 'string'
        ? body.preferredFormats.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const eventModes = Array.isArray(body.eventModes)
      ? body.eventModes.filter(Boolean)
      : typeof body.eventModes === 'string'
        ? body.eventModes.split(',').map((s) => s.trim()).filter(Boolean)
        : ['offline', 'online'];
    const availabilityLabel = optionalString(body.availabilityLabel, 'availabilityLabel', 80) || 'Available on Request';
    const isFeatured = body.isFeatured ? 1 : 0;
    const speakerStatus = body.speakerStatus
      ? requireEnum(body.speakerStatus, ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'UNPUBLISHED', 'ARCHIVED', 'SUSPENDED', 'REJECTED'], 'speakerStatus')
      : SPEAKER_STATUS.DRAFT;
    const verificationStatus = body.verificationStatus ? requireEnum(body.verificationStatus, VERIFICATION_STATUS, 'verificationStatus') : VERIFICATION_STATUS.PENDING;
    const isPublic = speakerStatus === 'ACTIVE' && body.isPublic ? 1 : 0;

    const id = uuid();
    const baseSlug = slugify(displayName) || `speaker-${id.slice(0, 6)}`;
    const now = nowIso();

    const speaker = runInTransaction((tx) => {
      const slugTaken = tx.prepare('SELECT id FROM speakers WHERE slug = ?').get(baseSlug);
      const slug = slugTaken ? `${baseSlug}-${id.slice(0, 5)}` : baseSlug;

      tx.prepare(`
        INSERT INTO speakers (
          id, slug, display_name, headline, short_bio, long_bio,
          categories_json, expertise_areas_json, languages_json,
          industries_json, awards_json, preferred_formats_json, event_modes_json,
          availability_label, is_featured,
          is_tedx_speaker, tedx_talks, years_of_experience, education, website_url,
          public_contact_email, admin_contact_email, admin_contact_phone, admin_pricing_notes,
          verification_status, verified_at, photo_url, video_url,
          presentation_topics_json, fee_range_min, fee_range_max, currency,
          city, state, country, travel_required, speaker_status, is_public,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, slug, displayName, headline, shortBio, longBio,
        JSON.stringify(categories), JSON.stringify(expertiseAreas), JSON.stringify(languages),
        JSON.stringify(industries), JSON.stringify(awards), JSON.stringify(preferredFormats), JSON.stringify(eventModes),
        availabilityLabel, isFeatured,
        isTedxSpeaker, tedxTalks, yearsOfExperience, education, websiteUrl,
        publicContactEmail, adminContactEmail, adminContactPhone, adminPricingNotes,
        verificationStatus, verificationStatus === VERIFICATION_STATUS.VERIFIED ? now : null, photoUrl, videoUrl,
        JSON.stringify(topics), feeMin, feeMax, 'INR',
        city, state, country, body.travelRequired ? 1 : 0, speakerStatus, isPublic,
        now, now
      );

      categories.forEach((code, idx) => {
        const cat = tx.prepare('SELECT id FROM speaker_categories WHERE code = ? OR slug = ?').get(code, code);
        if (cat) {
          tx.prepare(`INSERT OR IGNORE INTO speaker_category_relations (id, speaker_id, category_id, is_primary) VALUES (?, ?, ?, ?)`).run(uuid(), id, cat.id, idx === 0 ? 1 : 0);
        }
      });

      expertiseAreas.forEach((topic, idx) => {
        tx.prepare(`INSERT OR IGNORE INTO speaker_expertise (id, speaker_id, topic, proficiency, sort_order) VALUES (?, ?, ?, 'expert', ?)`).run(uuid(), id, topic, idx + 1);
      });

      if (adminContactEmail) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: id, columnName: 'admin_contact_email', purpose: 'private_speaker_email' });
      if (adminContactPhone) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: id, columnName: 'admin_contact_phone', purpose: 'private_speaker_phone' });
      if (adminPricingNotes) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: id, columnName: 'admin_pricing_notes', purpose: 'private_pricing_notes' });

      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'SPEAKER_CREATED',
        resource: 'speaker',
        resourceId: id,
        after: { displayName, speakerStatus, verificationStatus, isPublic: Boolean(isPublic) },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });

      return tx.prepare('SELECT * FROM speakers WHERE id = ?').get(id);
    });

    sendJson(res, 201, { success: true, speaker: formatSpeaker(speaker, getDb(), { includeDetails: true, isAdmin: true }) });
  });

  // Admin/Sub-Admin: update / verify / publish / unpublish / archive speaker
  router.patch('/api/speakers/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'speakers');
    const body = await readJsonBody(req);
    const db = getDb();
    const existing = db.prepare('SELECT * FROM speakers WHERE id = ? AND soft_deleted_at IS NULL').get(params.id);
    if (!existing) throw new AppError(404, 'Speaker not found');

    const updates = {};
    if (body.displayName !== undefined) updates.display_name = requireString(body.displayName, 'displayName', { min: 2, max: 140 });
    if (body.headline !== undefined) updates.headline = requireString(body.headline, 'headline', { min: 2, max: 200 });
    if (body.shortBio !== undefined) updates.short_bio = requireString(body.shortBio, 'shortBio', { min: 10, max: 1500 });
    if (body.longBio !== undefined) updates.long_bio = optionalString(body.longBio, 'longBio', 5000);
    if (body.city !== undefined) updates.city = optionalString(body.city, 'city', 100);
    if (body.state !== undefined) updates.state = optionalIndianState(body.state, 'state');
    if (body.country !== undefined) updates.country = assertIndiaCountry(body.country, 'country');
    if (body.education !== undefined) updates.education = optionalString(body.education, 'education', 500);
    if (body.yearsOfExperience !== undefined) updates.years_of_experience = optionalPositiveNumber(body.yearsOfExperience, 'yearsOfExperience');
    if (body.isTedxSpeaker !== undefined) updates.is_tedx_speaker = body.isTedxSpeaker ? 1 : 0;
    if (body.tedxTalks !== undefined) updates.tedx_talks = optionalString(body.tedxTalks, 'tedxTalks', 500);
    if (body.websiteUrl !== undefined) updates.website_url = validateSafeExternalUrl(optionalString(body.websiteUrl, 'websiteUrl', 500), 'websiteUrl');
    if (body.adminContactEmail !== undefined) {
      const plain = optionalEmail(body.adminContactEmail, 'adminContactEmail');
      updates.admin_contact_email = plain ? encryptField(plain, { table: 'speakers', column: 'admin_contact_email' }) : null;
    }
    if (body.adminContactPhone !== undefined) {
      const plain = optionalPhoneE164(body.adminContactPhone, 'IN', 'adminContactPhone');
      updates.admin_contact_phone = plain ? encryptField(plain, { table: 'speakers', column: 'admin_contact_phone' }) : null;
    }
    if (body.adminPricingNotes !== undefined) {
      const plain = optionalString(body.adminPricingNotes, 'adminPricingNotes', 1000);
      updates.admin_pricing_notes = plain ? encryptField(plain, { table: 'speakers', column: 'admin_pricing_notes' }) : null;
    }
    if (body.hourlyRate !== undefined) updates.hourly_rate = optionalPositiveNumber(body.hourlyRate, 'hourlyRate');
    if (body.publicPaymentDetails !== undefined) updates.public_payment_details = optionalString(body.publicPaymentDetails, 'publicPaymentDetails', 1000);
    if (body.showPublicPaymentDetails !== undefined) updates.show_public_payment_details = body.showPublicPaymentDetails ? 1 : 0;
    if (body.feeRangeMin !== undefined) updates.fee_range_min = optionalPositiveNumber(body.feeRangeMin, 'feeRangeMin');
    if (body.feeRangeMax !== undefined) updates.fee_range_max = optionalPositiveNumber(body.feeRangeMax, 'feeRangeMax');
    const effectiveMin = updates.fee_range_min !== undefined ? updates.fee_range_min : existing.fee_range_min;
    const effectiveMax = updates.fee_range_max !== undefined ? updates.fee_range_max : existing.fee_range_max;
    if (effectiveMin !== null && effectiveMax !== null && effectiveMin > effectiveMax) {
      throw new AppError(400, 'feeRangeMin cannot exceed feeRangeMax');
    }
    if (body.photoUrl !== undefined) updates.photo_url = validateSafeExternalUrl(optionalString(body.photoUrl, 'photoUrl', 500), 'photoUrl');
    if (body.categories !== undefined && Array.isArray(body.categories)) {
      updates.categories_json = JSON.stringify(body.categories.filter(Boolean));
    }
    if (body.expertiseAreas !== undefined) {
      const list = Array.isArray(body.expertiseAreas)
        ? body.expertiseAreas.filter(Boolean)
        : String(body.expertiseAreas).split(',').map((s) => s.trim()).filter(Boolean);
      updates.expertise_areas_json = JSON.stringify(list);
    }
    if (body.languages !== undefined) {
      const list = Array.isArray(body.languages)
        ? body.languages.filter(Boolean)
        : String(body.languages).split(',').map((s) => s.trim()).filter(Boolean);
      updates.languages_json = JSON.stringify(list);
    }
    if (body.presentationTopics !== undefined) {
      const list = Array.isArray(body.presentationTopics)
        ? body.presentationTopics.filter(Boolean)
        : String(body.presentationTopics).split('\n').map((s) => s.trim()).filter(Boolean);
      updates.presentation_topics_json = JSON.stringify(list);
    }
    if (body.isPublic !== undefined) updates.is_public = body.isPublic ? 1 : 0;
    if (body.isFeatured !== undefined) updates.is_featured = body.isFeatured ? 1 : 0;
    if (body.availabilityLabel !== undefined) updates.availability_label = optionalString(body.availabilityLabel, 'availabilityLabel', 80) || 'Available on Request';
    if (body.industries !== undefined) {
      const list = Array.isArray(body.industries) ? body.industries.filter(Boolean) : String(body.industries).split(',').map((s) => s.trim()).filter(Boolean);
      updates.industries_json = JSON.stringify(list);
    }
    if (body.awards !== undefined) {
      const list = Array.isArray(body.awards) ? body.awards.filter(Boolean) : String(body.awards).split('\n').map((s) => s.trim()).filter(Boolean);
      updates.awards_json = JSON.stringify(list);
    }
    if (body.preferredFormats !== undefined) {
      const list = Array.isArray(body.preferredFormats) ? body.preferredFormats.filter(Boolean) : String(body.preferredFormats).split(',').map((s) => s.trim()).filter(Boolean);
      updates.preferred_formats_json = JSON.stringify(list);
    }
    if (body.eventModes !== undefined) {
      const list = Array.isArray(body.eventModes) ? body.eventModes.filter(Boolean) : String(body.eventModes).split(',').map((s) => s.trim()).filter(Boolean);
      updates.event_modes_json = JSON.stringify(list);
    }
    if (body.speakerStatus !== undefined) {
      updates.speaker_status = requireEnum(body.speakerStatus, ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'UNPUBLISHED', 'ARCHIVED', 'SUSPENDED', 'REJECTED'], 'speakerStatus');
      if (['DRAFT', 'UNPUBLISHED', 'ARCHIVED', 'REJECTED', 'SUSPENDED'].includes(updates.speaker_status) && body.isPublic === undefined) {
        updates.is_public = 0;
      }
    }
    if (body.verificationStatus !== undefined) {
      const vs = requireEnum(body.verificationStatus, VERIFICATION_STATUS, 'verificationStatus');
      updates.verification_status = vs;
      if (vs === VERIFICATION_STATUS.VERIFIED) updates.verified_at = nowIso();
    }
    if (body.verificationNote !== undefined) updates.verification_note = optionalString(body.verificationNote, 'verificationNote', 500);

    if (!Object.keys(updates).length) {
      sendJson(res, 200, { success: true, speaker: formatSpeaker(existing, db, { includeDetails: true, isAdmin: true }) });
      return;
    }

    updates.updated_at = nowIso();
    const allFields = Object.keys(updates);
    const updated = runInTransaction((tx) => {
      tx.prepare(`UPDATE speakers SET ${allFields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`).run(...allFields.map((f) => updates[f]), params.id);
      if (updates.admin_contact_email) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: params.id, columnName: 'admin_contact_email', purpose: 'private_speaker_email' });
      if (updates.admin_contact_phone) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: params.id, columnName: 'admin_contact_phone', purpose: 'private_speaker_phone' });
      if (updates.admin_pricing_notes) recordEncryptionMetadata(tx, { tableName: 'speakers', recordId: params.id, columnName: 'admin_pricing_notes', purpose: 'private_pricing_notes' });
      if (body.categories !== undefined && Array.isArray(body.categories)) {
        const cats = body.categories.filter(Boolean);
        tx.prepare('DELETE FROM speaker_category_relations WHERE speaker_id = ?').run(params.id);
        cats.forEach((code, idx) => {
          const cat = tx.prepare('SELECT id FROM speaker_categories WHERE code = ? OR slug = ?').get(code, code);
          if (cat) {
            tx.prepare(`INSERT OR IGNORE INTO speaker_category_relations (id, speaker_id, category_id, is_primary) VALUES (?, ?, ?, ?)`).run(uuid(), params.id, cat.id, idx === 0 ? 1 : 0);
          }
        });
      }
      if (body.expertiseAreas !== undefined) {
        const list = parseJsonSafe(updates.expertise_areas_json, []);
        tx.prepare('DELETE FROM speaker_expertise WHERE speaker_id = ?').run(params.id);
        list.forEach((topic, idx) => {
          tx.prepare(`INSERT OR IGNORE INTO speaker_expertise (id, speaker_id, topic, proficiency, sort_order) VALUES (?, ?, ?, 'expert', ?)`).run(uuid(), params.id, topic, idx + 1);
        });
      }
      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: body.verificationStatus === VERIFICATION_STATUS.VERIFIED ? 'SPEAKER_VERIFIED' : 'SPEAKER_UPDATED',
        resource: 'speaker',
        resourceId: params.id,
        before: { speakerStatus: existing.speaker_status, verificationStatus: existing.verification_status, isPublic: Boolean(existing.is_public) },
        after: updates,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
      return tx.prepare('SELECT * FROM speakers WHERE id = ?').get(params.id);
    });

    sendJson(res, 200, { success: true, speaker: formatSpeaker(updated, db, { includeDetails: true, isAdmin: true }) });
  });

  // Admin/Sub-Admin: soft-delete / archive speaker (preserves historical bookings & audit trail)
  router.delete('/api/speakers/:id', async (req, res, { params }) => {
    const admin = requirePermission(req, 'speakers');
    const db = getDb();
    const existing = db.prepare('SELECT * FROM speakers WHERE id = ? AND soft_deleted_at IS NULL').get(params.id);
    if (!existing) throw new AppError(404, 'Speaker not found');

    const activeAlloc = db.prepare('SELECT COUNT(*) AS count FROM booking_speaker_allocations WHERE speaker_id = ?').get(params.id).count;
    const now = nowIso();
    runInTransaction((tx) => {
      if (activeAlloc > 0) {
        tx.prepare(`UPDATE speakers SET speaker_status = 'SUSPENDED', is_public = 0, soft_deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, params.id);
      } else {
        tx.prepare(`UPDATE speakers SET is_public = 0, soft_deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, params.id);
      }
      logAdminActivity(tx, {
        actorId: admin.id,
        actorRole: admin.role,
        action: 'SPEAKER_SOFT_DELETED',
        resource: 'speaker',
        resourceId: params.id,
        before: { displayName: existing.display_name },
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
      });
    });

    sendJson(res, 200, { success: true, softDeleted: true });
  });
}
