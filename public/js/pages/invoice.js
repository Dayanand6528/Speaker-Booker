import { api } from '../api.js';
import { escapeHtml, formatCurrency, formatDate, statusBadge } from '../ui.js';

export async function renderInvoice(container, { params, user, navigate }) {
  if (!user) {
    navigate('/auth/login');
    return;
  }

  container.innerHTML = `<div class="container page-loading">Loading invoice…</div>`;
  const res = await api.get(`/api/invoices/${encodeURIComponent(params.id)}`);
  const inv = res.invoice;

  container.innerHTML = `
    <div class="container">
      <div class="flex-between mb-2 no-print">
        <a href="${user.role === 'SUPER_ADMIN' ? '/dashboard' : '/my-bookings'}" class="btn btn-ghost btn-sm" data-link>← Back</a>
        <button type="button" class="btn btn-primary btn-sm" id="print-invoice">Print / Save PDF</button>
      </div>

      <div class="card invoice-sheet">
        <div class="flex-between mb-2">
          <div>
            <div class="brand"><span class="brand-text">Speaker<span>Booker</span></span></div>
            <div class="text-sm text-subtle mt-1">Curated Keynote Bureau • Tax Invoice</div>
          </div>
          <div class="text-right">
            <h2 style="margin:0;font-variant-numeric:tabular-nums">${escapeHtml(inv.number)}</h2>
            <div class="mt-1">${statusBadge(inv.status)}</div>
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:1.25rem 0" />

        <div class="kv-grid mb-2">
          <div class="kv-item">
            <span>Billed To</span>
            <strong>${escapeHtml(inv.customer?.fullName || '—')}</strong>
            <div class="text-sm text-muted">${escapeHtml(inv.customer?.companyName || '')}</div>
            <div class="text-sm text-subtle">${escapeHtml(inv.customer?.email || '')}</div>
          </div>
          <div class="kv-item">
            <span>Booking Reference</span>
            <strong>${escapeHtml(inv.bookingReference)}</strong>
            <div class="text-sm text-muted">${escapeHtml(inv.eventName)}</div>
            <div class="text-sm text-subtle">${escapeHtml(formatDate(inv.eventDate))} • ${escapeHtml(inv.venueCity || 'TBD')}</div>
          </div>
          <div class="kv-item">
            <span>Issue Date</span>
            <strong>${escapeHtml(formatDate(inv.issueDate))}</strong>
            <div class="text-sm text-subtle">Payment: ${escapeHtml(inv.payment?.razorpayPaymentId || 'Recorded')}</div>
          </div>
        </div>

        <div class="table-wrap mt-2">
          <table class="data-table">
            <thead>
              <tr><th>Description</th><th class="text-right">Amount</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>Curated Speaker Engagement</strong>
                  <div class="text-sm text-muted">${escapeHtml(inv.speaker?.displayName || 'Allocated Speaker')} — ${escapeHtml(inv.eventName)}</div>
                </td>
                <td class="text-right">${formatCurrency(inv.subtotal, inv.currency)}</td>
              </tr>
              <tr>
                <td class="text-muted">GST / Taxes</td>
                <td class="text-right">${formatCurrency(inv.taxAmount, inv.currency)}</td>
              </tr>
              ${Number(inv.discountAmount) > 0
      ? `<tr><td class="text-muted">Discount</td><td class="text-right">−${formatCurrency(inv.discountAmount, inv.currency)}</td></tr>`
      : ''
    }
              <tr>
                <td><strong style="font-size:1.05rem">Total Paid</strong></td>
                <td class="text-right"><strong style="font-size:1.15rem">${formatCurrency(inv.totalAmount, inv.currency)}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>

        <p class="text-subtle text-sm mt-3" style="text-align:center">
          Computer-generated invoice verified by Speaker Booker.
        </p>
      </div>
    </div>
  `;

  document.getElementById('print-invoice')?.addEventListener('click', () => window.print());
}
