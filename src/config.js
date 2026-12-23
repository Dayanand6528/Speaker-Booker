import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

const isVercel = Boolean(process.env.VERCEL);
if (!isVercel) {
  loadEnvFile(path.join(ROOT_DIR, '.env'));
}

const nodeEnv = (process.env.NODE_ENV || 'development').trim();
const isProduction = nodeEnv === 'production';

const configuredSecret = (process.env.JWT_SECRET || '').trim();
if (isProduction && (!configuredSecret || configuredSecret.length < 32 || configuredSecret === 'change-me-to-a-strong-random-secret')) {
  throw new Error('[config] FATAL: JWT_SECRET must be set to a cryptographically strong value (>= 32 chars) in production.');
}

const envDbPath = (process.env.DB_PATH || '').trim();
const rawDbPath = isVercel
  ? (envDbPath && (envDbPath === ':memory:' || envDbPath.startsWith('/tmp/')) ? envDbPath : '/tmp/speaker-booker.db')
  : (envDbPath || './data/speaker-booker.db');
const dbPath = rawDbPath === ':memory:' || path.isAbsolute(rawDbPath) ? rawDbPath : path.resolve(ROOT_DIR, rawDbPath);
const uploadsDir = isVercel ? '/tmp/uploads' : path.join(ROOT_DIR, 'public', 'uploads');

const razorpayKeyId = process.env.RAZORPAY_KEY_ID || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET || '';
const razorpayWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const isRazorpayLive = Boolean(razorpayKeyId && razorpayKeySecret);
if (isProduction && isRazorpayLive && !razorpayWebhookSecret) {
  throw new Error('[config] FATAL: RAZORPAY_WEBHOOK_SECRET must be set when live Razorpay keys are enabled in production.');
}

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const databaseUrl = (process.env.DATABASE_URL || '').trim();
const supabasePoolerUrl = (process.env.SUPABASE_POOLER_URL || '').trim();
const supabasePoolerHost = (process.env.SUPABASE_POOLER_HOST || 'aws-0-eu-west-1.pooler.supabase.com').trim();
const redisUrl = (process.env.REDIS_URL || '').trim();
const redisCloudAccountKey = (process.env.REDIS_CLOUD_ACCOUNT_KEY || '').trim();
const redisCloudUserKey = (process.env.REDIS_CLOUD_USER_KEY || '').trim();
const dataEncryptionKeyHex = (process.env.DATA_ENCRYPTION_KEY || '').trim();
const dataEncryptionKeyId = (process.env.DATA_ENCRYPTION_KEY_ID || 'k1').trim();
const smtpHost = (process.env.SMTP_HOST || 'smtp-relay.brevo.com').trim();
const githubClientId = (process.env.GITHUB_CLIENT_ID || '').trim();
const githubClientSecret = (process.env.GITHUB_CLIENT_SECRET || '').trim();
const smtpPort = Number((process.env.SMTP_PORT || '587').trim());
const smtpUser = (process.env.SMTP_USER || '').trim();
const smtpPass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
const smtpFrom = (process.env.SMTP_FROM || '').trim() || (smtpUser ? `Speaker Booker <${smtpUser}>` : 'Speaker Booker <noreply@speakerbooker.com>');

const port = Number((process.env.PORT || '3000').trim());
const appUrl = (process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}` : `http://localhost:${port}`)).trim().replace(/\/$/, '');
const rawOrigins = (process.env.ALLOWED_ORIGINS || `${appUrl},http://127.0.0.1:${port},http://localhost:${port}`).trim();

const devSecretPath = path.join(ROOT_DIR, 'data', '.jwt-secret');
function loadOrCreateDevJwtSecret() {
  try {
    if (fs.existsSync(devSecretPath)) {
      const existing = fs.readFileSync(devSecretPath, 'utf8').trim();
      if (existing.length >= 64) return existing;
    }
    fs.mkdirSync(path.dirname(devSecretPath), { recursive: true });
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(devSecretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(48).toString('hex');
  }
}

const devEncKeyPath = path.join(ROOT_DIR, 'data', '.encryption-key');
function loadOrCreateDevEncryptionKey() {
  if (isProduction) {
    throw new Error('[config] FATAL: DATA_ENCRYPTION_KEY (64 hex chars / 32 bytes) must be set in production.');
  }
  try {
    if (fs.existsSync(devEncKeyPath)) {
      const existing = fs.readFileSync(devEncKeyPath, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(existing)) return existing;
    }
    fs.mkdirSync(path.dirname(devEncKeyPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(devEncKeyPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

if (dataEncryptionKeyHex && !/^[0-9a-fA-F]{64}$/.test(dataEncryptionKeyHex)) {
  throw new Error('[config] FATAL: DATA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (256-bit key).');
}

const supabaseRefMatch = supabaseUrl.match(/https?:\/\/([a-z0-9-]+)\.supabase\.co/i);

export const config = {
  nodeEnv,
  isProduction,
  isVercel,
  port,
  host: (process.env.HOST || '127.0.0.1').trim(),
  appUrl,
  allowedOrigins: rawOrigins.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  dbPath,
  uploadsDir,
  publicDir: path.join(ROOT_DIR, 'public'),
  jwtSecret: configuredSecret || loadOrCreateDevJwtSecret(),
  jwtExpiresSeconds: Number((process.env.JWT_EXPIRES_SECONDS || String(24 * 60 * 60)).trim()),
  dataEncryptionKey: dataEncryptionKeyHex || loadOrCreateDevEncryptionKey(),
  dataEncryptionKeyId,
  trustProxy: (process.env.TRUST_PROXY || '').trim() === 'true' || isVercel,
  adminIpAllowlist: (process.env.ADMIN_IP_ALLOWLIST || '').split(',').map((s) => s.trim()).filter(Boolean),
  razorpayKeyId,
  razorpayKeySecret: razorpayKeySecret || (isProduction ? '' : 'sandbox-razorpay-secret'),
  razorpayWebhookSecret: razorpayWebhookSecret || (isProduction ? '' : 'sandbox-webhook-secret'),
  isRazorpayLive,
  supabaseUrl,
  supabaseAnonKey,
  supabaseProjectRef: supabaseRefMatch ? supabaseRefMatch[1] : null,
  isSupabaseConfigured: Boolean(supabaseUrl && supabaseAnonKey),
  databaseUrl,
  supabasePoolerUrl,
  supabasePoolerHost,
  isPostgresConfigured: Boolean(supabasePoolerUrl || databaseUrl),
  disablePgSync: (process.env.DISABLE_PG_SYNC || '').trim() === 'true',
  redisUrl,
  isRedisConfigured: Boolean(redisUrl),
  redisCloudAccountKey,
  redisCloudUserKey,
  isRedisCloudApiConfigured: Boolean(redisCloudAccountKey && redisCloudUserKey),
  smtpHost,
  smtpPort,
  smtpUser,
  smtpPass,
  smtpFrom,
  isEmailConfigured: Boolean(smtpHost && smtpUser && smtpPass),
  githubClientId,
  githubClientSecret,
  isGithubDirectOAuthConfigured: Boolean(githubClientId && githubClientSecret),
  autoSeed: (!isProduction && (process.env.AUTO_SEED || '').trim() !== 'false') || (process.env.VERCEL_AUTO_SEED || '').trim() === 'true',
  disableRateLimit: (process.env.DISABLE_RATE_LIMIT || '').trim() === 'true',
  policyVersion: '2026-01',
};
