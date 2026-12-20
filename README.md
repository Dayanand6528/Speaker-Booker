# Speaker Booker (Node.js)

Curated speaker booking platform rewritten in **pure Node.js** (zero Next.js, zero React build step, zero external runtime dependencies).

Built with Node's standard library (`node:http`, `node:sqlite`, `node:crypto`, `node:test`) and a responsive SPA frontend served directly from `public/`.

## Quick Start

Requires **Node.js 22.5+** (verified on `v26.7.0`).

```bash
npm start
# or watch mode during development:
npm run dev
```

No `npm install`, no `.env`, and no external PostgreSQL/Redis server are required to run locally. On first startup, the server creates `./data/speaker-booker.db` (all 23 tables) and seeds sample speakers, categories, bookings, notifications, testimonials, and demo accounts automatically.

Optional environment variables can be placed in `.env` (see `.env.example`):
- `PORT` (defaults to `3000`, auto-increments if busy when `PORT` is unset)
- `DB_PATH` (defaults to `./data/speaker-booker.db`)
- `JWT_SECRET`
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (leave empty for local HMAC-verified sandbox mode)

## Demo Accounts (Seeded)

| Role | Email | Password |
| --- | --- | --- |
| Super Admin | `admin@speakerbooker.com` | `Admin@123` |
| Customer | `customer@techcorp.com` | `Customer@123` |
| Speaker | `ananya@speakerbooker.com` | `Speaker@123` |

## Commands

- `npm start` — start the HTTP server
- `npm run dev` — start with `node --watch`
- `npm run seed` — run the idempotent database seed script
- `npm test` — run automated API & end-to-end workflow tests (`node --test`)

## Architecture

- `src/server.js` — HTTP server, API dispatch, safe static asset serving, SPA fallback
- `src/config.js` — `.env` loader & runtime config
- `src/db/database.js` — `node:sqlite` connection, WAL mode, 23-table schema, transaction helper
- `src/db/seed.js` — idempotent seed data (12 categories, 6 verified speakers, 4 workflow bookings)
- `src/middleware/auth.js` — cookie / Bearer JWT auth & RBAC helpers
- `src/utils/` — `scrypt` password hashing, HS256 JWT, Razorpay HMAC-SHA256 verification, workflow state machine, validators, router
- `src/routes/` — `auth`, `speakers`, `availability`, `bookings`, `payments`, `webhooks`, `notifications`, `dashboard`, `support`, `admin`
- `public/` — responsive SPA frontend (landing, speakers directory, speaker profile, 4-step booking wizard, auth, customer/speaker portal, printable invoice, Super Admin console)
- `prisma/schema.prisma` — original PostgreSQL schema kept for reference only
