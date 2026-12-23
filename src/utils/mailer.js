import net from 'node:net';
import tls from 'node:tls';
import { config } from '../config.js';
import { isValidEmailAddress } from './validators.js';

function sanitizeHeaderValue(value) {
  return String(value ?? '').replace(/[\r\n\0]+/g, ' ').trim();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractBareAddress(fromValue) {
  const m = String(fromValue || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(fromValue || '')).trim();
}

function dotStuff(body) {
  return String(body || '')
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..');
}

function detectMode() {
  if (!config.isEmailConfigured) return 'sandbox';
  const h = config.smtpHost.toLowerCase();
  if (h.includes('brevo')) return 'brevo_smtp';
  if (h.includes('gmail')) return 'gmail_smtp';
  return 'smtp';
}

export function getEmailProviderStatus() {
  const user = config.smtpUser;
  let userMasked = null;
  if (user) {
    const at = user.indexOf('@');
    if (at > 2) userMasked = `${user.slice(0, 2)}***${user.slice(at)}`;
    else if (at > 0) userMasked = `***${user.slice(at)}`;
    else userMasked = '***';
  }
  return {
    configured: config.isEmailConfigured,
    host: config.smtpHost,
    port: config.smtpPort,
    userMasked,
    from: config.smtpFrom,
    mode: detectMode(),
  };
}

export function buildMimeMessage({ from, to, subject, text, html }) {
  const safeFrom = sanitizeHeaderValue(from);
  const safeTo = sanitizeHeaderValue(to);
  if (!isValidEmailAddress(safeTo)) {
    throw new Error('Invalid recipient email address');
  }
  const safeSubject = sanitizeHeaderValue(subject);
  const encodedSubject = /^[\x20-\x7e]*$/.test(safeSubject)
    ? safeSubject
    : `=?UTF-8?B?${Buffer.from(safeSubject, 'utf8').toString('base64')}?=`;
  const boundary = `sb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const dateHeader = new Date().toUTCString();

  const lines = [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${encodedSubject}`,
    `Date: ${dateHeader}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(text || ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(html || ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
    '',
    `--${boundary}--`,
    '',
  ];
  return dotStuff(lines.join('\r\n'));
}

/**
 * Pure Node.js RFC 5321 SMTP client supporting:
 * - Port 465: implicit TLS (SMTPS)
 * - Port 587: plain TCP -> STARTTLS upgrade with strict TLS certificate verification
 * Never logs SMTP_PASS or AUTH frames.
 */
function sendViaSmtp({ host, port, user, pass, mailFrom, rcptTo, mimeData }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    let step = 'greeting';
    let activeSocket = null;
    const useImplicitTls = Number(port) === 465;

    const done = (err, info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        activeSocket?.end();
        activeSocket?.destroy();
      } catch {
        // ignore close errors
      }
      if (err) reject(err);
      else resolve(info);
    };

    const timer = setTimeout(() => {
      done(new Error(`SMTP connection to ${host}:${port} timed out after 15s`));
    }, 15_000);

    const writeCmd = (cmd) => {
      activeSocket.write(`${cmd}\r\n`);
    };

    const attachDataHandler = (sock) => {
      sock.on('error', (err) => done(new Error(`SMTP transport error: ${err.message}`)));
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\r\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line || /^\d{3}-/.test(line)) continue;
          const code = Number(line.slice(0, 3));
          if (!Number.isFinite(code)) continue;

          if (step === 'greeting') {
            if (code !== 220) return done(new Error(`SMTP greeting rejected (${code})`));
            if (useImplicitTls) {
              step = 'ehlo_auth';
              writeCmd('EHLO speakerbooker.local');
            } else {
              step = 'ehlo_plain';
              writeCmd('EHLO speakerbooker.local');
            }
          } else if (step === 'ehlo_plain') {
            if (code !== 250) return done(new Error(`SMTP EHLO rejected (${code})`));
            step = 'starttls';
            writeCmd('STARTTLS');
          } else if (step === 'starttls') {
            if (code !== 220) return done(new Error(`SMTP STARTTLS rejected (${code})`));
            sock.removeAllListeners('data');
            sock.removeAllListeners('error');
            buffer = '';
            const tlsSock = tls.connect({
              socket: sock,
              servername: host,
              rejectUnauthorized: true,
            });
            activeSocket = tlsSock;
            step = 'ehlo_auth';
            tlsSock.once('secureConnect', () => {
              writeCmd('EHLO speakerbooker.local');
            });
            attachDataHandler(tlsSock);
            return;
          } else if (step === 'ehlo_auth') {
            if (code !== 250) return done(new Error(`SMTP EHLO rejected (${code})`));
            step = 'auth_login';
            writeCmd('AUTH LOGIN');
          } else if (step === 'auth_login') {
            if (code !== 334) return done(new Error(`SMTP AUTH LOGIN rejected (${code})`));
            step = 'auth_user';
            writeCmd(Buffer.from(user, 'utf8').toString('base64'));
          } else if (step === 'auth_user') {
            if (code !== 334) return done(new Error(`SMTP username rejected (${code})`));
            step = 'auth_pass';
            writeCmd(Buffer.from(pass, 'utf8').toString('base64'));
          } else if (step === 'auth_pass') {
            if (code !== 235) return done(new Error('SMTP authentication failed — verify SMTP_USER and SMTP_PASS.'));
            step = 'mail_from';
            writeCmd(`MAIL FROM:<${mailFrom}>`);
          } else if (step === 'mail_from') {
            if (code !== 250) return done(new Error(`SMTP MAIL FROM rejected (${code})`));
            step = 'rcpt_to';
            writeCmd(`RCPT TO:<${rcptTo}>`);
          } else if (step === 'rcpt_to') {
            if (code !== 250 && code !== 251) return done(new Error(`SMTP recipient rejected (${code})`));
            step = 'data_cmd';
            writeCmd('DATA');
          } else if (step === 'data_cmd') {
            if (code !== 354) return done(new Error(`SMTP DATA rejected (${code})`));
            step = 'data_body';
            activeSocket.write(`${mimeData}\r\n.\r\n`);
          } else if (step === 'data_body') {
            if (code !== 250) return done(new Error(`SMTP message rejected (${code})`));
            step = 'quit';
            writeCmd('QUIT');
            return done(null, { accepted: true, responseCode: code });
          }
        }
      });
    };

    activeSocket = useImplicitTls
      ? tls.connect({ host, port: Number(port), servername: host, rejectUnauthorized: true })
      : net.connect({ host, port: Number(port) });

    attachDataHandler(activeSocket);
  });
}

export async function sendEmail({ to, subject, text, html }) {
  const cleanTo = sanitizeHeaderValue(to);
  if (!isValidEmailAddress(cleanTo)) {
    throw new Error('Invalid recipient email address');
  }
  const mimeData = buildMimeMessage({
    from: config.smtpFrom,
    to: cleanTo,
    subject,
    text,
    html,
  });

  if (!config.isEmailConfigured) {
    return {
      sent: false,
      mode: 'sandbox',
      to: cleanTo,
      reason: 'SMTP is not configured yet. Add SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS in .env.',
    };
  }

  const mailFrom = extractBareAddress(config.smtpFrom);
  await sendViaSmtp({
    host: config.smtpHost,
    port: config.smtpPort,
    user: config.smtpUser,
    pass: config.smtpPass,
    mailFrom,
    rcptTo: cleanTo,
    mimeData,
  });

  return {
    sent: true,
    mode: detectMode(),
    to: cleanTo,
  };
}

export async function sendPaymentLinkEmail({
  to,
  customerName,
  bookingReference,
  bookingRequestId,
  eventName,
  eventDate,
  speakerName,
  invoiceNumber,
  amount,
  currency = 'INR',
  expiresAt,
  notes,
}) {
  const formattedAmount = `₹${Number(amount).toLocaleString('en-IN')}`;
  const dueText = expiresAt
    ? new Date(expiresAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
    : 'Within 72 hours';
  const baseUrl = config.appUrl.replace(/\/$/, '');
  const payUrl = `${baseUrl}/my-bookings?pay=${encodeURIComponent(bookingRequestId)}`;
  const refundPolicyUrl = `${baseUrl}/legal/refunds`;
  const termsUrl = `${baseUrl}/legal/terms`;
  const privacyUrl = `${baseUrl}/legal/privacy`;
  const subject = `Payment Request: ${bookingReference} — ${formattedAmount} (${invoiceNumber})`;

  const text = [
    `Hello ${customerName || 'Organizer'},`,
    '',
    `Your booking request ${bookingReference} for "${eventName}" has been reviewed and approved for payment.`,
    '',
    `Invoice Number: ${invoiceNumber}`,
    `Allocated Speaker: ${speakerName || 'Confirmed by Admin'}`,
    `Event Date: ${eventDate || 'TBD'}`,
    `Amount Due: ${formattedAmount} (${currency})`,
    `Payment Deadline: ${dueText}`,
    notes ? `Notes: ${notes}` : '',
    '',
    `Proceed to your checkout page to complete payment:`,
    payUrl,
    '',
    `Policies & Legal Links:`,
    `- Cancellation & Refund Policy: ${refundPolicyUrl}`,
    `- Terms & Conditions: ${termsUrl}`,
    `- Privacy Policy: ${privacyUrl}`,
    '',
    '— Speaker Booker Bureau (India)',
  ].filter(Boolean).join('\n');

  const html = `
<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#faf9f6;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#18181b;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e4e1d9;border-radius:14px;overflow:hidden;">
      <tr>
        <td style="background:#18181b;padding:20px 26px;color:#ffffff;">
          <span style="font-size:20px;font-weight:700;">Speaker<span style="color:#f97316;">Booker</span></span>
          <span style="display:block;font-size:12px;color:#a1a1aa;margin-top:2px;">Curated Speaker Bureau &bull; Payment Request</span>
        </td>
      </tr>
      <tr>
        <td style="padding:26px;">
          <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${escapeHtml(customerName || 'Organizer')}</strong>,</p>
          <p style="margin:0 0 18px;font-size:14px;color:#52525b;line-height:1.55;">
            Your booking request <strong>${escapeHtml(bookingReference)}</strong> for <strong>${escapeHtml(eventName)}</strong> has been approved for payment. Please open your checkout page to complete payment securely.
          </p>
          <table width="100%" cellpadding="8" cellspacing="0" style="background:#faf9f6;border:1px solid #e4e1d9;border-radius:10px;font-size:13px;margin-bottom:20px;">
            <tr><td style="color:#71717a;">Invoice Number</td><td style="text-align:right;font-weight:600;">${escapeHtml(invoiceNumber)}</td></tr>
            <tr><td style="color:#71717a;">Allocated Speaker</td><td style="text-align:right;font-weight:600;">${escapeHtml(speakerName || 'Assigned by Admin')}</td></tr>
            <tr><td style="color:#71717a;">Event Date</td><td style="text-align:right;font-weight:600;">${escapeHtml(eventDate || 'TBD')}</td></tr>
            <tr><td style="color:#71717a;">Payee</td><td style="text-align:right;font-weight:600;">DAYANAND GUPTA — Speaker Booker</td></tr>
            <tr><td style="color:#71717a;">Payment Deadline</td><td style="text-align:right;font-weight:600;">${escapeHtml(dueText)}</td></tr>
            <tr><td style="border-top:1px solid #e4e1d9;font-size:14px;font-weight:700;">Amount Due</td><td style="border-top:1px solid #e4e1d9;text-align:right;font-size:18px;font-weight:700;color:#e85d04;">${escapeHtml(formattedAmount)}</td></tr>
          </table>
          ${notes ? `<p style="font-size:13px;color:#52525b;margin:0 0 18px;"><strong>Curator note:</strong> ${escapeHtml(notes)}</p>` : ''}
          <div style="text-align:center;margin:22px 0;">
            <a href="${escapeHtml(payUrl)}" style="display:inline-block;padding:12px 26px;background:#e85d04;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:700;font-size:14px;">Proceed to Payment &rarr;</a>
          </div>
          <p style="font-size:12px;color:#71717a;line-height:1.65;margin:18px 0 0;border-top:1px solid #e4e1d9;padding-top:14px;">
            Checkout link: <a href="${escapeHtml(payUrl)}" style="color:#e85d04;word-break:break-all;">${escapeHtml(payUrl)}</a><br />
            Please review our policies before completing payment:<br />
            <a href="${escapeHtml(refundPolicyUrl)}" style="color:#e85d04;">Cancellation &amp; Refund Policy</a> &bull;
            <a href="${escapeHtml(termsUrl)}" style="color:#e85d04;">Terms &amp; Conditions</a> &bull;
            <a href="${escapeHtml(privacyUrl)}" style="color:#e85d04;">Privacy Policy</a>
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

  return sendEmail({ to, subject, text, html });
}

export async function sendAccountDeleteOtpEmail({ to, fullName, code }) {
  const subject = 'Confirm permanent account deletion — Speaker Booker';
  const text = [
    `Hello ${fullName || 'User'},`,
    '',
    'We received a request to permanently delete your Speaker Booker account.',
    `Your 6-digit verification code (valid for 10 minutes): ${code}`,
    '',
    'Do not share this code with anyone. If you did not request account deletion, change your password immediately.',
    '— Speaker Booker Security Desk',
  ].join('\n');

  const html = `
<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#faf9f6;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#18181b;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e4e1d9;border-radius:14px;overflow:hidden;">
      <tr>
        <td style="background:#18181b;padding:20px 26px;color:#ffffff;">
          <span style="font-size:20px;font-weight:700;">Speaker<span style="color:#f97316;">Booker</span></span>
          <span style="display:block;font-size:12px;color:#a1a1aa;margin-top:2px;">Account Deletion Verification</span>
        </td>
      </tr>
      <tr>
        <td style="padding:26px;">
          <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${escapeHtml(fullName || 'User')}</strong>,</p>
          <p style="margin:0 0 16px;font-size:14px;color:#52525b;line-height:1.55;">
            Enter this single-use 6-digit verification code (valid for <strong>10 minutes</strong>) to confirm permanent deletion of your Speaker Booker account.
          </p>
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:14px;text-align:center;font-family:monospace;font-size:24px;letter-spacing:0.25em;font-weight:700;color:#b91c1c;margin-bottom:18px;">
            ${escapeHtml(code)}
          </div>
          <p style="font-size:12px;color:#71717a;margin:16px 0 0;border-top:1px solid #e4e1d9;padding-top:12px;">
            If you did not request this, ignore this email and change your password immediately.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

  return sendEmail({ to, subject, text, html });
}

export async function sendPasswordResetEmail({ to, fullName, token }) {
  const baseUrl = config.appUrl.replace(/\/$/, '');
  const resetUrl = `${baseUrl}/auth/login?reset=1&email=${encodeURIComponent(to)}&token=${encodeURIComponent(token)}`;
  const subject = 'Reset your Speaker Booker password';

  const text = [
    `Hello ${fullName || 'User'},`,
    '',
    'We received a request to reset your Speaker Booker password.',
    `Single-use reset token (valid for 30 minutes): ${token}`,
    '',
    'Or click this link to open the reset form:',
    resetUrl,
    '',
    'If you did not request this, you can safely ignore this email.',
    '— Speaker Booker Security Desk',
  ].join('\n');

  const html = `
<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#faf9f6;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#18181b;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e4e1d9;border-radius:14px;overflow:hidden;">
      <tr>
        <td style="background:#18181b;padding:20px 26px;color:#ffffff;">
          <span style="font-size:20px;font-weight:700;">Speaker<span style="color:#f97316;">Booker</span></span>
          <span style="display:block;font-size:12px;color:#a1a1aa;margin-top:2px;">Password Reset Request</span>
        </td>
      </tr>
      <tr>
        <td style="padding:26px;">
          <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${escapeHtml(fullName || 'User')}</strong>,</p>
          <p style="margin:0 0 16px;font-size:14px;color:#52525b;line-height:1.55;">
            Use the single-use reset token below (valid for <strong>30 minutes</strong>) or click the button to set a new password. Changing your password signs out all old sessions automatically.
          </p>
          <div style="background:#faf9f6;border:1px solid #e4e1d9;border-radius:10px;padding:12px;text-align:center;font-family:monospace;font-size:14px;word-break:break-all;margin-bottom:18px;">
            <strong>${escapeHtml(token)}</strong>
          </div>
          <div style="text-align:center;margin:20px 0;">
            <a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:12px 24px;background:#e85d04;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:700;font-size:14px;">Reset Password &rarr;</a>
          </div>
          <p style="font-size:12px;color:#71717a;margin:16px 0 0;border-top:1px solid #e4e1d9;padding-top:12px;">
            If you didn’t request this reset, you can safely ignore this email. Your password will remain unchanged.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

  return sendEmail({ to, subject, text, html });
}
