import { getDb, runInTransaction, nowIso } from '../db/database.js';
import { AppError, sendJson, readRawBody } from '../utils/http.js';
import { verifyRazorpayWebhookSignature, uuid } from '../utils/crypto.js';
import { getClientIp } from '../utils/http.js';
import { logSecurityEvent } from '../utils/security.js';
import {
  BOOKING_STATUS,
  NOTIFICATION_TYPE,
  PAYMENT_STATUS,
  ROLES,
  TRANSACTION_STATUS,
} from '../utils/constants.js';
import { createNotification, recordStatusHistory } from '../utils/workflow.js';
import { config } from '../config.js';
import { markPaymentCaptured, markPaymentReceivedAwaitingUtr } from './payments.js';

export function registerWebhookRoutes(router) {
  router.post('/api/webhooks/razorpay', async (req, res) => {
    const rawBody = await readRawBody(req);
    const signature = req.headers['x-razorpay-signature'];
    if (!signature || typeof signature !== 'string') {
      throw new AppError(400, 'Missing x-razorpay-signature header');
    }

    if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
      logSecurityEvent(getDb(), { eventType: 'WEBHOOK_INVALID_SIGNATURE', severity: 'HIGH', ipAddress: getClientIp(req), path: '/api/webhooks/razorpay' });
      throw new AppError(401, 'Invalid Razorpay webhook signature');
    }

    let event;
    try {
      event = JSON.parse(rawBody);
    } catch {
      throw new AppError(400, 'Invalid webhook JSON payload');
    }

    const eventType = event.event;
    const entity =
      event.payload?.payment?.entity ||
      event.payload?.order?.entity ||
      event.item ||
      {};
    const notes = entity.notes || {};
    const orderId = entity.order_id || (eventType === 'order.paid' ? entity.id : null);
    const paymentId = entity.id || null;
    const bookingRequestId = notes.bookingRequestId || null;

    const db = getDb();
    let paymentRequest = null;
    if (orderId) {
      paymentRequest = db.prepare('SELECT * FROM payment_requests WHERE razorpay_order_id = ?').get(orderId);
    }
    if (!paymentRequest && bookingRequestId) {
      paymentRequest = db.prepare('SELECT * FROM payment_requests WHERE booking_request_id = ?').get(bookingRequestId);
    }

    if (!paymentRequest) {
      sendJson(res, 200, { success: true, ignored: true, reason: 'Payment request not matched' });
      return;
    }

    const idempotencyKey = `webhook:${eventType}:${paymentId || orderId || paymentRequest.id}`;

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      // Verify captured amount matches expected invoice amount (in paise) when provided by provider
      if (entity.amount !== undefined && entity.amount !== null) {
        const expectedPaise = Math.round(Number(paymentRequest.amount) * 100);
        if (Number(entity.amount) !== expectedPaise) {
          logSecurityEvent(db, {
            eventType: 'WEBHOOK_AMOUNT_MISMATCH',
            severity: 'CRITICAL',
            ipAddress: getClientIp(req),
            path: '/api/webhooks/razorpay',
            details: { expectedPaise, receivedPaise: Number(entity.amount), orderId },
          });
          throw new AppError(400, 'Webhook payment amount does not match expected booking amount');
        }
      }
      // On live Razorpay, record real-time receipt (AUTHENTICATED) and require Admin UTR verification before marking CAPTURED!
      if (config.isRazorpayLive && paymentRequest.status !== PAYMENT_STATUS.CAPTURED) {
        runInTransaction((tx) =>
          markPaymentReceivedAwaitingUtr(tx, {
            paymentRequest,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId || `ord_${orderId}`,
            rawEvent: event,
            idempotencyKey,
            actorRole: ROLES.SUPER_ADMIN,
            actorId: 'razorpay_webhook',
          })
        );
        sendJson(res, 200, { success: true, event: eventType, awaitingUtrVerification: true });
        return;
      }
      const result = runInTransaction((tx) =>
        markPaymentCaptured(tx, {
          paymentRequest,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId || `ord_${orderId}`,
          rawEvent: event,
          idempotencyKey,
          actorRole: ROLES.SUPER_ADMIN,
          actorId: 'razorpay_webhook',
        })
      );
      sendJson(res, 200, { success: true, event: eventType, deduplicated: result.deduplicated });
      return;
    }

    if (eventType === 'payment.failed') {
      const dup = db.prepare('SELECT id FROM payment_transactions WHERE idempotency_key = ?').get(idempotencyKey);
      if (dup) {
        sendJson(res, 200, { success: true, event: eventType, deduplicated: true });
        return;
      }

      const now = nowIso();
      runInTransaction((tx) => {
        // Never regress an already-CAPTURED payment back to FAILED from an out-of-order webhook!
        tx.prepare(`UPDATE payment_requests SET status = ?, updated_at = ? WHERE id = ? AND status != 'CAPTURED'`).run(PAYMENT_STATUS.FAILED, now, paymentRequest.id);
        tx.prepare(`
          INSERT INTO payment_transactions (
            id, payment_request_id, provider, provider_txn_id, provider_order_id,
            event, amount, currency, status, raw_event_json, idempotency_key,
            verified, verified_at, created_at
          ) VALUES (?, ?, 'razorpay', ?, ?, 'payment.failed', ?, ?, ?, ?, ?, 1, ?, ?)
        `).run(uuid(), paymentRequest.id, paymentId, orderId, paymentRequest.amount, paymentRequest.currency, TRANSACTION_STATUS.FAILED, JSON.stringify(event), idempotencyKey, now, now);

        const booking = tx.prepare('SELECT * FROM booking_requests WHERE id = ?').get(paymentRequest.booking_request_id);
        if (booking) {
          recordStatusHistory(tx, {
            bookingRequestId: booking.id,
            fromStatus: booking.status,
            toStatus: booking.status,
            actorRole: ROLES.SUPER_ADMIN,
            actorId: 'razorpay_webhook',
            reason: `Payment attempt failed (${paymentId || 'unknown'})`,
          });
          createNotification(tx, {
            profileId: booking.customer_id,
            bookingRequestId: booking.id,
            type: NOTIFICATION_TYPE.PAYMENT_FAILED,
            title: `Payment failed for ${booking.reference}`,
            body: 'Your payment could not be processed. Please retry checkout or contact our curator.',
          });
        }
      });

      sendJson(res, 200, { success: true, event: eventType, deduplicated: false });
      return;
    }

    sendJson(res, 200, { success: true, ignored: true, event: eventType });
  });
}
