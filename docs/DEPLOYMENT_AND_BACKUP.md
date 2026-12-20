# Deployment, Backup & Recovery Runbook

## 1. Local Runtime vs. Cloud Production

| Capability | Local Pure Node.js Runtime | Cloud Production Requirements |
| --- | --- | --- |
| HTTP Server & SPA | Working out of the box (`node src/server.js`) | Deploy on Node host (Render/Railway/Fly.io/VPS) behind TLS reverse proxy |
| Database | Built-in `node:sqlite` (`data/speaker-booker.db`, 28 tables) | Apply `supabase/migrations/001_initial_schema_and_rls.sql` on Supabase PostgreSQL |
| Auth (Email, OTP, Reset, TOTP MFA) | Working locally (`scrypt`, salted SHA-256 OTP/tokens, RFC 6238 TOTP) | Connect `SMTP_HOST` so reset/OTP tokens are emailed instead of sandbox mode |
| Google & GitHub OAuth | Endpoints wired at `/api/auth/oauth/:provider` (returns `501` until configured) | Set `SUPABASE_URL` & `SUPABASE_ANON_KEY`, enable Google/GitHub providers in Supabase Auth |
| Rate Limiting | Sliding-window in-memory limiter (single-node) | Connect `REDIS_URL` for distributed multi-instance rate limiting |
| Payments | Razorpay HMAC-SHA256 verification + webhook + idempotency (`SANDBOX` mode) | Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |

## 2. Production Environment Checklist

Set these in `.env` (never commit `.env` to git):
- `NODE_ENV=production` (disables auto-seeding demo accounts & sandbox OTP/reset previews, enables HSTS & `Secure` cookies)
- `JWT_SECRET=<64+ random hex bytes>`
- `ALLOWED_ORIGINS=https://yourdomain.com`
- `APP_URL=https://yourdomain.com`
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server-side only!)
- `REDIS_URL`
- `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`

## 3. Automated Backups & Retention

### Local SQLite (`data/speaker-booker.db`)
Use SQLite online backup (safe while WAL mode is active):
```bash
node -e "import('node:sqlite').then(m => { const db = new m.DatabaseSync('./data/speaker-booker.db'); db.exec(\"VACUUM INTO './backups/speaker-booker-' + Date.now() + '.db'\"); db.close(); })"
```
Retention: daily snapshots kept 30 days, weekly snapshots kept 12 months in encrypted off-site storage.

### Supabase PostgreSQL
- Enable daily automated backups + Point-in-Time Recovery (PITR) on Supabase.
- Store Supabase Storage buckets (speaker photos/media) with private access for verification evidence and periodic object sync backups.

## 4. Recovery & Migration Rollback Testing
1. Spin up a staging instance pointing `DB_PATH` to the backup copy (or restore PostgreSQL snapshot into a staging branch).
2. Run `PRAGMA foreign_key_check;` (SQLite) or verify row counts and constraints (PostgreSQL).
3. Run `npm test` against the staging environment to validate auth, bookings, payments, and RLS invariants.
4. Keep forward-only versioned migrations under `supabase/migrations/`; test rollback scripts on staging before production rollouts.
