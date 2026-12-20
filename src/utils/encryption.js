import crypto from 'node:crypto';
import { config } from '../config.js';

export const ENCRYPTION_ALGORITHM = 'aes-256-gcm';
export const ENCRYPTION_ALGORITHM_LABEL = 'AES-256-GCM';
export const ENVELOPE_VERSION = 'v1';
export const ENVELOPE_PREFIX = `enc:${ENVELOPE_VERSION}:${ENCRYPTION_ALGORITHM}:`;
const IV_LENGTH_BYTES = 12;
const TAG_LENGTH_BYTES = 16;

function getMasterKeyBuffer() {
  const hex = String(config.dataEncryptionKey || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('DATA_ENCRYPTION_KEY must be a 64-character hex string (32 bytes / 256 bits).');
  }
  return Buffer.from(hex, 'hex');
}

export function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Encrypts sensitive plaintext with reversible authenticated AES-256-GCM encryption.
 * Envelope format stored in DB:
 *   enc:v1:aes-256-gcm:<keyId>:<ivBase64>:<authTagBase64>:<ciphertextBase64>
 * AAD binds the ciphertext to its table + column so it cannot be swapped between columns.
 */
export function encryptField(plaintext, { table = 'generic', column = 'value' } = {}) {
  if (plaintext === null || plaintext === undefined) return null;
  const str = String(plaintext);
  if (!str) return str;
  if (isEncrypted(str)) return str;

  const key = getMasterKeyBuffer();
  const keyId = config.dataEncryptionKeyId || 'k1';
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const aad = Buffer.from(`${table}:${column}`, 'utf8');

  const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv, { authTagLength: TAG_LENGTH_BYTES });
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENVELOPE_PREFIX}${keyId}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts an AES-256-GCM envelope produced by encryptField().
 * Transparently passes through legacy unencrypted plaintext so existing rows keep working
 * while migrating to encrypted storage.
 */
export function decryptField(storedValue, { table = 'generic', column = 'value' } = {}) {
  if (storedValue === null || storedValue === undefined) return null;
  const str = String(storedValue);
  if (!str || !isEncrypted(str)) return str;

  const rest = str.slice(ENVELOPE_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 4) {
    throw new Error(`Malformed encrypted envelope in ${table}.${column}`);
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const key = getMasterKeyBuffer();
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ctB64, 'base64');
  const aad = Buffer.from(`${table}:${column}`, 'utf8');

  const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, iv, { authTagLength: TAG_LENGTH_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Deterministic keyed HMAC-SHA256 blind index for exact-match lookups without exposing plaintext.
 */
export function computeBlindIndex(value) {
  if (!value) return null;
  const normalized = String(value).trim().toLowerCase();
  return crypto.createHmac('sha256', getMasterKeyBuffer()).update(`idx:${normalized}`, 'utf8').digest('hex');
}

export function ensureEncryptionKeyRegistry(db) {
  const now = new Date().toISOString();
  const keyId = config.dataEncryptionKeyId || 'k1';

  db.prepare(`
    INSERT INTO encryption_key_registry (
      key_id, algorithm, version, mode, is_decryptable,
      key_length_bits, iv_length_bytes, tag_length_bytes, aad_binding,
      key_storage, status, notes, created_at
    ) VALUES (?, ?, ?, 'GCM', 1, 256, ?, ?, 'table:column', 'ENV:DATA_ENCRYPTION_KEY', 'ACTIVE', ?, ?)
    ON CONFLICT(key_id) DO UPDATE SET
      algorithm = excluded.algorithm,
      version = excluded.version,
      key_storage = excluded.key_storage,
      status = 'ACTIVE'
  `).run(
    keyId,
    ENCRYPTION_ALGORITHM_LABEL,
    ENVELOPE_VERSION,
    IV_LENGTH_BYTES,
    TAG_LENGTH_BYTES,
    'Reversible authenticated encryption for sensitive PII, MFA secrets, private Admin contacts/pricing, addresses, and payment UTR references. Master key is stored strictly outside the database in DATA_ENCRYPTION_KEY.',
    now
  );

  // Also explicitly document one-way hashed fields so DB metadata clearly distinguishes reversible vs irreversible methods.
  db.prepare(`
    INSERT INTO encryption_key_registry (
      key_id, algorithm, version, mode, is_decryptable,
      key_length_bits, iv_length_bytes, tag_length_bytes, aad_binding,
      key_storage, status, notes, created_at
    ) VALUES ('hash-scrypt', 'SCRYPT', 'v1', 'KDF', 0, 512, 16, 0, 'random-salt-per-record', 'DB:PER_RECORD_SALT', 'ACTIVE', ?, ?)
    ON CONFLICT(key_id) DO NOTHING
  `).run(
    'One-way password hashing (passwords are intentionally NOT decryptable for security). Verified via crypto.scrypt + timingSafeEqual.',
    now
  );

  db.prepare(`
    INSERT INTO encryption_key_registry (
      key_id, algorithm, version, mode, is_decryptable,
      key_length_bits, iv_length_bytes, tag_length_bytes, aad_binding,
      key_storage, status, notes, created_at
    ) VALUES ('hash-sha256-otp', 'SHA-256-SALTED', 'v1', 'HASH', 0, 256, 16, 0, 'random-salt-per-token', 'DB:PER_RECORD_SALT', 'ACTIVE', ?, ?)
    ON CONFLICT(key_id) DO NOTHING
  `).run(
    'One-way salted hashing for single-use OTP codes and password reset tokens (intentionally NOT decryptable).',
    now
  );
}

export function recordEncryptionMetadata(db, { tableName, recordId, columnName, purpose = 'pii_at_rest' }) {
  if (!db || !tableName || !recordId || !columnName) return;
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const keyId = config.dataEncryptionKeyId || 'k1';
  db.prepare(`
    INSERT INTO encryption_metadata (
      id, table_name, record_id, column_name, algorithm, key_id,
      envelope_version, is_decryptable, purpose, encrypted_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(table_name, record_id, column_name) DO UPDATE SET
      algorithm = excluded.algorithm,
      key_id = excluded.key_id,
      envelope_version = excluded.envelope_version,
      is_decryptable = 1,
      purpose = excluded.purpose,
      updated_at = excluded.updated_at
  `).run(id, tableName, String(recordId), columnName, ENCRYPTION_ALGORITHM_LABEL, keyId, ENVELOPE_VERSION, purpose, now, now);
}

export const ENCRYPTED_FIELD_SPECS = [
  { table: 'profiles', column: 'phone', purpose: 'user_contact_phone' },
  { table: 'profiles', column: 'mfa_secret', purpose: 'totp_mfa_secret' },
  { table: 'profiles', column: 'mfa_pending_secret', purpose: 'totp_mfa_pending_secret' },
  { table: 'speakers', column: 'admin_contact_email', purpose: 'private_speaker_email' },
  { table: 'speakers', column: 'admin_contact_phone', purpose: 'private_speaker_phone' },
  { table: 'speakers', column: 'admin_pricing_notes', purpose: 'private_pricing_notes' },
  { table: 'speakers', column: 'payout_upi_id', purpose: 'speaker_payout_upi' },
  { table: 'speakers', column: 'payout_account_holder', purpose: 'speaker_payout_holder' },
  { table: 'speakers', column: 'payout_bank_name', purpose: 'speaker_payout_bank' },
  { table: 'speakers', column: 'payout_account_number', purpose: 'speaker_payout_account_no' },
  { table: 'speakers', column: 'payout_ifsc', purpose: 'speaker_payout_ifsc' },
  { table: 'speaker_applications', column: 'phone', purpose: 'applicant_contact_phone' },
  { table: 'booking_requests', column: 'contact_phone', purpose: 'booking_contact_phone' },
  { table: 'booking_requests', column: 'venue_address', purpose: 'booking_venue_address' },
  { table: 'payment_requests', column: 'utr_reference', purpose: 'payment_utr_reference' },
];

/**
 * Idempotently encrypts any existing plaintext values in sensitive columns across SQLite,
 * verifying each encrypted envelope via immediate round-trip decryption before persisting.
 */
export function encryptExistingSensitiveData(db) {
  let newlyEncrypted = 0;
  let metadataSynced = 0;

  for (const spec of ENCRYPTED_FIELD_SPECS) {
    const rows = db.prepare(`SELECT id, ${spec.column} AS val FROM ${spec.table} WHERE ${spec.column} IS NOT NULL AND ${spec.column} != ''`).all();
    const updateStmt = db.prepare(`UPDATE ${spec.table} SET ${spec.column} = ? WHERE id = ?`);

    for (const row of rows) {
      if (isEncrypted(row.val)) {
        recordEncryptionMetadata(db, {
          tableName: spec.table,
          recordId: row.id,
          columnName: spec.column,
          purpose: spec.purpose,
        });
        metadataSynced += 1;
        continue;
      }

      const envelope = encryptField(row.val, { table: spec.table, column: spec.column });
      const roundTrip = decryptField(envelope, { table: spec.table, column: spec.column });
      if (roundTrip !== String(row.val)) {
        throw new Error(`Round-trip encryption verification failed for ${spec.table}.${spec.column}:${row.id}`);
      }
      updateStmt.run(envelope, row.id);
      recordEncryptionMetadata(db, {
        tableName: spec.table,
        recordId: row.id,
        columnName: spec.column,
        purpose: spec.purpose,
      });
      newlyEncrypted += 1;
    }
  }

  return { newlyEncrypted, metadataSynced, algorithm: ENCRYPTION_ALGORITHM_LABEL, keyId: config.dataEncryptionKeyId || 'k1' };
}

export function getEncryptionStatusSummary(db) {
  const registry = db.prepare(`
    SELECT key_id AS keyId, algorithm, version, mode, is_decryptable AS isDecryptable,
           key_length_bits AS keyLengthBits, iv_length_bytes AS ivLengthBytes,
           tag_length_bytes AS tagLengthBytes, aad_binding AS aadBinding,
           key_storage AS keyStorage, status, notes, created_at AS createdAt, rotated_at AS rotatedAt
    FROM encryption_key_registry
    ORDER BY is_decryptable DESC, key_id ASC
  `).all().map((r) => ({ ...r, isDecryptable: Boolean(r.isDecryptable) }));

  const countsByField = db.prepare(`
    SELECT table_name AS tableName, column_name AS columnName, algorithm, key_id AS keyId,
           COUNT(*) AS encryptedCount
    FROM encryption_metadata
    GROUP BY table_name, column_name, algorithm, key_id
    ORDER BY table_name ASC, column_name ASC
  `).all();

  const totalRecords = db.prepare('SELECT COUNT(*) AS c FROM encryption_metadata').get().c;
  const recentRecords = db.prepare(`
    SELECT table_name AS tableName, record_id AS recordId, column_name AS columnName,
           algorithm, key_id AS keyId, envelope_version AS envelopeVersion,
           is_decryptable AS isDecryptable, purpose, encrypted_at AS encryptedAt, updated_at AS updatedAt
    FROM encryption_metadata
    ORDER BY updated_at DESC
    LIMIT 25
  `).all().map((r) => ({ ...r, isDecryptable: Boolean(r.isDecryptable) }));

  return {
    algorithm: ENCRYPTION_ALGORITHM_LABEL,
    cipher: ENCRYPTION_ALGORITHM,
    envelopeVersion: ENVELOPE_VERSION,
    keyId: config.dataEncryptionKeyId || 'k1',
    isDecryptable: true,
    keyStorage: 'ENV:DATA_ENCRYPTION_KEY',
    keyInDatabase: false,
    totalEncryptedFields: totalRecords,
    protectedFieldSpecs: ENCRYPTED_FIELD_SPECS,
    registry,
    countsByField,
    recentRecords,
  };
}
