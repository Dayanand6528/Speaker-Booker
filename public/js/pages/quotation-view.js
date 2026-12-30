import { api } from '../api.js';
import {
  escapeHtml,
  formatCurrency,
  formatDate,
  openModal,
  showToast,
  statusBadge,
} from '../ui.js';

export async function renderQuotationView(container, { params, user, navigate }) {
  if (!user) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    navigate(`/auth/login?next=${next}`);
    return;
  }

  const paint = async () => {
    container.innerHTML = `<div class="container page-loading">Loading quotation…</div>`;
    const res = await api.get(`/api/quotations/${encodeURIComponent(params.id)}`);
    const q = res.quotation;
    const isCustomer = q.customerId === user.id;
    const canRespond = isCustomer && ['Sent', 'Viewed'].includes(q.status);
    const canRequestPayInstr = isCustomer && q.status === 'Accepted' && q.bookingRequestId;

    container.innerHTML = `
      <div class="container reveal">
        <div class="flex-between mb-2" style="flex-wrap:wrap;gap:0.75rem">
          <a href="${isCustomer ? '/my-bookings?tab=quotations' : '/dashboard?tab=quotations'}" class="btn btn-ghost btn-sm" data-link>← Back</a>
          <div class="flex-gap" style="flex-wrap:wrap">
            <a href="/api/quotations/${encodeURIComponent(q.id)}/pdf" class="btn btn-secondary btn-sm" target="_blank" rel="noopener">Download PDF</a>
            ${canRequestPayInstr ? `<button type="button" class="btn btn-primary btn-sm" id="qv-req-pay">Request Payment Instructions</button>` : ''}
          </div>
        </div>

        <article class="qdoc">
          <div class="qdoc-head">
            <div>
              <span class="badge badge-neutral">Official Quotation</span>
              <h1>${escapeHtml(q.quotationNumber)}</h1>
              <div class="text-sm text-muted">Prepared for ${escapeHtml(q.customerName || q.customerEmail)}</div>
            </div>
            <div style="text-align:right">
              ${statusBadge(q.status)}
              <div class="text-sm text-muted mt-1">Valid until: <strong>${escapeHtml(formatDate(q.validityDate))}</strong></div>
              ${q.requestReference ? `<div class="text-subtle" style="font-size:0.78rem">Ref: ${escapeHtml(q.requestReference)}</div>` : ''}
            </div>
          </div>

          <div class="qdoc-body">
            <div class="qdoc-meta">
              <div class="kv-item">
                <span>Customer / Organization</span>
                <strong>${escapeHtml(q.customerName)}${q.customerOrg ? ` (${escapeHtml(q.customerOrg)})` : ''}</strong>
                <div class="text-subtle text-sm">${escapeHtml(q.customerEmail)}</div>
              </div>
              <div class="kv-item">
                <span>Selected Speaker</span>
                <strong>${escapeHtml(q.speakerName)}</strong>
                <div class="text-subtle text-sm">${escapeHtml(q.eventMode || 'offline')} • ${escapeHtml(q.eventType || 'event')}</div>
              </div>
              <div class="kv-item">
                <span>Event Name</span>
                <strong>${escapeHtml(q.eventName)}</strong>
              </div>
              <div class="kv-item">
                <span>Event Date &amp; Location</span>
                <strong>${escapeHtml(formatDate(q.eventDate))} • ${escapeHtml(q.eventLocation || 'India')}</strong>
              </div>
            </div>

            <div class="table-wrap">
              <table class="qdoc-table">
                <thead>
                  <tr><th>Item Description</th><th class="num">Amount (${escapeHtml(q.currency || 'INR')})</th></tr>
                </thead>
                <tbody>
                  <tr><td>Speaker Engagement Fee</td><td class="num">${formatCurrency(q.speakerFee, q.currency)}</td></tr>
                  ${q.travelCharges > 0 ? `<tr><td>Travel Charges</td><td class="num">${formatCurrency(q.travelCharges, q.currency)}</td></tr>` : ''}
                  ${q.accommodationCharges > 0 ? `<tr><td>Accommodation Charges</td><td class="num">${formatCurrency(q.accommodationCharges, q.currency)}</td></tr>` : ''}
                  ${q.otherCharges > 0 ? `<tr><td>Other Additional Charges</td><td class="num">${formatCurrency(q.otherCharges, q.currency)}</td></tr>` : ''}
                  <tr><td>Applicable Tax (${q.taxPercent}%)</td><td class="num">${formatCurrency(q.taxAmount, q.currency)}</td></tr>
                  <tr class="qdoc-total-row"><td>Final Quotation Amount</td><td class="num">${formatCurrency(q.finalAmount, q.currency)}</td></tr>
                </tbody>
              </table>
            </div>

            ${q.terms ? `
              <div class="mt-2">
                <strong class="text-sm">Terms &amp; Conditions</strong>
                <p class="text-sm text-muted" style="white-space:pre-line;margin:0.3rem 0 0">${escapeHtml(q.terms)}</p>
              </div>` : ''}

            ${q.additionalInstructions ? `
              <div class="mt-2">
                <strong class="text-sm">Additional Instructions</strong>
                <p class="text-sm text-muted" style="white-space:pre-line;margin:0.3rem 0 0">${escapeHtml(q.additionalInstructions)}</p>
              </div>` : ''}

            ${q.customerNote ? `
              <div class="alert alert-info text-sm mt-2">
                <strong>Customer Note:</strong> ${escapeHtml(q.customerNote)}
              </div>` : ''}

            ${canRespond ? `
              <div class="flex-gap mt-3" style="padding-top:1.25rem;border-top:1px solid var(--border);flex-wrap:wrap">
                <button type="button" class="btn btn-primary btn-lg" id="qv-accept">Accept Quotation</button>
                <button type="button" class="btn btn-secondary" id="qv-clarify">Request Clarification</button>
                <button type="button" class="btn btn-danger" id="qv-reject">Reject Quotation</button>
              </div>` : ''}

            ${canRequestPayInstr ? `
              <div class="alert alert-success mt-3">
                <strong>Quotation Accepted!</strong> Linked booking: <strong>${escapeHtml(q.booking?.reference || '')}</strong> (${escapeHtml(q.booking?.status || 'Awaiting Payment Instructions')}).
                <div class="mt-1">
                  <button type="button" class="btn btn-primary btn-sm" id="qv-req-pay-bottom">Request Payment Instructions</button>
                  <a href="/my-bookings?tab=payments" class="btn btn-secondary btn-sm" data-link>Go to Payment Status</a>
                </div>
              </div>` : ''}

            ${(q.history || []).length ? `
              <div class="mt-3" style="padding-top:1.25rem;border-top:1px solid var(--border)">
                <strong class="text-sm">Quotation History</strong>
                <div style="display:flex;flex-direction:column;gap:0.45rem;margin-top:0.65rem">
                  ${q.history.map((h) => `
                    <div class="flex-between text-sm" style="padding:0.45rem 0.65rem;background:var(--bg-subtle);border-radius:var(--radius-sm)">
                      <span><strong>${escapeHtml(h.toStatus)}</strong>${h.remarks ? ` — ${escapeHtml(h.remarks)}` : ''}</span>
                      <span class="text-subtle" style="font-size:0.75rem">${escapeHtml(h.actorName || h.actorRole || '')} • ${escapeHtml(formatDate(h.createdAt))}</span>
                    </div>`).join('')}
                </div>
              </div>` : ''}
          </div>
        </article>
      </div>
    `;

    const doRespond = async (action, note = '') => {
      const resp = await api.post(`/api/quotations/${encodeURIComponent(q.id)}/respond`, { action, note });
      showToast(resp.message || `Quotation ${action}ed.`, 'success');
      await paint();
    };

    document.getElementById('qv-accept')?.addEventListener('click', () => {
      openModal({
        title: `Accept Quotation ${q.quotationNumber}`,
        bodyHtml: `
          <p class="text-sm text-muted">Confirm acceptance of <strong>${formatCurrency(q.finalAmount, q.currency)}</strong> for <strong>${escapeHtml(q.eventName)}</strong>. A booking record will be created so you can request payment instructions.</p>
          <div class="field"><label for="qa-note">Optional Note</label><textarea id="qa-note" class="textarea" rows="2"></textarea></div>
          <button type="button" class="btn btn-primary" id="qa-confirm">Confirm Acceptance</button>
        `,
        onMount: (_r, close) => {
          document.getElementById('qa-confirm').addEventListener('click', async () => {
            try {
              await doRespond('accept', document.getElementById('qa-note').value.trim());
              close();
            } catch (err) { showToast(err.message, 'error'); }
          });
        },
      });
    });

    document.getElementById('qv-reject')?.addEventListener('click', () => {
      openModal({
        title: `Reject Quotation ${q.quotationNumber}`,
        bodyHtml: `
          <div class="field"><label for="qrj-note">Reason / Feedback (optional)</label><textarea id="qrj-note" class="textarea" rows="3"></textarea></div>
          <button type="button" class="btn btn-danger" id="qrj-confirm">Confirm Rejection</button>
        `,
        onMount: (_r, close) => {
          document.getElementById('qrj-confirm').addEventListener('click', async () => {
            try {
              await doRespond('reject', document.getElementById('qrj-note').value.trim());
              close();
            } catch (err) { showToast(err.message, 'error'); }
          });
        },
      });
    });

    document.getElementById('qv-clarify')?.addEventListener('click', () => {
      openModal({
        title: `Request Clarification`,
        bodyHtml: `
          <div class="field"><label for="qcl-note">Your Question *</label><textarea id="qcl-note" class="textarea" rows="3" required placeholder="Ask about travel scope, timing, deliverables…"></textarea></div>
          <button type="button" class="btn btn-primary" id="qcl-confirm">Send Question</button>
        `,
        onMount: (_r, close) => {
          document.getElementById('qcl-confirm').addEventListener('click', async () => {
            try {
              await doRespond('clarify', document.getElementById('qcl-note').value.trim());
              close();
            } catch (err) { showToast(err.message, 'error'); }
          });
        },
      });
    });

    const handlePayInstr = async () => {
      try {
        const resp = await api.post(`/api/bookings/${encodeURIComponent(q.bookingRequestId)}/request-payment-instructions`, {});
        showToast(resp.message || 'Payment instructions emailed!', 'success');
        openModal({
          title: 'Payment Instructions Sent',
          bodyHtml: `
            <p class="text-sm text-muted">Customer-care contact details and payment guidance have been emailed to your registered address:</p>
            <div class="kv-grid mt-2">
              <div class="kv-item"><span>Customer Care Email</span><strong>${escapeHtml(resp.customerCare.email)}</strong></div>
              <div class="kv-item"><span>Customer Care Phone</span><strong>${escapeHtml(resp.customerCare.phone)}</strong></div>
              <div class="kv-item"><span>Support Hours</span><strong>${escapeHtml(resp.customerCare.supportHours)}</strong></div>
              <div class="kv-item"><span>Accepted Methods</span><strong>${escapeHtml(resp.customerCare.acceptedMethods)}</strong></div>
            </div>
            <p class="text-subtle text-sm mt-2">Once payment is completed through customer care, upload your payment proof inside <strong>My Dashboard → Payment Status</strong> for manual verification.</p>
            <a href="/my-bookings?tab=payments" class="btn btn-primary mt-1" data-link>Go to Payment Status</a>
          `,
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('qv-req-pay')?.addEventListener('click', handlePayInstr);
    document.getElementById('qv-req-pay-bottom')?.addEventListener('click', handlePayInstr);
  };

  await paint();
}
