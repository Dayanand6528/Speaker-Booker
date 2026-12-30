# Speaker Booker — Speaker Discovery, Quotation & Booking Management Platform

Pure zero-dependency **Node.js** platform (`node:http`, `node:sqlite`, `node:crypto`, `node:tls`, `node:test`) with optional **Supabase PostgreSQL** row-level replication and responsive SPA frontend preserving Speaker Booker's **Sunlit Lemon Light** & **Dark** themes.

## Core Business Workflow

**Discover a Speaker → Request a Quotation → Receive Official Quotation PDF → Accept / Reject → Request Payment Instructions → Manual Payment Verification → Booking Confirmation → Refund Management**

- **Zero public speaker prices**: Speaker fees, hourly rates, commissions, negotiation notes, and private contacts are never exposed on public pages or public API responses.
- **No AI features**: Clean, operational discovery, quotation, manual payment verification, and refund management.
- **Manual payment verification**: Customers request payment instructions by email, coordinate via customer care, upload private proof attachments (magic-byte validated, never publicly served), and an authorized Admin manually verifies payment status before confirmation.
- **Preserved financial records**: Original payment records are never deleted or overwritten when refunds are processed.

## Role Hierarchy & Permissions

| Role | Access |
| --- | --- |
| **Super Admin** | Full access to all 13 dashboard modules including **Sub-Admin Management** and **Settings**. Only Super Admin can create/edit sub-admins or modify permissions. |
| **Sub-Admin (3 individual accounts)** | Individually authenticated accounts assigned granular permissions across 8 groups: `speakers`, `customers`, `quotations`, `bookings`, `payments`, `refunds`, `emails`, `reports`. Cannot self-promote, create Super Admin, or alter the primary Super Admin account. |
| **Customer** | Browse speakers publicly, submit quotation requests, view/download/accept/reject quotations, request payment instructions, upload proofs, submit refund requests, track bookings & notifications. Strictly isolated to own records. |
| **Speaker** | Manage own availability dates and respond to assigned invitations (optional). |

### Default Local Setup Accounts (change passwords in production!)

| Role | Email | Default Password (local seed / env) | Notes |
| --- | --- | --- | --- |
| Super Admin | `admin@speakerbooker.com` | `Admin@123` | Primary local seed Super Admin |
| Sub-Admin #1 (Daughter) | `daughter@speakerbooker.com` | `SUB_ADMIN_DEFAULT_PASSWORD` (`SubAdmin@1234`) | Name & credentials editable via Super Admin → Sub-Admin Management |
| Sub-Admin #2 (Rudraksh) | `rudraksh@speakerbooker.com` | `SUB_ADMIN_DEFAULT_PASSWORD` (`SubAdmin@1234`) | Configurable permissions via Super Admin |
| Sub-Admin #3 (Dayanand) | `dayanand@speakerbooker.com` | `SUB_ADMIN_DEFAULT_PASSWORD` (`SubAdmin@1234`) | Configurable permissions via Super Admin |
| Customer | `customer@techcorp.com` | `Customer@123` | Demo customer |
| Speaker | `ananya@speakerbooker.com` | `Speaker@123` | Demo speaker |

## Installation & Local Development

Requires **Node.js 22.5+** (no `npm install` needed — zero external runtime dependencies).

```bash
cp .env.example .env   # optional for local SQLite + sandbox email logs
npm start              # starts HTTP server on http://127.0.0.1:3000
npm run dev            # watch mode
npm test               # runs all API, security & E2E Tests A–E
```

## Database & Migrations

SQLite (`./data/speaker-booker.db`) initializes automatically on startup. For **Supabase PostgreSQL**, apply migrations in `supabase/migrations/` in numeric order:

1. `001_initial_schema.sql` — core tables
2. `002_security_hardening.sql` — security tables & RLS
3. `003_encryption_and_speaker_features.sql` — AES-256-GCM encryption registry
4. `004_durable_persistence_and_account_safety.sql` — durable `app_records` replication
5. `005_quotation_manual_payment_subadmins.sql` — additive migration adding speaker fields, `SUB_ADMIN` constraint, permissions, quotation requests, quotations, items, history, payment instruction requests, verification history, private attachments, refund history, 17 email templates & persistent email logs

## Environment Variables

See `.env.example` for the complete list (`PORT`, `APP_URL`, `JWT_SECRET`, `DATA_ENCRYPTION_KEY`, `DATABASE_URL`, `SMTP_HOST`/`PORT`/`USER`/`PASS`/`FROM`, `SUB_ADMIN_DEFAULT_PASSWORD`). Never commit real secrets.

## Deployment (Vercel + Supabase)

1. Apply migrations `001`–`005` on your Supabase project.
2. Configure environment variables in Vercel Project Settings (`DATABASE_URL`, `JWT_SECRET`, `DATA_ENCRYPTION_KEY`, `SMTP_*`, `APP_URL`, `ALLOWED_ORIGINS`).
3. Deploy via `vercel --prod --yes`. `src/db/pg-sync.js` keeps serverless containers synchronized with Supabase PostgreSQL.

## Automated Tests

Run `npm test` to execute:
- `tests/api.test.js` — core API, RBAC & legacy booking tests
- `tests/security.test.js` — 5-round security audit & regression suite
- `tests/quotation-workflow.test.js` — complete **Tests A–E** (Speaker Discovery with zero public fees, Quotation lifecycle & PDF, Manual Payment coordination & private proof verification, Refund management preserving original payments, and Super Admin / 3 Sub-Admins / Customer permission matrix)
