import { config } from '../config.js';
import { getDb, nowIso } from '../db/database.js';
import { uuid } from './crypto.js';
import { sendEmail } from './mailer.js';

export const DEFAULT_EMAIL_TEMPLATES = [
  {
    template_key: 'customer_registration',
    name: 'Customer Registration',
    subject: 'Welcome to {{organizationName}}',
    body_text: 'Hello {{customerName}},\n\nYour account on {{organizationName}} is ready. Browse verified speakers, shortlist candidates, and submit quotation requests anytime.\n\nVisit: {{appUrl}}/speakers\n\nSupport: {{customerCareEmail}} | {{customerCarePhone}}',
  },
  {
    template_key: 'email_verification',
    name: 'Email Verification',
    subject: 'Verify your email — {{organizationName}}',
    body_text: 'Hello {{customerName}},\n\nYour 6-digit verification code is: {{otpCode}}\nThis code expires in 10 minutes.\n\nIf you did not request this, please ignore this email.',
  },
  {
    template_key: 'password_reset',
    name: 'Password Reset',
    subject: 'Reset your password — {{organizationName}}',
    body_text: 'Hello {{customerName}},\n\nUse this single-use token (valid 30 minutes) to reset your password:\n{{resetToken}}\n\nOr open: {{resetUrl}}',
  },
  {
    template_key: 'quotation_request_ack',
    name: 'Quotation Request Acknowledgement',
    subject: 'Quotation Request Received: {{reference}}',
    body_text: 'Hello {{customerName}},\n\nThank you for your enquiry for {{speakerName}} ("{{eventName}}" on {{eventDate}}).\nYour Request ID is {{reference}}.\nCurrent Status: Pending Admin Review.\n\nOur team will review your requirement and send an official quotation shortly.\n\nTrack your request: {{appUrl}}/my-bookings?tab=requests',
  },
  {
    template_key: 'quotation_request_admin',
    name: 'New Quotation Request (Admin)',
    subject: 'New Quotation Request: {{reference}} — {{eventName}}',
    body_text: 'A new quotation request ({{reference}}) was submitted by {{customerName}} ({{customerEmail}}).\nSpeaker: {{speakerName}}\nEvent: {{eventName}} on {{eventDate}} ({{eventLocation}})\n\nOpen Admin Console: {{appUrl}}/dashboard?tab=quotation-requests',
  },
  {
    template_key: 'quotation_sent',
    name: 'Quotation Sent to Customer',
    subject: 'Quotation {{quotationNumber}} for {{eventName}} — {{organizationName}}',
    body_text: 'Hello {{customerName}},\n\nYour official quotation is ready.\n\nQuotation #: {{quotationNumber}}\nSpeaker: {{speakerName}}\nEvent: {{eventName}} ({{eventDate}})\nFinal Amount: {{finalAmount}}\nValid Until: {{validityDate}}\n\nView Quotation (Accept / Reject): {{viewUrl}}\nDownload PDF: {{pdfUrl}}\n\nPlease review and explicitly accept or reject the quotation in your dashboard.',
  },
  {
    template_key: 'quotation_accepted',
    name: 'Quotation Accepted',
    subject: 'Quotation Accepted: {{quotationNumber}}',
    body_text: 'Hello {{customerName}},\n\nThank you for accepting quotation {{quotationNumber}} for {{speakerName}} ("{{eventName}}").\n\nNext step: Click "Request Payment Instructions" inside your dashboard to receive our customer-care contact details and payment guidance.\n\nDashboard: {{appUrl}}/my-bookings?tab=bookings',
  },
  {
    template_key: 'quotation_rejected',
    name: 'Quotation Rejected',
    subject: 'Quotation Declined: {{quotationNumber}}',
    body_text: 'Quotation {{quotationNumber}} for "{{eventName}}" was marked Rejected.\nCustomer: {{customerName}}\nNote: {{customerNote}}\n\nOpen Quotations: {{appUrl}}/dashboard?tab=quotations',
  },
  {
    template_key: 'payment_instructions',
    name: 'Payment Instructions',
    subject: 'Payment Instructions for {{bookingReference}} ({{quotationNumber}})',
    body_text: 'Hello {{customerName}},\n\nPlease coordinate payment with our customer-care team using the details below:\n\nOrganization: {{organizationName}}\nBooking Reference: {{bookingReference}}\nQuotation Number: {{quotationNumber}}\nAmount Payable: {{amountPayable}}\nAccepted Payment Methods: {{acceptedMethods}}\n\nCustomer Care Email: {{customerCareEmail}}\nCustomer Care Phone: {{customerCarePhone}}\nHours: {{supportHours}}\n\nInstructions:\n{{paymentInstructions}}\n\nAfter paying, you may upload your payment proof inside your dashboard for manual verification by our team:\n{{appUrl}}/my-bookings?tab=payments',
  },
  {
    template_key: 'payment_verification_pending',
    name: 'Payment Verification Pending',
    subject: 'Payment Proof Received — Under Manual Verification ({{bookingReference}})',
    body_text: 'Hello {{customerName}},\n\nWe received your payment proof/reference ({{transactionReference}}) for booking {{bookingReference}}.\nOur accounts team is manually verifying it now. You will receive an email once verified.\n\nTrack status: {{appUrl}}/my-bookings?tab=payments',
  },
  {
    template_key: 'payment_verified',
    name: 'Payment Successfully Verified',
    subject: 'Payment Verified — {{bookingReference}}',
    body_text: 'Hello {{customerName}},\n\nYour payment of {{amountReceived}} for booking {{bookingReference}} (Ref: {{transactionReference}}) has been manually verified and marked Successfully Paid.\n\nView your booking: {{appUrl}}/my-bookings?tab=bookings',
  },
  {
    template_key: 'booking_confirmation',
    name: 'Booking Confirmation',
    subject: 'Booking Confirmed: {{bookingReference}} — {{eventName}}',
    body_text: 'Hello {{customerName}},\n\nYour booking {{bookingReference}} is officially CONFIRMED!\nSpeaker: {{speakerName}}\nEvent: {{eventName}}\nDate: {{eventDate}}\nLocation: {{eventLocation}}\n\nThank you for choosing {{organizationName}}.\nDashboard: {{appUrl}}/my-bookings?tab=bookings',
  },
  {
    template_key: 'booking_cancellation',
    name: 'Booking Cancellation',
    subject: 'Booking Cancelled: {{bookingReference}}',
    body_text: 'Hello {{customerName}},\n\nBooking {{bookingReference}} ("{{eventName}}") has been cancelled.\nReason: {{reason}}\n\nFor assistance or refund inquiries, reach us at {{customerCareEmail}} | {{customerCarePhone}}.',
  },
  {
    template_key: 'refund_request_ack',
    name: 'Refund Request Acknowledgement',
    subject: 'Refund Request Received: {{bookingReference}}',
    body_text: 'Hello {{customerName}},\n\nWe received your refund request for booking {{bookingReference}} (Requested amount: {{requestedAmount}}).\nReason: {{reason}}\nStatus: Requested — our team will review and respond shortly.\n\nDashboard: {{appUrl}}/my-bookings?tab=refunds',
  },
  {
    template_key: 'refund_approved',
    name: 'Refund Approved',
    subject: 'Refund Approved: {{bookingReference}}',
    body_text: 'Hello {{customerName}},\n\nYour refund request for booking {{bookingReference}} has been APPROVED.\nApproved Refund Amount: {{approvedAmount}}\nNotes: {{adminNotes}}\n\nOur team will process the manual transfer and notify you once completed.',
  },
  {
    template_key: 'refund_rejected',
    name: 'Refund Rejected',
    subject: 'Refund Request Update: {{bookingReference}}',
    body_text: 'Hello {{customerName}},\n\nAfter review, your refund request for booking {{bookingReference}} could not be approved.\nReason: {{adminNotes}}\n\nIf you have questions, please contact {{customerCareEmail}} | {{customerCarePhone}}.',
  },
  {
    template_key: 'refund_completed',
    name: 'Refund Completed',
    subject: 'Refund Completed: {{bookingReference}}',
    body_text: 'Hello {{customerName}},\n\nYour refund of {{approvedAmount}} for booking {{bookingReference}} has been completed manually.\nRefund Transaction Reference: {{refundTxnRef}}\n\nOriginal payment records remain preserved in your dashboard.\nSupport: {{customerCareEmail}} | {{customerCarePhone}}',
  },
];

export function getPlatformCareSettings(db = getDb()) {
  const rows = db.prepare('SELECT key, value_json FROM platform_settings').all();
  const map = {};
  for (const r of rows) {
    try { map[r.key] = JSON.parse(r.value_json); } catch { map[r.key] = r.value_json; }
  }
  return {
    organizationName: map.organization_name || 'Speaker Booker',
    customerCareEmail: map.customer_care_email || 'support@speakerbooker.in',
    customerCarePhone: map.customer_care_phone || '+91 98200 10001',
    supportHours: map.support_hours || 'Mon–Sat, 9:30 AM – 6:30 PM IST',
    officeCity: map.office_city || 'New Delhi, India',
    acceptedPaymentMethods: map.accepted_payment_methods || 'NEFT / RTGS / IMPS Bank Transfer, UPI, Cheque (coordinated via Customer Care)',
    paymentInstructions: map.payment_instructions || 'Please contact our customer-care team with your booking reference and quotation number to receive bank transfer instructions. Once paid, share your transaction reference or upload proof in your dashboard for manual verification.',
    defaultTaxPercent: Number(map.default_tax_percent ?? 18),
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function interpolate(templateStr, vars) {
  return String(templateStr || '').replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

function wrapEmailHtml(title, bodyText, org) {
  const bodyHtml = escapeHtml(bodyText).replace(/\n/g, '<br/>');
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#fcfbe8;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#1c1f0f;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e1dc98;border-radius:14px;overflow:hidden;">
      <tr>
        <td style="background:#151822;padding:20px 26px;color:#ffffff;border-bottom:4px solid #e6b400;">
          <span style="font-size:20px;font-weight:700;">${escapeHtml(org.organizationName || 'Speaker Booker')}</span>
          <span style="display:block;font-size:12px;color:#d4d4d8;margin-top:3px;">${escapeHtml(title)}</span>
        </td>
      </tr>
      <tr>
        <td style="padding:26px;font-size:14px;line-height:1.65;color:#27272a;">
          ${bodyHtml}
        </td>
      </tr>
      <tr>
        <td style="padding:14px 26px;background:#f9f2b4;font-size:12px;color:#494e2c;border-top:1px solid #e1dc98;">
          ${escapeHtml(org.organizationName)} &bull; ${escapeHtml(org.customerCareEmail)} &bull; ${escapeHtml(org.customerCarePhone)}
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function ensureDefaultEmailTemplates(db = getDb()) {
  const hasTbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='email_templates'").get();
  if (!hasTbl) return;
  const now = nowIso();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO email_templates (id, template_key, name, subject, body_text, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const tpl of DEFAULT_EMAIL_TEMPLATES) {
    stmt.run(uuid(), tpl.template_key, tpl.name, tpl.subject, tpl.body_text, now);
  }
}

export async function dispatchTemplateEmail({
  templateKey,
  to,
  recipientName = '',
  variables = {},
  referenceType = null,
  referenceId = null,
  idempotencyKey = null,
  db = getDb(),
}) {
  if (!to) return { skipped: true, reason: 'missing_recipient' };
  ensureDefaultEmailTemplates(db);

  // Prevent duplicate sends for identical idempotency key
  if (idempotencyKey) {
    const existing = db.prepare('SELECT id, status, sent_at FROM email_logs WHERE idempotency_key = ?').get(idempotencyKey);
    if (existing && (existing.status === 'SENT' || existing.status === 'SANDBOX')) {
      return { deduplicated: true, emailLogId: existing.id, status: existing.status };
    }
  }

  const org = getPlatformCareSettings(db);
  const tpl = db.prepare('SELECT * FROM email_templates WHERE template_key = ?').get(templateKey)
    || DEFAULT_EMAIL_TEMPLATES.find((t) => t.template_key === templateKey)
    || { name: templateKey, subject: `Notification from ${org.organizationName}`, body_text: '' };

  const vars = {
    appUrl: config.appUrl.replace(/\/$/, ''),
    organizationName: org.organizationName,
    customerCareEmail: org.customerCareEmail,
    customerCarePhone: org.customerCarePhone,
    supportHours: org.supportHours,
    acceptedMethods: org.acceptedPaymentMethods,
    paymentInstructions: org.paymentInstructions,
    customerName: recipientName || 'Customer',
    ...variables,
  };

  const subject = interpolate(tpl.subject, vars);
  const bodyText = interpolate(tpl.body_text, vars);
  const bodyHtml = wrapEmailHtml(tpl.name || templateKey, bodyText, org);

  const now = nowIso();
  const logId = uuid();
  try {
    db.prepare(`
      INSERT INTO email_logs (
        id, template_key, recipient_email, recipient_name, subject, body_text, body_html,
        reference_type, reference_id, idempotency_key, status, attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', 0, ?, ?)
    `).run(logId, templateKey, to, recipientName || null, subject, bodyText, bodyHtml, referenceType, referenceId, idempotencyKey || null, now, now);
  } catch {
    // If idempotency_key collided concurrently, return safely
    const dup = idempotencyKey ? db.prepare('SELECT id, status FROM email_logs WHERE idempotency_key = ?').get(idempotencyKey) : null;
    if (dup) return { deduplicated: true, emailLogId: dup.id, status: dup.status };
  }

  try {
    const res = await sendEmail({ to, subject, text: bodyText, html: bodyHtml });
    const status = res?.sent ? 'SENT' : config.isEmailConfigured ? 'FAILED' : 'SANDBOX';
    const doneTs = nowIso();
    db.prepare(`
      UPDATE email_logs SET status = ?, attempts = attempts + 1, sent_at = ?, error_message = NULL, updated_at = ?
      WHERE id = ?
    `).run(status, doneTs, doneTs, logId);
    return { emailLogId: logId, status, sent: Boolean(res?.sent) };
  } catch (err) {
    db.prepare(`
      UPDATE email_logs SET status = 'FAILED', attempts = attempts + 1, error_message = ?, updated_at = ?
      WHERE id = ?
    `).run(String(err.message || 'SMTP send failed').slice(0, 500), nowIso(), logId);
    return { emailLogId: logId, status: 'FAILED', sent: false, error: err.message };
  }
}

export async function retryEmailLog(logId, db = getDb()) {
  const row = db.prepare('SELECT * FROM email_logs WHERE id = ?').get(logId);
  if (!row) return null;
  try {
    const res = await sendEmail({
      to: row.recipient_email,
      subject: row.subject,
      text: row.body_text || '',
      html: row.body_html || wrapEmailHtml(row.template_key, row.body_text || '', getPlatformCareSettings(db)),
    });
    const status = res?.sent ? 'SENT' : config.isEmailConfigured ? 'FAILED' : 'SANDBOX';
    const ts = nowIso();
    db.prepare('UPDATE email_logs SET status = ?, attempts = attempts + 1, sent_at = ?, error_message = NULL, updated_at = ? WHERE id = ?').run(status, ts, ts, logId);
    return db.prepare('SELECT * FROM email_logs WHERE id = ?').get(logId);
  } catch (err) {
    db.prepare('UPDATE email_logs SET status = \'FAILED\', attempts = attempts + 1, error_message = ?, updated_at = ? WHERE id = ?').run(String(err.message || 'Retry failed').slice(0, 500), nowIso(), logId);
    return db.prepare('SELECT * FROM email_logs WHERE id = ?').get(logId);
  }
}
