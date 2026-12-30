import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { getDb, closeDb } from './db/database.js';
import { seedDatabase, ensurePlatformSeedData } from './db/seed.js';
import { ensurePgReady, flushSyncOutbox, isPgSyncEnabled, pullSyncDelta } from './db/pg-sync.js';
import { closePgPool } from './db/pg-client.js';
import { AppError, createRouter, getClientIp, sendHtml, sendJson, serveStaticFile } from './utils/http.js';
import { assertSameOriginIfCookieAuth, checkRateLimit } from './utils/security.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerSpeakerRoutes } from './routes/speakers.js';
import { registerAvailabilityRoutes } from './routes/availability.js';
import { registerBookingRoutes } from './routes/bookings.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerSupportRoutes } from './routes/support.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerQuotationRoutes } from './routes/quotations.js';
import { registerSubAdminRoutes } from './routes/subadmins.js';

export function buildRouter() {
  const router = createRouter();
  registerAdminRoutes(router);
  registerAuthRoutes(router);
  registerSpeakerRoutes(router);
  registerAvailabilityRoutes(router);
  registerQuotationRoutes(router);
  registerSubAdminRoutes(router);
  registerBookingRoutes(router);
  registerPaymentRoutes(router);
  registerWebhookRoutes(router);
  registerNotificationRoutes(router);
  registerDashboardRoutes(router);
  registerSupportRoutes(router);
  return router;
}

export function createServer({ dbPath = config.dbPath, autoSeed = config.autoSeed, quiet = false } = {}) {
  const db = getDb(dbPath);
  if (autoSeed && !isPgSyncEnabled()) {
    const seedRes = seedDatabase({ force: false });
    if (seedRes.seeded && !quiet) {
      console.log(`[db] Seeded sample data (${seedRes.speakers} speakers, ${seedRes.bookings} bookings)`);
    }
  }
  ensurePlatformSeedData(db);

  const router = buildRouter();
  const indexHtmlPath = path.join(config.publicDir, 'index.html');

  const server = http.createServer(async (req, res) => {
    const start = Date.now();
    const method = req.method || 'GET';
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendJson(res, 400, { error: 'Bad request URL' });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(parsedUrl.pathname);
    } catch {
      sendJson(res, 400, { error: 'Malformed URL encoding' });
      return;
    }

    try {
      // 1. API Routes
      if (pathname.startsWith('/api/')) {
        if (isPgSyncEnabled()) {
          await ensurePgReady();
          await pullSyncDelta();
        }
        const ip = getClientIp(req);
        if (pathname !== '/api/health') {
          checkRateLimit(`api:${ip}`, { max: 240, windowMs: 60_000, db: getDb(), ip, path: pathname });
          const hasBearerToken = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ') && req.headers.authorization.length > 7;
          assertSameOriginIfCookieAuth(req, hasBearerToken);
        }
        const match = router.match(method, pathname);
        if (!match) {
          sendJson(res, 404, { error: `API endpoint not found: ${method} ${pathname}` });
          return;
        }
        const shouldFlushOutbox =
          isPgSyncEnabled() &&
          (method !== 'GET' && method !== 'HEAD' || pathname === '/api/auth/oauth/github/callback');
        if (shouldFlushOutbox) {
          // Buffer response headers/body until durable Postgres commit succeeds so clients
          // never receive 200/201/Set-Cookie before their account or update is persisted!
          let capturedStatus = null;
          let capturedHeaders = null;
          const capturedChunks = [];
          const origWriteHead = res.writeHead.bind(res);
          const origWrite = res.write.bind(res);
          const origEnd = res.end.bind(res);
          res.writeHead = (code, arg2, arg3) => {
            capturedStatus = code;
            capturedHeaders = typeof arg2 === 'object' && arg2 !== null ? arg2 : (typeof arg3 === 'object' && arg3 !== null ? arg3 : {});
            return res;
          };
          res.write = (chunk, encoding) => {
            if (chunk !== undefined && chunk !== null) {
              capturedChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
            }
            return true;
          };
          res.end = (chunk, encoding) => {
            if (chunk !== undefined && chunk !== null) {
              capturedChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
            }
            return res;
          };
          try {
            await match.handler(req, res, { params: match.params, query: parsedUrl.searchParams });
            await flushSyncOutbox();
            res.writeHead = origWriteHead;
            res.write = origWrite;
            res.end = origEnd;
            if (capturedStatus !== null) {
              origWriteHead(capturedStatus, capturedHeaders || {});
            }
            if (capturedChunks.length) {
              origEnd(Buffer.concat(capturedChunks));
            } else {
              origEnd();
            }
          } catch (handlerErr) {
            // Flush failed-login lockouts / audit logs on 401/403/423 even when handler throws
            if (handlerErr instanceof AppError) {
              try {
                await flushSyncOutbox();
              } catch { /* preserve original AppError */ }
            }
            res.writeHead = origWriteHead;
            res.write = origWrite;
            res.end = origEnd;
            throw handlerErr;
          }
        } else {
          await match.handler(req, res, { params: match.params, query: parsedUrl.searchParams });
        }
        if (!quiet) {
          console.log(`[api] ${method} ${pathname} ${res.statusCode} ${Date.now() - start}ms`);
        }
        return;
      }

      // 2. Static files (protect against traversal before serving)
      if (pathname.includes('\0') || pathname.includes('..')) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (pathname !== '/' && path.extname(pathname)) {
        if (pathname.startsWith('/uploads/')) {
          const uploadRel = pathname.slice('/uploads'.length);
          if (fs.existsSync(config.uploadsDir) && serveStaticFile(res, config.uploadsDir, uploadRel, { forceSandbox: true })) {
            return;
          }
        }
        const served = serveStaticFile(res, config.publicDir, pathname);
        if (served) return;
        sendJson(res, 404, { error: 'Asset not found' });
        return;
      }

      // 3. SPA HTML fallback
      if (!fs.existsSync(indexHtmlPath)) {
        sendHtml(res, 500, '<h1>Speaker Booker UI missing</h1><p>public/index.html not found.</p>');
        return;
      }
      const html = fs.readFileSync(indexHtmlPath, 'utf8');
      sendHtml(res, 200, html, { 'Cache-Control': 'no-cache' });
    } catch (err) {
      if (err instanceof AppError) {
        sendJson(res, err.status, {
          error: err.message,
          ...(err.details ? { details: err.details } : {}),
        });
        return;
      }
      if (!quiet) {
        console.error(`[error] ${method} ${pathname}:`, err);
      }
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  return server;
}

function listenWithFallback(server, startPort, host, maxAttempts = 5) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    let attempts = 0;

    const onError = (err) => {
      if (err.code === 'EADDRINUSE' && attempts < maxAttempts && !process.env.PORT) {
        attempts += 1;
        console.log(`[server] Port ${port} is in use, trying ${port + 1}...`);
        port += 1;
        server.listen(port, host);
        return;
      }
      reject(err);
    };

    server.on('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(port);
    });
  });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const server = createServer();
  listenWithFallback(server, config.port, config.host)
    .then((activePort) => {
      console.log(`Speaker Booker (Node.js ${process.version}) listening on http://${config.host}:${activePort}`);
      console.log(`Database: ${config.dbPath}`);
      console.log(`Razorpay mode: ${config.isRazorpayLive ? 'LIVE' : 'SANDBOX (local HMAC simulation enabled)'}`);
    })
    .catch((err) => {
      console.error('[server] Failed to start:', err);
      process.exit(1);
    });

  const shutdown = () => {
    console.log('\n[server] Shutting down gracefully...');
    server.close(() => {
      closePgPool();
      closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Default export for Vercel Node.js serverless runtime (lazy singleton server)
let vercelServer = null;
export default function handler(req, res) {
  try {
    if (!vercelServer) {
      vercelServer = createServer({ quiet: true });
    }
    vercelServer.emit('request', req, res);
  } catch (err) {
    console.error('[vercel] Server init error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Server initialization failed' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
