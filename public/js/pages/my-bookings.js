import { api } from '../api.js';
import { mountPhoneInput } from '../phone.js';
import {
  escapeHtml,
  fileToDataUrl,
  formatCurrency,
  formatDate,
  formatTimeAgo,
  openModal,
  showToast,
  statusBadge,
} from '../ui.js';

export async function renderMyBookings(container, { user, query, navigate, refreshAuth }) {
  if (!user) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    navigate(`/auth/login?next=${next}`);
    return;
  }

  const isSpeaker = user.roles.includes('SPEAKER') && !user.roles.includes('SUPER_ADMIN') && !user.roles.includes('SUB_ADMIN');
  const hasSpeakerProfile = Boolean(isSpeaker && user.speaker);
  const allowedTabs = [
    'requests',
    'quotations',
    'bookings',
    'payments',
    'refunds',
    'notifications',
    'support',
    'profile',
    ...(hasSpeakerProfile ? ['availability'] : []),
  ];
  const reqTab = query?.get('tab') || 'requests';
  let activeTab = allowedTabs.includes(reqTab) ? reqTab : 'bookings';

  const render = async () => {
    container.innerHTML = `<div class="container page-loading">Loading your dashboard…</div>`;
    const calls = [
      api.get('/api/quotation-requests').catch(() => ({ requests: [] })),
      api.get('/api/quotations').catch(() => ({ quotations: [] })),
      api.get('/api/bookings?limit=50').catch(() => ({ bookings: [] })),
      api.get('/api/refunds').catch(() => ({ refunds: [] })),
      api.get('/api/notifications').catch(() => ({ notifications: [], unreadCount: 0 })),
      api.get('/api/tickets').catch(() => ({ tickets: [] })),
      api.get('/api/contact-info').catch(() => ({ contact: {} })),
    ];
    if (hasSpeakerProfile) {
      calls.push(api.get(`/api/availability?speakerId=${encodeURIComponent(user.speaker.id)}`).catch(() => ({ availability: [] })));
    }
    const [qrRes, qRes, bRes, rRes, nRes, tRes, cRes, availRes] = await Promise.all(calls);
    const qRequests = qrRes.requests || [];
    const quotations = qRes.quotations || [];
    const bookings = bRes.bookings || [];
    const refunds = rRes.refunds || [];
    const notifications = nRes.notifications || [];
    const unreadCount = nRes.unreadCount || 0;
    const tickets = tRes.tickets || [];
    const contact = cRes.contact || {};
    const mySlots = availRes?.availability || [];

    const payableBookings = bookings.filter((b) =>
      b.paymentRequest || ['QUOTATION_ACCEPTED', 'AWAITING_PAYMENT_INSTRUCTIONS', 'PAYMENT_PENDING', 'PAYMENT_VERIFICATION', 'PAYMENT_VERIFIED', 'BOOKING_CONFIRMED', 'BOOKING_COMPLETED', 'REFUND_REQUESTED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(b.status)
    );

    container.innerHTML = `
      <div class="container reveal">
        <div class="page-header">
          <div>
            <h1>Customer <span>Dashboard</span></h1>
            <p>Track quotation requests, review official quotations, request payment instructions, upload payment proofs, and manage refunds.</p>
          </div>
          <div class="flex-gap" style="flex-wrap:wrap">
            <a href="/speakers" class="btn btn-secondary btn-sm" data-link>Browse Speakers</a>
            <a href="/request" class="btn btn-primary btn-sm" data-link>+ Request a Quotation</a>
          </div>
        </div>

        <div class="tabs" id="mb-tabs" style="overflow-x:auto">
          <button type="button" class="tab-btn ${activeTab === 'profile' ? 'active' : ''}" data-tab="profile">Profile</button>
          <button type="button" class="tab-btn ${activeTab === 'requests' ? 'active' : ''}" data-tab="requests">My Quotation Requests (${qRequests.length})</button>
          <button type="button" class="tab-btn ${activeTab === 'quotations' ? 'active' : ''}" data-tab="quotations">Received Quotations (${quotations.length})</button>
          <button type="button" class="tab-btn ${activeTab === 'bookings' ? 'active' : ''}" data-tab="bookings">Booking History (${bookings.length})</button>
          <button type="button" class="tab-btn ${activeTab === 'payments' ? 'active' : ''}" data-tab="payments">Payment Status (${payableBookings.length})</button>
          <button type="button" class="tab-btn ${activeTab === 'refunds' ? 'active' : ''}" data-tab="refunds">Refund Requests (${refunds.length})</button>
          <button type="button" class="tab-btn ${activeTab === 'notifications' ? 'active' : ''}" data-tab="notifications">Notifications${unreadCount ? ` (${unreadCount})` : ''}</button>
          <button type="button" class="tab-btn ${activeTab === 'support' ? 'active' : ''}" data-tab="support">Support &amp; Contact</button>
          ${hasSpeakerProfile ? `<button type="button" class="tab-btn ${activeTab === 'availability' ? 'active' : ''}" data-tab="availability">Availability (${mySlots.length})</button>` : ''}
        </div>

        <div id="mb-body"></div>
      </div>
    `;

    document.getElementById('mb-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      activeTab = btn.dataset.tab;
      window.history.replaceState({}, '', `/my-bookings?tab=${encodeURIComponent(activeTab)}`);
      render();
    });

    const body = document.getElementById('mb-body');

    // ── 1. Profile & Security
    if (activeTab === 'profile') {
      body.innerHTML = `
        <div class="split-layout-wide">
          <div class="card">
            <h3 style="margin:0 0 1rem">Account Profile</h3>
            <form id="pf-form">
              <div class="form-row">
                <div class="field"><label for="pf-name">Full Name</label><input id="pf-name" class="input" value="${escapeHtml(user.fullName || '')}" required /></div>
                <div class="field"><label for="pf-email">Email Address</label><input id="pf-email" class="input" value="${escapeHtml(user.email || '')}" disabled /></div>
              </div>
              <div class="form-row">
                <div class="field"><label>Mobile Number (India)</label><div id="pf-phone-mount"></div></div>
                <div class="field"><label for="pf-company">Organization / Company</label><input id="pf-company" class="input" value="${escapeHtml(user.companyName || user.organization || '')}" /></div>
              </div>
              <div class="field"><label for="pf-title">Designation / Role</label><input id="pf-title" class="input" value="${escapeHtml(user.jobTitle || '')}" /></div>
              <button type="submit" class="btn btn-primary">Save Profile</button>
            </form>
          </div>

          <div style="display:flex;flex-direction:column;gap:1rem">
            <div class="card" id="security">
              <h3 style="margin:0 0 0.85rem">Change Password</h3>
              <form id="pw-form">
                <div class="field"><label for="pw-cur">Current Password</label><input id="pw-cur" type="password" class="input" required /></div>
                <div class="field"><label for="pw-new">New Password</label><input id="pw-new" type="password" class="input" required minlength="8" /></div>
                <button type="submit" class="btn btn-secondary">Update Password</button>
              </form>
            </div>

            ${!user.roles.includes('SUPER_ADMIN') && !user.roles.includes('SUB_ADMIN') ? `
            <div class="card" style="border-color:color-mix(in srgb,var(--danger) 35%,transparent)">
              <h3 style="margin:0 0 0.4rem;color:var(--danger)">Delete Account (2-Step Verification)</h3>
              <p class="text-sm text-muted" style="margin:0 0 0.85rem">Permanent deletion requires password confirmation and a 6-digit email verification code.</p>
              <button type="button" class="btn btn-danger btn-sm" id="btn-del-acct">Delete My Account</button>
            </div>` : ''}
          </div>
        </div>
      `;

      const phoneCtrl = mountPhoneInput(document.getElementById('pf-phone-mount'), { id: 'pf-phone', initialValue: user.phone || '' });
      document.getElementById('pf-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const pv = phoneCtrl.getValue();
          await api.patch('/api/auth/me', {
            fullName: document.getElementById('pf-name').value.trim(),
            phone: pv.e164 || pv.raw || undefined,
            phoneCountry: 'IN',
            companyName: document.getElementById('pf-company').value.trim(),
            jobTitle: document.getElementById('pf-title').value.trim(),
          });
          await refreshAuth();
          showToast('Profile saved.', 'success');
        } catch (err) { showToast(err.message, 'error'); }
      });

      document.getElementById('pw-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api.post('/api/auth/change-password', {
            currentPassword: document.getElementById('pw-cur').value,
            newPassword: document.getElementById('pw-new').value,
          });
          if (res.token) api.setAuthToken(res.token);
          e.target.reset();
          showToast('Password updated and old sessions revoked.', 'success');
        } catch (err) { showToast(err.message, 'error'); }
      });

      document.getElementById('btn-del-acct')?.addEventListener('click', () => {
        openModal({
          title: '2-Step Verification — Delete Account',
          bodyHtml: `
            <div class="field"><label for="del-pw">Step 1: Current Password</label><input id="del-pw" type="password" class="input" /></div>
            <button type="button" class="btn btn-secondary btn-sm mb-2" id="del-send-otp">Send 6-Digit Email OTP</button>
            <div id="del-step2" class="hidden">
              <div class="field"><label for="del-otp">Step 2: 6-Digit OTP</label><input id="del-otp" class="input" maxlength="6" /></div>
              <div class="field"><label for="del-confirm">Type DELETE to confirm</label><input id="del-confirm" class="input" placeholder="DELETE" /></div>
              <button type="button" class="btn btn-danger" id="del-submit">Permanently Delete Account</button>
            </div>
          `,
          onMount: (_r, close) => {
            document.getElementById('del-send-otp').addEventListener('click', async () => {
              try {
                const resp = await api.post('/api/auth/delete/otp', { password: document.getElementById('del-pw').value });
                showToast(resp.message || 'Verification code sent.', 'success');
                document.getElementById('del-step2').classList.remove('hidden');
              } catch (err) { showToast(err.message, 'error'); }
            });
            document.getElementById('del-submit').addEventListener('click', async () => {
              try {
                const resp = await api.del('/api/auth/me', {
                  password: document.getElementById('del-pw').value,
                  otpCode: document.getElementById('del-otp').value.trim(),
                  confirmText: document.getElementById('del-confirm').value.trim(),
                });
                api.setAuthToken(null);
                close();
                showToast(resp.message || 'Account deleted.', 'info');
                await refreshAuth();
                navigate('/');
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      });
      return;
    }

    // ── 2. My Quotation Requests
    if (activeTab === 'requests') {
      body.innerHTML = qRequests.length
        ? `<div style="display:flex;flex-direction:column;gap:0.9rem">
            ${qRequests.map((r) => `
              <div class="card">
                <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
                  <div>
                    <div class="flex-gap mb-1">
                      <strong>${escapeHtml(r.reference)}</strong>
                      ${statusBadge(r.status)}
                    </div>
                    <h3 style="margin:0 0 0.2rem">${escapeHtml(r.eventName)}</h3>
                    <div class="text-sm text-muted">Speaker: <strong>${escapeHtml(r.speakerName)}</strong> • ${escapeHtml(formatDate(r.eventDate))} • ${escapeHtml(r.eventLocation)} (${escapeHtml(r.eventMode)})</div>
                  </div>
                  <div class="flex-gap">
                    ${r.linkedQuotation && r.linkedQuotation.status !== 'Draft'
                      ? `<a href="/quotations/${encodeURIComponent(r.linkedQuotation.id)}" class="btn btn-primary btn-sm" data-link>View Quotation ${escapeHtml(r.linkedQuotation.quotationNumber)}</a>`
                      : `<span class="text-subtle text-sm">Awaiting Admin quotation</span>`}
                  </div>
                </div>
              </div>`).join('')}
          </div>`
        : `<div class="card empty-state">You have not submitted any quotation requests yet. <a href="/speakers" class="btn-link" data-link>Browse speakers</a> to get started.</div>`;
      return;
    }

    // ── 3. Received Quotations
    if (activeTab === 'quotations') {
      body.innerHTML = quotations.length
        ? `<div style="display:flex;flex-direction:column;gap:0.9rem">
            ${quotations.map((q) => `
              <div class="card">
                <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
                  <div>
                    <div class="flex-gap mb-1">
                      <strong>${escapeHtml(q.quotationNumber)}</strong>
                      ${statusBadge(q.status)}
                    </div>
                    <h3 style="margin:0 0 0.2rem">${escapeHtml(q.eventName)}</h3>
                    <div class="text-sm text-muted">Speaker: <strong>${escapeHtml(q.speakerName)}</strong> • Valid until ${escapeHtml(formatDate(q.validityDate))}</div>
                  </div>
                  <div style="text-align:right">
                    <div class="text-subtle" style="font-size:0.74rem">Total Quotation Amount</div>
                    <strong style="font-size:1.2rem;color:var(--accent)">${formatCurrency(q.finalAmount, q.currency)}</strong>
                    <div class="flex-gap mt-1" style="justify-content:flex-end;flex-wrap:wrap">
                      <a href="/quotations/${encodeURIComponent(q.id)}" class="btn btn-primary btn-sm" data-link>${['Sent', 'Viewed'].includes(q.status) ? 'Review & Respond' : 'Open Quotation'}</a>
                      <a href="/api/quotations/${encodeURIComponent(q.id)}/pdf" class="btn btn-secondary btn-sm" target="_blank" rel="noopener">PDF</a>
                    </div>
                  </div>
                </div>
              </div>`).join('')}
          </div>`
        : `<div class="card empty-state">No quotations received yet. Once Admin prepares and sends a quotation, it will appear here and in your email.</div>`;
      return;
    }

    // ── 4. Booking History
    if (activeTab === 'bookings') {
      body.innerHTML = bookings.length
        ? `<div style="display:flex;flex-direction:column;gap:0.9rem">
            ${bookings.map((b) => {
              const canReqInstr = ['QUOTATION_ACCEPTED', 'AWAITING_PAYMENT_INSTRUCTIONS'].includes(b.status) || (b.status === 'PAYMENT_PENDING' && !b.paymentRequest);
              return `
                <div class="card">
                  <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
                    <div>
                      <div class="flex-gap mb-1">
                        <strong>${escapeHtml(b.reference)}</strong>
                        ${statusBadge(b.status)}
                      </div>
                      <h3 style="margin:0 0 0.2rem">${escapeHtml(b.eventName)}</h3>
                      <div class="text-sm text-muted">${escapeHtml(formatDate(b.eventDate))} • ${escapeHtml(b.venueCity || 'India')} • ${escapeHtml(b.selectedSpeaker?.displayName || b.preferredSpeaker?.displayName || 'Speaker TBD')}</div>
                    </div>
                    <div style="text-align:right">
                      <strong style="font-size:1.12rem">${b.finalAmount ? formatCurrency(b.finalAmount, b.currency) : 'Quote pending'}</strong>
                      <div class="flex-gap mt-1" style="justify-content:flex-end;flex-wrap:wrap">
                        ${canReqInstr ? `<button type="button" class="btn btn-primary btn-sm" data-req-instr="${escapeHtml(b.id)}">Request Payment Instructions</button>` : ''}
                        ${b.invoice ? `<a href="/invoices/${encodeURIComponent(b.invoice.number)}" class="btn btn-secondary btn-sm" data-link>Invoice</a>` : ''}
                      </div>
                    </div>
                  </div>
                </div>`;
            }).join('')}
          </div>`
        : `<div class="card empty-state">No bookings yet. Accepting a quotation creates your booking record here.</div>`;

      body.querySelectorAll('[data-req-instr]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const resp = await api.post(`/api/bookings/${encodeURIComponent(btn.dataset.reqInstr)}/request-payment-instructions`, {});
            showToast(resp.message || 'Payment instructions emailed!', 'success');
            await render();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });
      return;
    }

    // ── 5. Payment Status (Manual Payment Coordination + Proof Upload)
    if (activeTab === 'payments') {
      body.innerHTML = `
        <div class="card mb-2" style="background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent)">
          <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
            <div>
              <strong>Manual Payment Coordination</strong>
              <p class="text-sm text-muted" style="margin:0.2rem 0 0">Payments are coordinated directly via our customer-care desk (<strong>${escapeHtml(contact.customerCareEmail || 'support@speakerbooker.in')}</strong> • <strong>${escapeHtml(contact.customerCarePhone || '+91 98200 10001')}</strong>). Uploading proof submits it for manual review — bookings are confirmed only after Admin verification.</p>
            </div>
          </div>
        </div>
        ${payableBookings.length
          ? `<div style="display:flex;flex-direction:column;gap:0.9rem">
              ${payableBookings.map((b) => {
                const pr = b.paymentRequest;
                const canUpload = pr && !['CAPTURED', 'REFUNDED'].includes(pr.status);
                return `
                  <div class="card">
                    <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
                      <div>
                        <div class="flex-gap mb-1">
                          <strong>${escapeHtml(b.reference)}</strong>
                          ${statusBadge(pr ? pr.status : b.status)}
                        </div>
                        <h3 style="margin:0 0 0.2rem">${escapeHtml(b.eventName)}</h3>
                        <div class="text-sm text-muted">Amount Payable: <strong>${formatCurrency(pr?.amount || b.finalAmount, b.currency)}</strong>${pr?.transactionReference ? ` • Ref: <code>${escapeHtml(pr.transactionReference)}</code>` : ''}</div>
                        ${pr?.adminRemarks ? `<div class="text-sm mt-1"><strong>Admin Note:</strong> ${escapeHtml(pr.adminRemarks)}</div>` : ''}
                      </div>
                      <div class="flex-gap" style="flex-wrap:wrap">
                        <button type="button" class="btn btn-secondary btn-sm" data-send-instr="${escapeHtml(b.id)}">Request Payment Instructions</button>
                        ${canUpload ? `<button type="button" class="btn btn-primary btn-sm" data-upload-proof="${escapeHtml(pr.id)}" data-ref="${escapeHtml(b.reference)}">Upload Payment Proof</button>` : ''}
                        ${pr?.status === 'CAPTURED' ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger)" data-open-refund="${escapeHtml(b.id)}" data-amt="${escapeHtml(pr.amount)}">Request Refund</button>` : ''}
                      </div>
                    </div>
                  </div>`;
              }).join('')}
            </div>`
          : `<div class="card empty-state">No payment records yet. Accept a quotation first to request payment instructions.</div>`}
      `;

      body.querySelectorAll('[data-send-instr]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const resp = await api.post(`/api/bookings/${encodeURIComponent(btn.dataset.sendInstr)}/request-payment-instructions`, {});
            showToast(resp.message || 'Payment instructions emailed!', 'success');
            await render();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      body.querySelectorAll('[data-upload-proof]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const paymentId = btn.dataset.uploadProof;
          openModal({
            title: `Submit Payment Proof — ${btn.dataset.ref}`,
            bodyHtml: `
              <form id="proof-form">
                <div class="field"><label for="pf-ref">Transaction Reference / UTR / Cheque #</label><input id="pf-ref" class="input" maxlength="120" placeholder="Enter bank reference" /></div>
                <div class="form-row">
                  <div class="field"><label for="pf-method">Payment Method</label>
                    <select id="pf-method" class="select">
                      <option value="NEFT_RTGS_IMPS">NEFT / RTGS / IMPS</option>
                      <option value="UPI">UPI</option>
                      <option value="CHEQUE">Cheque</option>
                      <option value="OTHER">Other Agreed Channel</option>
                    </select>
                  </div>
                  <div class="field"><label for="pf-date">Payment Date</label><input id="pf-date" type="date" class="input" value="${new Date().toISOString().slice(0, 10)}" /></div>
                </div>
                <div class="field"><label for="pf-file">Receipt / Screenshot (PNG, JPEG, WebP or PDF, max 5 MB)</label><input id="pf-file" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" class="input" /></div>
                <div class="field"><label for="pf-note">Note (optional)</label><textarea id="pf-note" class="textarea" rows="2"></textarea></div>
                <p class="text-subtle text-sm">Uploading proof moves your payment to <strong>Under Verification</strong>. Only an authorized Admin can confirm payment receipt.</p>
                <button type="submit" class="btn btn-primary" id="proof-submit">Submit for Manual Verification</button>
              </form>
            `,
            onMount: (_r, close) => {
              document.getElementById('proof-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const sbtn = document.getElementById('proof-submit');
                sbtn.disabled = true;
                try {
                  const file = document.getElementById('pf-file').files[0];
                  const dataUrl = file ? await fileToDataUrl(file) : null;
                  const resp = await api.post(`/api/payments/${encodeURIComponent(paymentId)}/upload-proof`, {
                    transactionReference: document.getElementById('pf-ref').value.trim(),
                    paymentMethod: document.getElementById('pf-method').value,
                    paymentDate: document.getElementById('pf-date').value,
                    note: document.getElementById('pf-note').value.trim(),
                    fileName: file?.name || null,
                    dataUrl,
                  });
                  showToast(resp.message || 'Proof submitted!', 'success');
                  close();
                  await render();
                } catch (err) {
                  showToast(err.message, 'error');
                  sbtn.disabled = false;
                }
              });
            },
          });
        });
      });

      body.querySelectorAll('[data-open-refund]').forEach((btn) => {
        btn.addEventListener('click', () => openRefundModal(btn.dataset.openRefund, btn.dataset.amt));
      });
      return;
    }

    const openRefundModal = (preBookingId = '', maxAmt = '') => {
      const eligible = bookings.filter((b) => b.paymentRequest);
      openModal({
        title: 'Submit Refund Request',
        bodyHtml: eligible.length
          ? `<form id="rfnd-form">
              <div class="field"><label for="rf-bkg">Booking *</label>
                <select id="rf-bkg" class="select" required>
                  ${eligible.map((b) => `<option value="${escapeHtml(b.id)}" ${b.id === preBookingId ? 'selected' : ''}>${escapeHtml(b.reference)} — ${escapeHtml(b.eventName)} (${formatCurrency(b.paymentRequest.amount, b.currency)})</option>`).join('')}
                </select>
              </div>
              <div class="field"><label for="rf-amt">Requested Refund Amount (INR) *</label><input id="rf-amt" type="number" min="1" step="any" class="input" required value="${escapeHtml(maxAmt || eligible[0].paymentRequest.amount)}" /></div>
              <div class="field"><label for="rf-reason">Refund Reason *</label><input id="rf-reason" class="input" required maxlength="300" placeholder="e.g., Event postponed / speaker unavailable" /></div>
              <div class="field"><label for="rf-desc">Description</label><textarea id="rf-desc" class="textarea" rows="3" maxlength="1500"></textarea></div>
              <div class="field"><label for="rf-file">Supporting Attachment (optional, PNG/JPEG/WebP/PDF)</label><input id="rf-file" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" class="input" /></div>
              <button type="submit" class="btn btn-primary" id="rf-submit">Submit Refund Request</button>
            </form>`
          : `<p class="text-muted">No paid or invoiced bookings are eligible for a refund request.</p>`,
        onMount: (_r, close) => {
          document.getElementById('rfnd-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const sbtn = document.getElementById('rf-submit');
            sbtn.disabled = true;
            try {
              const file = document.getElementById('rf-file').files[0];
              const dataUrl = file ? await fileToDataUrl(file) : null;
              const resp = await api.post('/api/refunds/request', {
                bookingRequestId: document.getElementById('rf-bkg').value,
                requestedAmount: Number(document.getElementById('rf-amt').value),
                reason: document.getElementById('rf-reason').value.trim(),
                description: document.getElementById('rf-desc').value.trim(),
                fileName: file?.name || null,
                dataUrl,
              });
              showToast(resp.message || 'Refund request submitted.', 'success');
              close();
              activeTab = 'refunds';
              await render();
            } catch (err) {
              showToast(err.message, 'error');
              sbtn.disabled = false;
            }
          });
        },
      });
    };

    // ── 6. Refund Requests
    if (activeTab === 'refunds') {
      body.innerHTML = `
        <div class="flex-between mb-2">
          <p class="text-sm text-muted" style="margin:0">Refunds are reviewed and completed manually. Original payment records are always preserved.</p>
          <button type="button" class="btn btn-primary btn-sm" id="rf-new-btn">+ Request Refund</button>
        </div>
        ${refunds.length
          ? `<div style="display:flex;flex-direction:column;gap:0.9rem">
              ${refunds.map((r) => `
                <div class="card">
                  <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
                    <div>
                      <div class="flex-gap mb-1">
                        <strong>${escapeHtml(r.bookingReference)}</strong>
                        ${statusBadge(r.status)}
                      </div>
                      <div class="text-sm"><strong>Reason:</strong> ${escapeHtml(r.reason)}</div>
                      ${r.description ? `<div class="text-sm text-muted">${escapeHtml(r.description)}</div>` : ''}
                      ${r.refundTxnRef ? `<div class="text-sm mt-1">Refund Txn Ref: <code>${escapeHtml(r.refundTxnRef)}</code></div>` : ''}
                    </div>
                    <div style="text-align:right">
                      <div class="text-subtle text-sm">Requested: ${formatCurrency(r.requestedAmount, r.currency)}</div>
                      ${r.approvedAmount !== null ? `<strong>Approved: ${formatCurrency(r.approvedAmount, r.currency)}</strong>` : ''}
                    </div>
                  </div>
                </div>`).join('')}
            </div>`
          : `<div class="card empty-state">No refund requests submitted yet.</div>`}
      `;
      document.getElementById('rf-new-btn').addEventListener('click', () => openRefundModal());
      return;
    }

    // ── 7. Notifications
    if (activeTab === 'notifications') {
      body.innerHTML = `
        <div class="flex-between mb-2">
          <span class="text-sm text-muted">${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}</span>
          ${unreadCount ? `<button type="button" class="btn btn-secondary btn-sm" id="n-read-all">Mark all read</button>` : ''}
        </div>
        <div class="card" style="padding:0;overflow:hidden">
          ${notifications.length
            ? notifications.map((n) => `
              <div style="padding:0.9rem 1.15rem;border-bottom:1px solid var(--border);background:${n.readAt ? 'transparent' : 'var(--accent-soft)'}">
                <div class="flex-between">
                  <strong>${escapeHtml(n.title)}</strong>
                  <span class="text-subtle" style="font-size:0.74rem">${escapeHtml(formatTimeAgo(n.createdAt))}</span>
                </div>
                <div class="text-sm text-muted">${escapeHtml(n.body)}</div>
              </div>`).join('')
            : `<div class="empty-state">No notifications yet.</div>`}
        </div>
      `;
      document.getElementById('n-read-all')?.addEventListener('click', async () => {
        await api.put('/api/notifications/read-all', {});
        await refreshAuth();
        await render();
      });
      return;
    }

    // ── 8. Support & Contact
    if (activeTab === 'support') {
      body.innerHTML = `
        <div class="support-strip mb-2">
          <div class="support-item"><span>Customer Care Email</span><strong>${escapeHtml(contact.customerCareEmail || 'support@speakerbooker.in')}</strong></div>
          <div class="support-item"><span>Customer Care Phone</span><strong>${escapeHtml(contact.customerCarePhone || '+91 98200 10001')}</strong></div>
          <div class="support-item"><span>Hours</span><strong>${escapeHtml(contact.supportHours || 'Mon–Sat, 9:30 AM – 6:30 PM IST')}</strong></div>
        </div>
        <div class="split-layout-wide">
          <div class="card">
            <h3 style="margin:0 0 0.75rem">My Support Tickets</h3>
            ${tickets.length
              ? tickets.map((t) => `<div style="padding:0.75rem 0;border-bottom:1px solid var(--border)"><div class="flex-between"><strong>${escapeHtml(t.subject)}</strong>${statusBadge(t.status)}</div><p class="text-sm text-muted" style="margin:0.25rem 0 0">${escapeHtml(t.description)}</p></div>`).join('')
              : `<p class="text-sm text-subtle">No tickets opened yet.</p>`}
          </div>
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Open a Support Ticket</h3>
            <form id="tk-form">
              <div class="field"><label for="tk-sub">Subject *</label><input id="tk-sub" class="input" required maxlength="200" /></div>
              <div class="field"><label for="tk-desc">Message *</label><textarea id="tk-desc" class="textarea" rows="4" required maxlength="3000"></textarea></div>
              <button type="submit" class="btn btn-primary">Send Message</button>
            </form>
          </div>
        </div>
      `;
      document.getElementById('tk-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api.post('/api/tickets', {
            subject: document.getElementById('tk-sub').value.trim(),
            description: document.getElementById('tk-desc').value.trim(),
          });
          showToast('Support ticket submitted.', 'success');
          await render();
        } catch (err) { showToast(err.message, 'error'); }
      });
      return;
    }

    // ── Speaker-only Availability Calendar
    if (activeTab === 'availability' && hasSpeakerProfile) {
      body.innerHTML = `
        <div class="card">
          <h3 style="margin:0 0 0.65rem">My Availability Dates</h3>
          <form id="sp-av-form" class="flex-gap mb-2" style="flex-wrap:wrap">
            <input id="av-date" type="date" class="input" style="max-width:170px" required />
            <input id="av-start" type="time" class="input" style="max-width:130px" value="10:00" required />
            <input id="av-end" type="time" class="input" style="max-width:130px" value="17:00" required />
            <select id="av-status" class="select" style="max-width:160px"><option value="AVAILABLE">Available</option><option value="TENTATIVE">Tentative</option><option value="UNAVAILABLE">Unavailable</option></select>
            <button type="submit" class="btn btn-primary btn-sm">Add Slot</button>
          </form>
          ${mySlots.length
            ? mySlots.map((sl) => `<div class="flex-between" style="padding:0.55rem 0;border-bottom:1px solid var(--border)"><span><strong>${escapeHtml(formatDate(sl.date))}</strong> • ${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}</span><div class="flex-gap">${statusBadge(sl.status)}<button type="button" class="btn btn-ghost btn-sm" data-del-slot="${escapeHtml(sl.id)}">Remove</button></div></div>`).join('')
            : `<p class="text-sm text-subtle">No dates added yet.</p>`}
        </div>
      `;
      document.getElementById('sp-av-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api.post('/api/availability', {
            speakerId: user.speaker.id,
            date: document.getElementById('av-date').value,
            startTime: document.getElementById('av-start').value,
            endTime: document.getElementById('av-end').value,
            status: document.getElementById('av-status').value,
          });
          showToast('Availability slot saved.', 'success');
          await render();
        } catch (err) { showToast(err.message, 'error'); }
      });
      body.querySelectorAll('[data-del-slot]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api.del(`/api/availability/${encodeURIComponent(btn.dataset.delSlot)}`);
            await render();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    }
  };

  await render();
}
