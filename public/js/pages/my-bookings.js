import { api } from '../api.js';
import { mountPhoneInput } from '../phone.js';
import {
  escapeHtml,
  formatCurrency,
  formatDate,
  icons,
  openModal,
  renderMiniProgress,
  showToast,
  statusBadge,
} from '../ui.js';

export async function renderMyBookings(container, { user, query, navigate, refreshAuth, toggleTheme }) {
  if (!user) {
    navigate('/auth/login');
    return;
  }

  const reqTab = query?.get('tab') || 'bookings';
  const isSpeaker = user.roles.includes('SPEAKER') && !user.roles.includes('SUPER_ADMIN');
  const hasSpeakerProfile = Boolean(isSpeaker && user.speaker);
  const allowedTabs = hasSpeakerProfile
    ? ['bookings', 'availability', 'payments', 'support', 'profile']
    : ['bookings', 'support', 'profile'];
  let activeTab = allowedTabs.includes(reqTab) ? reqTab : 'bookings';

  const todayIso = new Date().toISOString().slice(0, 10);
  const initBase = new Date(`${todayIso}T00:00:00Z`);
  let spCalYear = initBase.getUTCFullYear();
  let spCalMonth = initBase.getUTCMonth();
  let spSelectedDate = todayIso;

  const render = async () => {
    container.innerHTML = `<div class="container page-loading">Loading your portal…</div>`;
    const reqs = [
      api.get('/api/bookings?limit=50'),
      api.get('/api/tickets'),
    ];
    if (hasSpeakerProfile) {
      reqs.push(api.get(`/api/availability?speakerId=${encodeURIComponent(user.speaker.id)}`));
      reqs.push(api.get('/api/admin-availability'));
      reqs.push(api.get('/api/speakers/me/payment-settings'));
    }
    const [bookingsRes, ticketsRes, availRes, adminAvailRes, paySettingsRes] = await Promise.all(reqs);

    const bookings = bookingsRes.bookings || [];
    const tickets = ticketsRes.tickets || [];
    const mySlots = availRes?.availability || [];
    const adminSlots = adminAvailRes?.availability || [];
    const paySettings = paySettingsRes?.settings || null;
    const myPenalties = paySettingsRes?.penalties || [];

    container.innerHTML = `
      <div class="container reveal">
        <div class="page-header">
          <div>
            <h1>My <span>${isSpeaker ? 'Speaker Portal' : 'Dashboard'}</span></h1>
            <p>${isSpeaker ? 'Manage your public availability calendar, respond to speaking offers, and update your profile.' : 'Track requests, respond to invitations, pay securely, download invoices, or manage account security.'}</p>
          </div>
          <div class="flex-gap">
            ${hasSpeakerProfile ? `<a href="/speakers/${encodeURIComponent(user.speaker.slug || user.speaker.id)}" class="btn btn-secondary btn-sm" data-link>Public Calendar →</a>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" id="mb-ticket-btn">Support Ticket</button>
            ${!isSpeaker ? `<a href="/request" class="btn btn-primary btn-sm" data-link>+ New Request</a>` : ''}
          </div>
        </div>

        <div class="tabs" id="mb-tabs">
          <button type="button" class="tab-btn ${activeTab === 'bookings' ? 'active' : ''}" data-tab="bookings">${isSpeaker ? 'Offers & Bookings' : 'My Bookings'} (${bookings.length})</button>
          ${hasSpeakerProfile ? `<button type="button" class="tab-btn ${activeTab === 'availability' ? 'active' : ''}" data-tab="availability">Availability Calendar (${mySlots.length})</button>` : ''}
          ${hasSpeakerProfile ? `<button type="button" class="tab-btn ${activeTab === 'payments' ? 'active' : ''}" data-tab="payments">Payment &amp; Rates${myPenalties.length ? ` (${myPenalties.length})` : ''}</button>` : ''}
          <button type="button" class="tab-btn ${activeTab === 'support' ? 'active' : ''}" data-tab="support">Support Tickets (${tickets.length})</button>
          <button type="button" class="tab-btn ${activeTab === 'profile' ? 'active' : ''}" data-tab="profile">Profile &amp; Security</button>
        </div>

        <div id="mb-body"></div>
      </div>
    `;

    document.getElementById('mb-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      activeTab = btn.dataset.tab;
      const nextUrl = activeTab === 'bookings' ? '/my-bookings' : `/my-bookings?tab=${encodeURIComponent(activeTab)}`;
      window.history.replaceState({}, '', nextUrl);
      render();
    });

    const body = document.getElementById('mb-body');

    if (activeTab === 'bookings') {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:1rem">
          ${
            bookings.length
              ? bookings
                  .map((b) => {
                    const needsPayment = ['PAYMENT_REQUESTED', 'PAYMENT_PENDING'].includes(b.status) && b.paymentRequest;
                    const awaitingUtrVerify = b.status === 'PAYMENT_VERIFICATION' && b.paymentRequest;
                    const canRespondSpeaker = isSpeaker && b.selectedSpeakerId === user.speaker?.id && b.allocationStatus === 'PROPOSED';
                    const canSpeakerCancelApproved = isSpeaker && b.selectedSpeakerId === user.speaker?.id && b.allocationStatus === 'CONFIRMED' && !['BOOKING_COMPLETED', 'BOOKING_CANCELLED', 'REJECTED', 'REFUNDED'].includes(b.status);
                    const canCancelOrRefund = !isSpeaker && !['REJECTED', 'REFUNDED', 'REFUND_REQUESTED', 'BOOKING_CANCELLED'].includes(b.status);
                    const canWriteReview = !isSpeaker && b.customerId === user.id && ['BOOKING_CONFIRMED', 'BOOKING_COMPLETED'].includes(b.status) && b.selectedSpeakerId && !b.hasReviewed;
                    const prAwaitingUtr = awaitingUtrVerify && b.paymentRequest.status === 'AUTHENTICATED' && !b.paymentRequest.utrReference;
                    return `
              <div class="card">
                <div class="flex-between">
                  <div>
                    <div class="flex-gap mb-1">
                      <strong>${escapeHtml(b.reference)}</strong>
                      ${statusBadge(b.status)}
                      ${b.allocationStatus ? `<span class="badge badge-neutral">Allocation: ${escapeHtml(b.allocationStatus)}</span>` : ''}
                    </div>
                    <h3 style="margin:0 0 0.2rem">${escapeHtml(b.eventName)}</h3>
                    <div class="text-sm text-muted">${escapeHtml(formatDate(b.eventDate))} • ${escapeHtml(b.venueCity || 'TBD')} • ${escapeHtml(b.eventMode || 'offline')} • ${escapeHtml(b.format)}</div>
                  </div>
                  <div class="text-right">
                    <div class="text-subtle" style="font-size:0.75rem">${b.finalAmount ? 'Final Quote' : 'Target Budget'}</div>
                    <strong style="font-size:1.15rem">${formatCurrency(b.finalAmount || b.budgetAmount, b.currency)}</strong>
                  </div>
                </div>
                ${renderMiniProgress(b.status)}
                <div class="flex-between mt-2" style="padding-top:0.75rem;border-top:1px solid var(--border)">
                  <div class="text-sm text-muted">
                    ${b.selectedSpeaker ? `Allocated Speaker: <strong>${escapeHtml(b.selectedSpeaker.displayName)}</strong>` : b.preferredSpeaker ? `Preferred: ${escapeHtml(b.preferredSpeaker.displayName)} (awaiting admin allocation)` : 'Awaiting curator match'}
                    ${prAwaitingUtr ? ` • <span class="badge badge-success">Payment received — Submit 12-digit UTR</span>` : awaitingUtrVerify && b.paymentRequest?.utrReference ? ` • <span class="badge badge-warning">UTR ${escapeHtml(b.paymentRequest.utrReference)} under verification</span>` : ''}
                  </div>
                  <div class="flex-gap">
                    ${canRespondSpeaker ? `<button type="button" class="btn btn-success btn-sm" data-alloc-decision="CONFIRMED" data-id="${escapeHtml(b.id)}">Accept</button><button type="button" class="btn btn-danger btn-sm" data-alloc-decision="DECLINED" data-id="${escapeHtml(b.id)}">Decline</button>` : ''}
                    ${canSpeakerCancelApproved ? `<button type="button" class="btn btn-danger btn-sm" data-sp-cancel="${escapeHtml(b.id)}" data-ref="${escapeHtml(b.reference)}" data-fee="${escapeHtml(b.agreedAmount || b.finalAmount || paySettings?.hourlyRate || 0)}">Cancel (10% Fine)</button>` : ''}
                    ${needsPayment && !isSpeaker ? `<button type="button" class="btn btn-primary btn-sm" data-pay="${escapeHtml(b.id)}">Pay ${formatCurrency(b.paymentRequest.amount, b.currency)}</button>` : ''}
                    ${awaitingUtrVerify && !isSpeaker ? `<button type="button" class="btn ${prAwaitingUtr ? 'btn-primary' : 'btn-secondary'} btn-sm" data-pay="${escapeHtml(b.id)}">${prAwaitingUtr ? 'Submit UTR' : 'View QR / Update UTR'}</button>` : ''}
                    ${b.invoice ? `<a href="/invoices/${escapeHtml(b.invoice.number)}" class="btn btn-secondary btn-sm" data-link>Invoice</a>` : ''}
                    ${canWriteReview ? `<button type="button" class="btn btn-primary btn-sm" data-review-booking="${escapeHtml(b.id)}" data-sp-name="${escapeHtml(b.selectedSpeaker?.displayName || 'Speaker')}">Write Review</button>` : ''}
                    ${!isSpeaker && b.hasReviewed ? `<span class="badge badge-success">Reviewed</span>` : ''}
                    ${canCancelOrRefund ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger)" data-req-refund="${escapeHtml(b.id)}" data-ref="${escapeHtml(b.reference)}" data-paid-amt="${['PAYMENT_VERIFIED', 'BOOKING_CONFIRMED', 'BOOKING_COMPLETED'].includes(b.status) || b.paymentRequest?.status === 'CAPTURED' ? escapeHtml(b.paymentRequest?.amount || b.finalAmount || 0) : '0'}">Cancel / Refund</button>` : ''}
                    <button type="button" class="btn btn-ghost btn-sm" data-detail="${escapeHtml(b.id)}">Details</button>
                  </div>
                </div>
              </div>
            `;
                  })
                  .join('')
              : `<div class="card empty-state">No booking requests yet. <a href="/speakers" class="btn-link" data-link>Explore speakers</a>.</div>`
          }
        </div>
      `;

      body.querySelectorAll('[data-detail]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = await api.get(`/api/bookings/${encodeURIComponent(btn.dataset.detail)}`);
          const b = res.booking;
          openModal({
            title: `${b.reference} — ${b.eventName}`,
            bodyHtml: `
              <div class="modal-section">
                <div class="flex-gap mb-1">${statusBadge(b.status)}</div>
                <div class="kv-grid mt-1">
                  <div class="kv-item"><span>Date</span><strong>${escapeHtml(formatDate(b.eventDate))}</strong></div>
                  <div class="kv-item"><span>City / Mode</span><strong>${escapeHtml(b.venueCity || 'TBD')} (${escapeHtml(b.eventMode || 'offline')})</strong></div>
                  <div class="kv-item"><span>Speaker</span><strong>${escapeHtml(b.selectedSpeaker?.displayName || 'Pending curation')}</strong></div>
                  <div class="kv-item"><span>Quote</span><strong>${formatCurrency(b.finalAmount || b.budgetAmount)}</strong></div>
                </div>
                ${b.adminReviewNote ? `<div class="alert alert-info mt-2"><strong>Curator Note:</strong> ${escapeHtml(b.adminReviewNote)}</div>` : ''}
              </div>
              <div class="modal-section">
                <h4 style="margin:0 0 0.6rem">Audit Timeline</h4>
                ${(b.statusHistory || []).map((h) => `<div style="padding:0.45rem 0;border-bottom:1px solid var(--border);font-size:0.84rem"><div class="flex-between"><strong>${escapeHtml(h.toStatus.replace(/_/g, ' '))}</strong><span class="text-subtle">${escapeHtml(formatDate(h.createdAt))}</span></div><div class="text-muted">${escapeHtml(h.reason || '')} (${escapeHtml(h.actorRole)})</div></div>`).join('')}
              </div>
            `,
          });
        });
      });

      const loadRazorpaySdk = () =>
        new Promise((resolve, reject) => {
          if (window.Razorpay) {
            resolve(window.Razorpay);
            return;
          }
          const script = document.createElement('script');
          script.src = 'https://checkout.razorpay.com/v1/checkout.js';
          script.async = true;
          script.onload = () => (window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Razorpay Checkout failed to initialize')));
          script.onerror = () => reject(new Error('Could not load Razorpay Checkout. Check your connection or use UPI QR below.'));
          document.head.appendChild(script);
        });

      body.querySelectorAll('[data-pay]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const bookingId = btn.dataset.pay;
          let orderRes;
          try {
            orderRes = await api.post('/api/payments/order', { bookingRequestId: bookingId });
          } catch (err) {
            showToast(err.message || 'Unable to initialize payment order', 'error');
            return;
          }
          const order = orderRes.order;
          openModal({
            title: `${order.isSandbox ? 'Scan QR & Complete Payment' : 'Secure Payment'} — ${order.invoiceNumber}`,
            bodyHtml: `
              <div class="kv-grid mb-2">
                <div class="kv-item"><span>Amount Due</span><strong style="color:var(--accent);font-size:1.15rem">${formatCurrency(order.amountRupees, order.currency)}</strong></div>
                <div class="kv-item"><span>Invoice</span><strong>${escapeHtml(order.invoiceNumber)}</strong></div>
                <div class="kv-item"><span>Order ID</span><strong style="font-size:0.8rem">${escapeHtml(order.id)}</strong></div>
              </div>

              <div id="rzp-realtime-banner" class="alert alert-success mb-2 ${order.paymentReceived ? '' : 'hidden'}" style="border-width:2px">
                <div style="font-weight:700;font-size:0.95rem;margin-bottom:0.2rem">&#10003; Payment Completed in Real-Time!</div>
                <div class="text-sm" id="rzp-realtime-detail">
                  ${order.razorpayPaymentId ? `Payment ID: <code>${escapeHtml(order.razorpayPaymentId)}</code> received on Razorpay. ` : 'Your payment has been received. '}
                  Please submit your <strong>12-digit UPI UTR / RRN number</strong> below so our Admin can verify it against Razorpay and confirm your booking.
                </div>
              </div>

              ${
                !order.isSandbox
                  ? `<div class="card mb-2 ${order.paymentReceived ? 'hidden' : ''}" id="rzp-pay-card" style="padding:1rem">
                      <div class="flex-between mb-1">
                        <strong style="font-size:0.94rem">Pay via Razorpay (UPI, Cards, Net Banking)</strong>
                      </div>
                      <p class="text-subtle text-sm" style="margin:0 0 0.75rem">Encrypted checkout verified server-side via HMAC-SHA256 signature &amp; webhook before Admin confirmation.</p>
                      <button type="button" class="btn btn-primary" style="width:100%" id="rzp-live-btn">Pay ${formatCurrency(order.amountRupees, order.currency)} with Razorpay</button>
                    </div>`
                  : ''
              }

              <div class="card mb-2 ${order.paymentReceived ? 'hidden' : ''}" id="rzp-qr-card" style="text-align:center;padding:1.15rem;background:#fff;color:#0f172a;border:1px solid var(--border)">
                <img src="${escapeHtml(order.qrUrl || '/images/payment-qr.jpg')}" alt="BHIM UPI Razorpay QR — DAYANAND GUPTA Speaker Booker" style="max-width:240px;width:100%;height:auto;border-radius:12px;margin:0 auto;display:block" />
                <div style="font-weight:700;margin-top:0.65rem;font-size:0.95rem">DAYANAND GUPTA — Speaker Booker</div>
                <div style="font-size:0.78rem;color:#475569">Scan with Google Pay, PhonePe, Paytm, or any BHIM UPI app</div>
              </div>

              <div class="alert alert-warning text-sm mb-2">
                <strong>Policy Note:</strong> After payment verification, our Admin issues final booking confirmation and invoice. Cancelling after payment carries a <strong>10% cancellation fee deduction</strong> (90% refundable).
              </div>

              <form id="utr-submit-form" class="modal-section" style="padding-top:0">
                <label for="utr-input" id="utr-form-label" style="font-weight:600;font-size:0.86rem;display:block;margin-bottom:0.35rem">${order.paymentReceived ? 'Step 2 — Submit Your 12-Digit UPI UTR / RRN Number' : 'Already paid via QR? Submit 12-Digit UPI UTR / RRN Number'}</label>
                <div class="flex-gap">
                  <input id="utr-input" class="input" type="text" inputmode="numeric" pattern="\\d{12}" minlength="12" maxlength="12" required placeholder="Exactly 12 digits (e.g. 412345678901)" value="${escapeHtml(order.utrReference || '')}" style="flex:1" />
                  <button type="submit" class="btn btn-primary btn-sm" id="utr-submit-btn">Submit UTR</button>
                </div>
                ${order.utrReference ? `<div class="text-subtle text-sm mt-1">Submitted UTR: <code>${escapeHtml(order.utrReference)}</code> (awaiting Admin verification)</div>` : ''}
              </form>

              ${
                order.isSandbox
                  ? `<div class="modal-section" style="padding-bottom:0">
                      <div class="text-subtle text-sm mb-1">Local dev / sandbox testing:</div>
                      <button type="button" class="btn btn-secondary" style="width:100%" id="sim-pay-btn">Simulate HMAC-Verified Payment (${formatCurrency(order.amountRupees, order.currency)})</button>
                    </div>`
                  : ''
              }
            `,
            onMount: (root, close) => {
              let pollTimer = null;
              const stopPolling = () => {
                if (pollTimer) {
                  clearInterval(pollTimer);
                  pollTimer = null;
                }
              };

              const revealPaymentDoneAskUtr = (payId, methodLabel) => {
                const banner = root.querySelector('#rzp-realtime-banner');
                const detail = root.querySelector('#rzp-realtime-detail');
                const payCard = root.querySelector('#rzp-pay-card');
                const qrCard = root.querySelector('#rzp-qr-card');
                const utrLabel = root.querySelector('#utr-form-label');
                const utrField = root.querySelector('#utr-input');
                if (banner) banner.classList.remove('hidden');
                if (detail) {
                  const meta = [
                    payId ? `Payment ID: <code>${escapeHtml(payId)}</code>` : '',
                    methodLabel ? `Method: <strong>${escapeHtml(String(methodLabel).toUpperCase())}</strong>` : '',
                  ].filter(Boolean).join(' • ');
                  detail.innerHTML = `${meta ? `${meta} received in real-time. ` : 'Payment received in real-time. '}Now enter your <strong>12-digit UPI UTR / RRN number</strong> below so our Admin can match it against Razorpay and confirm your booking.`;
                }
                payCard?.classList.add('hidden');
                qrCard?.classList.add('hidden');
                if (utrLabel) utrLabel.textContent = 'Step 2 — Submit Your 12-Digit UPI UTR / RRN Number';
                utrField?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                utrField?.focus();
              };

              // Live real-time polling while payment modal is open (detects UPI QR & checkout completions automatically)
              if (!order.paymentReceived && !order.isSandbox) {
                pollTimer = setInterval(async () => {
                  if (!document.getElementById('utr-submit-form')) {
                    stopPolling();
                    return;
                  }
                  try {
                    const live = await api.get(`/api/payments/${encodeURIComponent(bookingId)}/live-status`);
                    if (live?.paymentReceived && live.paymentStatus !== 'CAPTURED') {
                      stopPolling();
                      revealPaymentDoneAskUtr(live.razorpayPaymentId, live.livePayment?.method);
                      showToast('Payment detected in real-time! Please submit your 12-digit UTR below.', 'success');
                    } else if (live?.paymentStatus === 'CAPTURED') {
                      stopPolling();
                      close();
                      showToast('Payment verified and captured!', 'success');
                      await refreshAuth();
                      render();
                    }
                  } catch {
                    // Ignore transient polling blips
                  }
                }, 4000);
              }

              document.getElementById('rzp-live-btn')?.addEventListener('click', async (ev) => {
                const payBtn = ev.currentTarget;
                payBtn.disabled = true;
                payBtn.textContent = 'Opening Razorpay…';
                try {
                  const Razorpay = await loadRazorpaySdk();
                  const rzp = new Razorpay({
                    key: order.keyId,
                    amount: order.amount,
                    currency: order.currency || 'INR',
                    name: 'Speaker Booker',
                    description: `${order.eventName || 'Speaker Booking'} (${order.invoiceNumber})`,
                    order_id: order.id,
                    prefill: order.prefill || {},
                    notes: { bookingRequestId: bookingId, invoiceNumber: order.invoiceNumber },
                    theme: { color: document.documentElement.getAttribute('data-theme') === 'dark' ? '#f97316' : '#ca9a00' },
                    modal: {
                      ondismiss: () => {
                        payBtn.disabled = false;
                        payBtn.textContent = `Pay ${formatCurrency(order.amountRupees, order.currency)} with Razorpay`;
                      },
                    },
                    handler: async (resp) => {
                      payBtn.textContent = 'Confirming receipt…';
                      try {
                        const vr = await api.post('/api/payments/verify', {
                          razorpayOrderId: resp.razorpay_order_id,
                          razorpayPaymentId: resp.razorpay_payment_id,
                          razorpaySignature: resp.razorpay_signature,
                          awaitUtrVerification: true,
                        });
                        stopPolling();
                        revealPaymentDoneAskUtr(vr.razorpayPaymentId || resp.razorpay_payment_id, vr.razorpayPayment?.method);
                        showToast('Payment received! Now submit your 12-digit UTR number.', 'success');
                      } catch (verifyErr) {
                        showToast(verifyErr.message || 'Payment verification failed', 'error');
                        payBtn.disabled = false;
                        payBtn.textContent = `Pay ${formatCurrency(order.amountRupees, order.currency)} with Razorpay`;
                      }
                    },
                  });
                  rzp.on('payment.failed', (failEv) => {
                    const desc = failEv?.error?.description || 'Payment failed or was declined.';
                    showToast(desc, 'error');
                    payBtn.disabled = false;
                    payBtn.textContent = `Pay ${formatCurrency(order.amountRupees, order.currency)} with Razorpay`;
                  });
                  rzp.open();
                } catch (sdkErr) {
                  showToast(sdkErr.message || 'Unable to launch Razorpay Checkout', 'error');
                  payBtn.disabled = false;
                  payBtn.textContent = `Pay ${formatCurrency(order.amountRupees, order.currency)} with Razorpay`;
                }
              });

              const utrInput = document.getElementById('utr-input');
              utrInput?.addEventListener('input', () => {
                utrInput.value = utrInput.value.replace(/\D/g, '').slice(0, 12);
              });
              document.getElementById('utr-submit-form')?.addEventListener('submit', async (ev) => {
                ev.preventDefault();
                const utrVal = (utrInput?.value || '').trim();
                if (!/^\d{12}$/.test(utrVal)) {
                  showToast('UTR number must be exactly 12 numeric digits.', 'error');
                  utrInput?.focus();
                  return;
                }
                const submitBtn = document.getElementById('utr-submit-btn');
                submitBtn.disabled = true;
                try {
                  const res = await api.post(`/api/payments/${encodeURIComponent(bookingId)}/submit-utr`, {
                    utrReference: utrVal,
                  });
                  stopPolling();
                  close();
                  showToast(res.message || 'UTR submitted for Admin verification!', 'success');
                  await refreshAuth();
                  render();
                } catch (err) {
                  showToast(err.message, 'error');
                  submitBtn.disabled = false;
                }
              });

              document.getElementById('sim-pay-btn')?.addEventListener('click', async (ev) => {
                ev.currentTarget.disabled = true;
                try {
                  await api.post('/api/payments/sandbox-simulate', { bookingRequestId: bookingId });
                  close();
                  showToast('Payment verified server-side! Awaiting final Admin confirmation.', 'success');
                  await refreshAuth();
                  render();
                } catch (err) {
                  showToast(err.message, 'error');
                  ev.currentTarget.disabled = false;
                }
              });
            },
          });
        });
      });

      body.querySelectorAll('[data-review-booking]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const bkId = btn.dataset.reviewBooking;
          const spName = btn.dataset.spName;
          openModal({
            title: `Review ${spName}`,
            bodyHtml: `
              <form id="rev-form">
                <p class="text-sm text-muted" style="margin-top:0">Only customers with a successful confirmed/completed booking can submit a review. Reviews appear publicly once approved by Admin.</p>
                <div class="field">
                  <label for="rev-rating">Rating *</label>
                  <select id="rev-rating" class="select" required>
                    <option value="5">★★★★★ (5 / 5)</option>
                    <option value="4">★★★★☆ (4 / 5)</option>
                    <option value="3">★★★☆☆ (3 / 5)</option>
                    <option value="2">★★☆☆☆ (2 / 5)</option>
                    <option value="1">★☆☆☆☆ (1 / 5)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="rev-body">Your Review (min 10 chars) *</label>
                  <textarea id="rev-body" class="textarea" rows="4" minlength="10" maxlength="1500" required placeholder="Share how the session went for your audience…"></textarea>
                </div>
                <button type="submit" class="btn btn-primary" style="width:100%">Submit Verified Review</button>
              </form>
            `,
            onMount: (_root, close) => {
              document.getElementById('rev-form').addEventListener('submit', async (ev) => {
                ev.preventDefault();
                try {
                  await api.post('/api/testimonials', {
                    bookingRequestId: bkId,
                    rating: Number(document.getElementById('rev-rating').value),
                    body: document.getElementById('rev-body').value.trim(),
                  });
                  close();
                  showToast('Review submitted for Admin publication!', 'success');
                  render();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              });
            },
          });
        });
      });

      body.querySelectorAll('[data-req-refund]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const paidAmount = Number(btn.dataset.paidAmt || 0);
          const fee = paidAmount > 0 ? Math.round(paidAmount * 0.10) : 0;
          const netRefund = paidAmount > 0 ? Math.max(0, paidAmount - fee) : 0;
          openModal({
            title: `Cancel / Refund Request — ${btn.dataset.ref}`,
            bodyHtml: `
              <form id="rr-form">
                ${
                  paidAmount > 0
                    ? `<div class="alert alert-warning text-sm mb-2">
                        <strong>10% Post-Payment Cancellation Fee Applies:</strong><br/>
                        <div class="flex-between mt-1"><span>Paid Amount</span><strong>${formatCurrency(paidAmount)}</strong></div>
                        <div class="flex-between"><span>10% Cancellation Deduction</span><strong style="color:var(--danger)">− ${formatCurrency(fee)}</strong></div>
                        <div class="flex-between" style="border-top:1px solid var(--border);margin-top:0.35rem;padding-top:0.35rem"><span>Estimated Refund (90%)</span><strong style="color:var(--success)">${formatCurrency(netRefund)}</strong></div>
                      </div>`
                    : `<p class="text-sm text-muted">No payment has been captured yet, so cancellation carries no fee.</p>`
                }
                <p class="text-sm text-muted">Admin reviews all cancellation and refund requests per our <a href="/legal/refunds" class="btn-link" data-link>Cancellation &amp; Refund Policy</a>.</p>
                <div class="field"><label>Reason *</label><textarea id="rr-reason" class="textarea" required minlength="5" placeholder="Explain why you are cancelling or requesting a refund…"></textarea></div>
                <button type="submit" class="btn btn-danger" style="width:100%">${paidAmount > 0 ? `Request Refund (${formatCurrency(netRefund)})` : 'Cancel Booking'}</button>
              </form>
            `,
            onMount: (_root, close) => {
              document.getElementById('rr-form').addEventListener('submit', async (ev) => {
                ev.preventDefault();
                try {
                  const res = await api.post(`/api/bookings/${encodeURIComponent(btn.dataset.reqRefund)}/request-refund`, {
                    reason: document.getElementById('rr-reason').value.trim(),
                  });
                  close();
                  const bd = res.refundBreakdown;
                  showToast(
                    bd?.isPaid
                      ? `Refund requested: ${formatCurrency(bd.refundableAmount)} net (10% fee ${formatCurrency(bd.cancellationFee)} deducted)`
                      : 'Cancellation request submitted',
                    'success'
                  );
                  render();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              });
            },
          });
        });
      });

      body.querySelectorAll('[data-alloc-decision]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api.post(`/api/bookings/${encodeURIComponent(btn.dataset.id)}/respond-allocation`, { decision: btn.dataset.allocDecision });
            showToast(`Allocation ${btn.dataset.allocDecision.toLowerCase()}`, 'success');
            render();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-sp-cancel]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const baseFee = Number(btn.dataset.fee || 0);
          const fine = baseFee > 0 ? Math.round(baseFee * 0.10) : 0;
          openModal({
            title: `Cancel Approved Appointment — ${btn.dataset.ref}`,
            bodyHtml: `
              <form id="sp-cancel-form">
                <div class="alert alert-danger text-sm mb-2">
                  <strong>10% Speaker Cancellation Fine Applies:</strong><br/>
                  Cancelling an appointment after approval incurs a <strong>10% fine</strong> of the amount you agreed/willing to charge.
                  ${
                    baseFee > 0
                      ? `<div class="flex-between mt-1"><span>Agreed / Charge Amount</span><strong>${formatCurrency(baseFee)}</strong></div>
                         <div class="flex-between"><span>10% Penalty Fine</span><strong>${formatCurrency(fine)}</strong></div>`
                      : ''
                  }
                </div>
                <div class="field"><label>Reason for Cancellation *</label><textarea id="sp-cancel-note" class="textarea" required minlength="5" placeholder="Explain why you need to cancel this approved appointment…"></textarea></div>
                <button type="submit" class="btn btn-danger" style="width:100%">Confirm Cancellation${fine > 0 ? ` (Fine: ${formatCurrency(fine)})` : ''}</button>
              </form>
            `,
            onMount: (_root, close) => {
              document.getElementById('sp-cancel-form').addEventListener('submit', async (ev) => {
                ev.preventDefault();
                try {
                  const res = await api.post(`/api/bookings/${encodeURIComponent(btn.dataset.spCancel)}/respond-allocation`, {
                    decision: 'CANCELLED',
                    note: document.getElementById('sp-cancel-note').value.trim(),
                  });
                  close();
                  showToast(
                    res.penalty
                      ? `Appointment cancelled. 10% fine of ${formatCurrency(res.penalty.penaltyAmount)} recorded.`
                      : 'Appointment cancelled.',
                    'info'
                  );
                  render();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              });
            },
          });
        });
      });
    }

    if (activeTab === 'availability' && hasSpeakerProfile) {
      const slotsByDate = {};
      mySlots.forEach((sl) => {
        if (!slotsByDate[sl.date]) slotsByDate[sl.date] = [];
        slotsByDate[sl.date].push(sl);
      });
      const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

      const statusPriorityClass = (daySlots) => {
        if (!daySlots?.length) return 'interactive';
        if (daySlots.some((x) => x.status === 'CONFIRMED')) return 'confirmed';
        if (daySlots.some((x) => x.status === 'AVAILABLE')) return 'available';
        if (daySlots.some((x) => x.status === 'TENTATIVE')) return 'tentative';
        return 'unavailable';
      };

      const paintCalendarTab = () => {
        const firstDow = new Date(Date.UTC(spCalYear, spCalMonth, 1)).getUTCDay();
        const daysInMonth = new Date(Date.UTC(spCalYear, spCalMonth + 1, 0)).getUTCDate();
        const cells = DOW.map((d) => `<div class="cal-dow">${d}</div>`);
        for (let i = 0; i < firstDow; i += 1) cells.push(`<div class="cal-day empty"></div>`);
        for (let day = 1; day <= daysInMonth; day += 1) {
          const iso = `${spCalYear}-${String(spCalMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const isPast = iso < todayIso;
          const daySlots = slotsByDate[iso] || [];
          const cls = statusPriorityClass(daySlots);
          const sel = iso === spSelectedDate;
          if (isPast && !daySlots.length) {
            cells.push(`<div class="cal-day past">${day}</div>`);
          } else {
            const tip = daySlots.length ? daySlots.map((x) => `${x.status} ${x.startTime}-${x.endTime}`).join(', ') : 'Click to set availability';
            cells.push(`<button type="button" class="cal-day ${cls} ${sel ? 'selected' : ''}" data-sp-date="${iso}" title="${escapeHtml(tip)}">${day}</button>`);
          }
        }

        const selectedSlots = slotsByDate[spSelectedDate] || [];

        body.innerHTML = `
          <div class="alert alert-info text-sm mb-2">
            <strong>Public Visibility:</strong> Dates marked <strong>Available</strong> or <strong>Tentative</strong> are immediately visible to every customer and visitor on your <a href="/speakers/${encodeURIComponent(user.speaker.slug || user.speaker.id)}" class="btn-link" data-link>public speaker profile calendar</a>. Private notes stay strictly between you and the Admin. Confirmed engagements are locked by Admin.
          </div>

          <div class="grid-2" style="align-items:start">
            <div class="card">
              <div class="calendar-header">
                <button type="button" class="icon-btn" style="width:32px;height:32px" id="sp-cal-prev" aria-label="Previous month">‹</button>
                <strong>${MONTH_NAMES[spCalMonth]} ${spCalYear}</strong>
                <button type="button" class="icon-btn" style="width:32px;height:32px" id="sp-cal-next" aria-label="Next month">›</button>
              </div>
              <div class="calendar-grid">${cells.join('')}</div>
              <div class="cal-legend">
                <span class="cal-legend-item"><span class="cal-legend-dot" style="background:var(--success)"></span>Available (Public)</span>
                <span class="cal-legend-item"><span class="cal-legend-dot" style="background:var(--warning)"></span>Tentative (Public)</span>
                <span class="cal-legend-item"><span class="cal-legend-dot" style="background:var(--danger)"></span>Unavailable</span>
                <span class="cal-legend-item"><span class="cal-legend-dot" style="background:#7c3aed"></span>Confirmed (Locked)</span>
              </div>
            </div>

            <div class="card">
              <h3 style="margin:0 0 0.25rem">${escapeHtml(formatDate(spSelectedDate))}</h3>
              <p class="text-subtle text-sm" style="margin:0 0 1rem">Add or update your availability window for this date.</p>

              <form id="sp-avail-form">
                <div class="field">
                  <label for="sp-av-status">Availability Status *</label>
                  <select id="sp-av-status" class="select">
                    <option value="AVAILABLE">Available (visible to all customers)</option>
                    <option value="TENTATIVE">Tentative (visible — confirm with Admin)</option>
                    <option value="UNAVAILABLE">Unavailable (blocked / hidden publicly)</option>
                  </select>
                </div>
                <div class="form-row">
                  <div class="field"><label for="sp-av-start">Start Time *</label><input id="sp-av-start" type="time" class="input" value="09:30" required /></div>
                  <div class="field"><label for="sp-av-end">End Time *</label><input id="sp-av-end" type="time" class="input" value="17:00" required /></div>
                </div>
                <div class="field">
                  <label for="sp-av-note">Private Note for Admin (never shown publicly)</label>
                  <input id="sp-av-note" class="input" maxlength="500" placeholder="e.g., Prefer virtual after 3 PM" />
                </div>
                <button type="submit" class="btn btn-primary" style="width:100%" id="sp-av-save">Save to Availability Calendar</button>
              </form>

              <div class="mt-2" style="padding-top:1rem;border-top:1px solid var(--border)">
                <h4 style="margin:0 0 0.5rem;font-size:0.9rem">Existing Entries for This Date</h4>
                ${
                  selectedSlots.length
                    ? selectedSlots
                        .map(
                          (sl) => `
                    <div style="padding:0.65rem;border-radius:var(--radius-sm);background:var(--bg-subtle);margin-bottom:0.5rem">
                      <div class="flex-between">
                        <div>
                          ${statusBadge(sl.status)}
                          <strong class="text-sm" style="margin-left:0.35rem">${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}</strong>
                        </div>
                        ${
                          sl.status === 'CONFIRMED'
                            ? '<span class="text-subtle text-sm">Locked by Admin</span>'
                            : `<div class="flex-gap">
                                <button type="button" class="btn btn-secondary btn-sm" data-sp-toggle="${escapeHtml(sl.id)}" data-next="${sl.status === 'AVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE'}">${sl.status === 'AVAILABLE' ? 'Block' : 'Mark Open'}</button>
                                <button type="button" class="btn btn-danger btn-sm" data-sp-del="${escapeHtml(sl.id)}">Remove</button>
                              </div>`
                        }
                      </div>
                      ${sl.note ? `<div class="text-subtle text-sm mt-1">Note: ${escapeHtml(sl.note)}</div>` : ''}
                    </div>`
                        )
                        .join('')
                    : '<p class="text-subtle text-sm" style="margin:0">No windows added for this date yet.</p>'
                }
              </div>
            </div>
          </div>

          <div class="card mt-2">
            <h3 style="margin:0 0 0.5rem">Admin Consultation Availability</h3>
            <p class="text-subtle text-sm" style="margin:0 0 0.75rem">Upcoming review &amp; coordination hours published by the Admin.</p>
            ${
              adminSlots.length
                ? `<div class="chip-row">${adminSlots
                    .slice(0, 8)
                    .map((sl) => `<span class="badge badge-success">${escapeHtml(formatDate(sl.date))} • ${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}${sl.publicNote ? ` (${escapeHtml(sl.publicNote)})` : ''}</span>`)
                    .join('')}</div>`
                : '<p class="text-subtle text-sm" style="margin:0">No upcoming Admin office-hour windows published yet.</p>'
            }
          </div>

          <div class="card mt-2">
            <div class="flex-between mb-1">
              <h3 style="margin:0">All Saved Availability Windows (${mySlots.length})</h3>
              <a href="/speakers/${encodeURIComponent(user.speaker.slug || user.speaker.id)}" class="btn-link text-sm" data-link>Preview Public Profile →</a>
            </div>
            ${
              mySlots.length
                ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Time</th><th>Status</th><th>Visibility</th><th>Private Note</th><th>Action</th></tr></thead><tbody>${mySlots
                    .map(
                      (sl) => `
                  <tr>
                    <td><button type="button" class="btn-link" data-jump-date="${escapeHtml(sl.date)}"><strong>${escapeHtml(formatDate(sl.date))}</strong></button></td>
                    <td class="text-sm">${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}</td>
                    <td>${statusBadge(sl.status)}</td>
                    <td class="text-sm">${['AVAILABLE', 'TENTATIVE'].includes(sl.status) ? '<span class="badge badge-success">Public</span>' : '<span class="badge badge-neutral">Private</span>'}</td>
                    <td class="text-sm text-muted">${escapeHtml(sl.note || '—')}</td>
                    <td>${sl.status === 'CONFIRMED' ? '—' : `<button type="button" class="btn btn-danger btn-sm" data-sp-del="${escapeHtml(sl.id)}">Remove</button>`}</td>
                  </tr>`
                    )
                    .join('')}</tbody></table></div>`
                : '<p class="text-subtle text-sm" style="margin:0">Click any date on the calendar above to publish your availability.</p>'
            }
          </div>
        `;

        document.getElementById('sp-cal-prev').addEventListener('click', () => {
          spCalMonth -= 1;
          if (spCalMonth < 0) { spCalMonth = 11; spCalYear -= 1; }
          paintCalendarTab();
        });
        document.getElementById('sp-cal-next').addEventListener('click', () => {
          spCalMonth += 1;
          if (spCalMonth > 11) { spCalMonth = 0; spCalYear += 1; }
          paintCalendarTab();
        });
        body.querySelectorAll('[data-sp-date]').forEach((btn) => {
          btn.addEventListener('click', () => {
            spSelectedDate = btn.dataset.spDate;
            paintCalendarTab();
          });
        });
        body.querySelectorAll('[data-jump-date]').forEach((btn) => {
          btn.addEventListener('click', () => {
            spSelectedDate = btn.dataset.jumpDate;
            const d = new Date(`${spSelectedDate}T00:00:00Z`);
            spCalYear = d.getUTCFullYear();
            spCalMonth = d.getUTCMonth();
            paintCalendarTab();
          });
        });

        document.getElementById('sp-avail-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const saveBtn = document.getElementById('sp-av-save');
          const startTime = document.getElementById('sp-av-start').value;
          const endTime = document.getElementById('sp-av-end').value;
          if (startTime >= endTime) {
            showToast('End time must be after start time', 'error');
            return;
          }
          saveBtn.disabled = true;
          try {
            await api.post('/api/availability', {
              speakerId: user.speaker.id,
              date: spSelectedDate,
              startTime,
              endTime,
              status: document.getElementById('sp-av-status').value,
              note: document.getElementById('sp-av-note').value.trim() || undefined,
            });
            showToast(`Availability saved for ${formatDate(spSelectedDate)}!`, 'success');
            render();
          } catch (err) {
            showToast(err.message, 'error');
            saveBtn.disabled = false;
          }
        });

        body.querySelectorAll('[data-sp-toggle]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.put(`/api/availability/${encodeURIComponent(btn.dataset.spToggle)}`, { status: btn.dataset.next });
              showToast(`Updated status to ${btn.dataset.next}`, 'success');
              render();
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-sp-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.delete(`/api/availability/${encodeURIComponent(btn.dataset.spDel)}`);
              showToast('Availability window removed', 'info');
              render();
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        });
      };

      paintCalendarTab();
    }

    if (activeTab === 'payments' && hasSpeakerProfile && paySettings) {
      body.innerHTML = `
        <div class="alert alert-info text-sm mb-2">
          <strong>Privacy &amp; Encryption:</strong> Only your <strong>Hourly Rate</strong> and <strong>Public Payment Details</strong> are visible to customers (when enabled below). Your UPI/Bank payout credentials are encrypted at rest with <strong>AES-256-GCM</strong> and visible strictly to you and the Admin.
        </div>

        <div class="grid-2" style="align-items:start">
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Hourly Rate &amp; Payout Credentials</h3>
            <form id="sp-pay-settings-form">
              <div class="field">
                <label for="sp-hourly">Charge Per Hour (INR / hr)</label>
                <input id="sp-hourly" name="hourlyRate" type="number" min="0" step="any" inputmode="decimal" class="input" placeholder="15000" value="${escapeHtml(paySettings.hourlyRate ?? '')}" />
              </div>
              <div class="field">
                <label for="sp-pub-pay">Payment Details to Show Publicly</label>
                <textarea id="sp-pub-pay" name="publicPaymentDetails" class="textarea" rows="3" maxlength="1000" placeholder="e.g., ₹15,000/hour • Travel extra for outstation events • GST invoice provided">${escapeHtml(paySettings.publicPaymentDetails || '')}</textarea>
              </div>
              <label class="checkbox-line mb-2">
                <input type="checkbox" name="showPublicPaymentDetails" ${paySettings.showPublicPaymentDetails ? 'checked' : ''} />
                <span>Show my hourly rate &amp; public payment details on my speaker profile</span>
              </label>

              <hr style="border:none;border-top:1px solid var(--border);margin:1rem 0" />
              <h4 style="margin:0 0 0.5rem;font-size:0.95rem">Private Payout Credentials (AES-256-GCM Encrypted)</h4>
              <p class="text-subtle text-sm" style="margin:0 0 0.75rem">Never exposed publicly. Used strictly by Admin for settling approved speaker payouts.</p>

              <div class="field">
                <label for="sp-upi">UPI ID (optional)</label>
                <input id="sp-upi" name="payoutUpiId" class="input" placeholder="yourname@okaxis" value="${escapeHtml(paySettings.payoutUpiId || '')}" />
              </div>
              <div class="form-row">
                <div class="field"><label for="sp-holder">Account Holder Name</label><input id="sp-holder" name="payoutAccountHolder" class="input" value="${escapeHtml(paySettings.payoutAccountHolder || '')}" /></div>
                <div class="field"><label for="sp-bank">Bank Name</label><input id="sp-bank" name="payoutBankName" class="input" value="${escapeHtml(paySettings.payoutBankName || '')}" /></div>
              </div>
              <div class="form-row">
                <div class="field"><label for="sp-acc">Account Number (digits)</label><input id="sp-acc" name="payoutAccountNumber" class="input" inputmode="numeric" value="${escapeHtml(paySettings.payoutAccountNumber || '')}" /></div>
                <div class="field"><label for="sp-ifsc">IFSC Code</label><input id="sp-ifsc" name="payoutIfsc" class="input" placeholder="HDFC0001234" value="${escapeHtml(paySettings.payoutIfsc || '')}" /></div>
              </div>
              <button type="submit" class="btn btn-primary" style="width:100%" id="sp-pay-save">Save Payment Settings</button>
            </form>
          </div>

          <div class="card">
            <h3 style="margin:0 0 0.35rem">Cancellation Fine / Penalty Ledger</h3>
            <p class="text-subtle text-sm" style="margin:0 0 0.85rem">Per the Speaker Participation Agreement, cancelling an approved appointment carries a <strong>10% fine</strong> of the agreed/charged amount.</p>
            ${
              myPenalties.length
                ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Booking</th><th>Charge</th><th>10% Fine</th><th>Status</th></tr></thead><tbody>${myPenalties
                    .map(
                      (p) => `<tr><td><strong>${escapeHtml(p.bookingReference)}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(p.eventName)}</div></td><td>${formatCurrency(p.baseCharge)}</td><td style="color:var(--danger)"><strong>${formatCurrency(p.penaltyAmount)}</strong></td><td>${statusBadge(p.status)}</td></tr>`
                    )
                    .join('')}</tbody></table></div>`
                : '<div class="alert alert-success text-sm" style="margin:0">No cancellation fines on your account.</div>'
            }
          </div>
        </div>
      `;

      document.getElementById('sp-pay-settings-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const saveBtn = document.getElementById('sp-pay-save');
        const fd = new FormData(ev.currentTarget);
        saveBtn.disabled = true;
        try {
          await api.put('/api/speakers/me/payment-settings', {
            hourlyRate: fd.get('hourlyRate') !== '' ? Number(fd.get('hourlyRate')) : null,
            publicPaymentDetails: String(fd.get('publicPaymentDetails') || ''),
            showPublicPaymentDetails: fd.get('showPublicPaymentDetails') === 'on',
            payoutUpiId: String(fd.get('payoutUpiId') || '').trim(),
            payoutAccountHolder: String(fd.get('payoutAccountHolder') || '').trim(),
            payoutBankName: String(fd.get('payoutBankName') || '').trim(),
            payoutAccountNumber: String(fd.get('payoutAccountNumber') || '').trim(),
            payoutIfsc: String(fd.get('payoutIfsc') || '').trim().toUpperCase(),
          });
          showToast('Payment settings saved & payout credentials encrypted!', 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
          saveBtn.disabled = false;
        }
      });
    }

    if (activeTab === 'support') {
      body.innerHTML = `
        <div class="card">
          ${tickets.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Subject</th><th>Status</th><th>Priority</th><th>Created</th></tr></thead><tbody>${tickets.map((t) => `<tr><td><strong>${escapeHtml(t.subject)}</strong><div class="text-subtle text-sm">${escapeHtml(t.description)}</div></td><td>${statusBadge(t.status)}</td><td><span class="badge badge-neutral">${escapeHtml(t.priority)}</span></td><td class="text-sm text-subtle">${escapeHtml(formatDate(t.createdAt))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-subtle text-sm" style="margin:0">No support tickets yet.</p>'}
        </div>
      `;
    }

    if (activeTab === 'profile') {
      body.innerHTML = `
        <div class="grid-2" style="align-items:start">
          <div class="card">
            <h3 style="margin:0 0 1rem">Account Profile</h3>
            <form id="prof-form">
              <div class="field"><label>Full Name</label><input name="fullName" class="input" required value="${escapeHtml(user.fullName)}" /></div>
              <div class="field"><label>Email</label><input class="input" disabled value="${escapeHtml(user.email)}" /></div>
              <div class="field"><label>Company / College</label><input name="companyName" class="input" value="${escapeHtml(user.companyName || '')}" /></div>
              <div class="field"><label>Phone</label><div id="prof-phone-mount"></div></div>
              <button type="submit" class="btn btn-primary btn-sm">Save Profile</button>
            </form>
          </div>

          <div style="display:flex;flex-direction:column;gap:1rem">
            <div class="card" id="profile-security-card">
              <h3 style="margin:0 0 0.5rem">Security &amp; MFA</h3>
              <p class="text-sm text-muted">Email status: ${user.isEmailVerified ? '<span class="badge badge-success">Verified</span>' : '<span class="badge badge-warning">Unverified</span>'} • MFA: ${user.mfaEnabled ? '<span class="badge badge-success">Enabled</span>' : '<span class="badge badge-neutral">Disabled</span>'}</p>
              <div class="flex-gap mt-2" style="flex-wrap:wrap">
                <button type="button" class="btn btn-secondary btn-sm" id="prof-mfa-btn">${user.mfaEnabled ? 'Disable MFA' : 'Setup TOTP MFA'}</button>
                <button type="button" class="btn btn-secondary btn-sm" id="prof-pw-btn">Change Password</button>
                <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger)" id="prof-revoke-btn">Revoke All Sessions</button>
              </div>
            </div>

            ${
              isSpeaker && user.speaker
                ? `
            <div class="card">
              <h3 style="margin:0 0 0.5rem">Submit Controlled Profile Update</h3>
              <p class="text-sm text-muted">Updates are reviewed by Admin before publishing.</p>
              <form id="sp-upd-form">
                <div class="field"><label>Updated Headline</label><input name="headline" class="input" required placeholder="New speaking headline" /></div>
                <div class="field"><label>Updated Short Bio</label><textarea name="shortBio" class="textarea" required minlength="10"></textarea></div>
                <button type="submit" class="btn btn-secondary btn-sm">Submit for Admin Review</button>
              </form>
            </div>
            `
                : ''
            }

            ${
              !user.roles.includes('SUPER_ADMIN')
                ? `
            <div class="card" style="border-color:var(--danger-soft)">
              <h3 style="margin:0 0 0.35rem;color:var(--danger)">Delete Account</h3>
              <p class="text-sm text-muted">Your ID is permanently preserved. Only <strong>you</strong> can delete your account using two-step email verification.</p>
              <button type="button" class="btn btn-danger btn-sm" id="prof-delete-btn">Delete My Account</button>
            </div>
            `
                : ''
            }
          </div>
        </div>
      `;

      const profPhone = mountPhoneInput(document.getElementById('prof-phone-mount'), {
        id: 'prof-phone',
        name: 'phone',
        initialValue: user.phone || '',
      });
      if (window.location.hash === '#security') {
        setTimeout(() => document.getElementById('profile-security-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 40);
      }

      document.getElementById('prof-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const phoneCheck = profPhone.validate(false);
        if (!phoneCheck.valid) return;
        const fd = new FormData(ev.currentTarget);
        try {
          await api.patch('/api/auth/me', {
            fullName: fd.get('fullName'),
            companyName: fd.get('companyName'),
            phone: phoneCheck.e164 || '',
            phoneCountry: profPhone.getCountryIso(),
          });
          await refreshAuth();
          showToast('Profile saved!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      document.getElementById('prof-pw-btn').addEventListener('click', () => {
        const minLen = user.roles.includes('SUPER_ADMIN') ? 12 : 8;
        openModal({
          title: 'Change Password',
          bodyHtml: `
            <form id="chg-pw-form">
              <div class="field"><label>Current Password *</label><input name="currentPassword" type="password" class="input" required /></div>
              <div class="field"><label>New Password (min ${minLen} chars) *</label><input name="newPassword" type="password" class="input" minlength="${minLen}" required /></div>
              ${user.mfaEnabled ? `<div class="field"><label>6-Digit MFA Code *</label><input name="mfaCode" class="input" maxlength="6" required /></div>` : ''}
              <p class="text-subtle text-sm" style="margin-top:0">Changing your password revokes all previous active sessions.</p>
              <button type="submit" class="btn btn-primary" style="width:100%">Update Password</button>
            </form>
          `,
          onMount: (_r, close) => {
            document.getElementById('chg-pw-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const fd = new FormData(ev.currentTarget);
              try {
                const res = await api.post('/api/auth/change-password', {
                  currentPassword: fd.get('currentPassword'),
                  newPassword: fd.get('newPassword'),
                  ...(user.mfaEnabled ? { mfaCode: fd.get('mfaCode') } : {}),
                });
                api.setAuthToken(res?.token || null);
                close();
                showToast('Password updated and previous sessions revoked!', 'success');
              } catch (err) {
                showToast(err.message, 'error');
              }
            });
          },
        });
      });

      document.getElementById('prof-revoke-btn').addEventListener('click', () => {
        openModal({
          title: 'Revoke All Active Sessions',
          bodyHtml: `
            <form id="revoke-sess-form">
              <p class="text-sm text-muted" style="margin-top:0">Signs out every browser and device immediately. Enter your password to confirm.</p>
              <div class="field"><label>Current Password *</label><input name="password" type="password" class="input" required /></div>
              <button type="submit" class="btn btn-danger" style="width:100%">Revoke All Sessions</button>
            </form>
          `,
          onMount: (_r, close) => {
            document.getElementById('revoke-sess-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const fd = new FormData(ev.currentTarget);
              try {
                await api.post('/api/auth/sessions/revoke-all', { password: fd.get('password') });
                api.setAuthToken(null);
                close();
                await refreshAuth();
                showToast('All active sessions revoked', 'info');
                navigate('/auth/login');
              } catch (err) {
                showToast(err.message, 'error');
              }
            });
          },
        });
      });

      document.getElementById('prof-mfa-btn').addEventListener('click', async () => {
        if (user.mfaEnabled) {
          openModal({
            title: 'Disable Authenticator MFA',
            bodyHtml: `<form id="mfa-dis-form"><div class="field"><label>Current 6-digit code</label><input id="mfa-dis-code" class="input" maxlength="6" required /></div><button type="submit" class="btn btn-danger">Disable MFA</button></form>`,
            onMount: (_r, close) => {
              document.getElementById('mfa-dis-form').addEventListener('submit', async (ev) => {
                ev.preventDefault();
                await api.post('/api/auth/mfa/disable', { code: document.getElementById('mfa-dis-code').value.trim() });
                close();
                await refreshAuth();
                showToast('MFA disabled', 'info');
                render();
              });
            },
          });
          return;
        }
        const setup = await api.post('/api/auth/mfa/setup', {});
        openModal({
          title: 'Setup Authenticator App MFA (TOTP)',
          bodyHtml: `
            <p class="text-sm text-muted">Add this Base32 secret to Google Authenticator / Authy / 1Password:</p>
            <div class="card" style="background:var(--bg-subtle);font-family:monospace;font-size:1rem;text-align:center;margin-bottom:1rem"><strong>${escapeHtml(setup.secret)}</strong></div>
            <form id="mfa-en-form"><div class="field"><label>Enter 6-digit code to verify</label><input id="mfa-en-code" class="input" maxlength="6" required /></div><button type="submit" class="btn btn-success">Verify &amp; Enable MFA</button></form>
          `,
          onMount: (_r, close) => {
            document.getElementById('mfa-en-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              try {
                await api.post('/api/auth/mfa/enable', { code: document.getElementById('mfa-en-code').value.trim() });
                close();
                await refreshAuth();
                showToast('MFA enabled!', 'success');
                render();
              } catch (err) {
                showToast(err.message, 'error');
              }
            });
          },
        });
      });

      document.getElementById('sp-upd-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        await api.post(`/api/speakers/${encodeURIComponent(user.speaker.id)}/update-requests`, {
          headline: fd.get('headline'),
          shortBio: fd.get('shortBio'),
        });
        showToast('Update submitted for Admin approval!', 'success');
        ev.currentTarget.reset();
      });

      document.getElementById('prof-delete-btn')?.addEventListener('click', () => {
        let verifiedPassword = '';
        openModal({
          title: 'Two-Step Verification — Delete Account',
          bodyHtml: `
            <div id="del-step-1">
              <p class="text-sm text-muted" style="margin-top:0"><strong>Step 1 of 2:</strong> Verify your password to receive a single-use 6-digit code at <strong>${escapeHtml(user.email)}</strong>.</p>
              <form id="del-otp-req-form">
                <div class="field"><label for="del-acct-pw">Current Password *</label><input id="del-acct-pw" name="password" type="password" class="input" placeholder="Enter your password (leave blank if OAuth-only)" /></div>
                <button type="submit" class="btn btn-danger" style="width:100%" id="del-send-otp-btn">Send 6-Digit Verification Code</button>
              </form>
            </div>
            <div id="del-step-2" class="hidden">
              <p class="text-sm text-muted" style="margin-top:0"><strong>Step 2 of 2:</strong> Enter the 6-digit code emailed to <strong>${escapeHtml(user.email)}</strong> and type <strong>DELETE</strong> to permanently remove your account.</p>
              <form id="del-acct-form">
                <div class="field"><label for="del-acct-otp">6-Digit Email Verification Code *</label><input id="del-acct-otp" name="otpCode" class="input" inputmode="numeric" pattern="\\d{6}" minlength="6" maxlength="6" required autocomplete="one-time-code" placeholder="000000" /></div>
                <div class="field"><label for="del-acct-confirm">Type <strong>DELETE</strong> to confirm *</label><input id="del-acct-confirm" name="confirmText" class="input" required autocomplete="off" placeholder="DELETE" /></div>
                <div class="flex-gap">
                  <button type="button" class="btn btn-secondary" id="del-resend-otp-btn" style="flex:0 0 auto">Resend</button>
                  <button type="submit" class="btn btn-danger" style="flex:1" id="del-confirm-btn">Verify &amp; Delete Account</button>
                </div>
              </form>
            </div>
          `,
          onMount: (root, close) => {
            const step1 = root.querySelector('#del-step-1');
            const step2 = root.querySelector('#del-step-2');
            const sendOtp = async (pw) => {
              const res = await api.post('/api/auth/delete/otp', { password: pw });
              verifiedPassword = pw;
              step1.classList.add('hidden');
              step2.classList.remove('hidden');
              showToast(res.message || 'Verification code sent to your email', 'success');
              if (res.sandboxOtpPreview) {
                showToast(`Dev OTP preview: ${res.sandboxOtpPreview}`, 'info');
              }
            };

            root.querySelector('#del-otp-req-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const btn = root.querySelector('#del-send-otp-btn');
              btn.disabled = true;
              try {
                const pw = String(new FormData(ev.currentTarget).get('password') || '');
                await sendOtp(pw);
              } catch (err) {
                showToast(err.message, 'error');
              } finally {
                btn.disabled = false;
              }
            });

            root.querySelector('#del-resend-otp-btn').addEventListener('click', async () => {
              const btn = root.querySelector('#del-resend-otp-btn');
              btn.disabled = true;
              try {
                await sendOtp(verifiedPassword);
              } catch (err) {
                showToast(err.message, 'error');
              } finally {
                btn.disabled = false;
              }
            });

            root.querySelector('#del-acct-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const btn = root.querySelector('#del-confirm-btn');
              btn.disabled = true;
              const fd = new FormData(ev.currentTarget);
              try {
                const res = await api.delete('/api/auth/me', {
                  password: verifiedPassword,
                  otpCode: String(fd.get('otpCode') || '').trim(),
                  confirmText: String(fd.get('confirmText') || '').trim(),
                });
                api.setAuthToken(null);
                close();
                await refreshAuth();
                showToast(res.message || 'Account permanently deleted', 'info');
                navigate('/');
              } catch (err) {
                showToast(err.message, 'error');
              } finally {
                btn.disabled = false;
              }
            });
          },
        });
      });
    }

    document.getElementById('mb-ticket-btn')?.addEventListener('click', () => {
      openModal({
        title: 'New Support Ticket',
        bodyHtml: `
          <form id="ticket-form">
            <div class="field"><label for="t-subject">Subject *</label><input id="t-subject" class="input" required /></div>
            <div class="field"><label for="t-priority">Priority</label><select id="t-priority" class="select"><option value="NORMAL">Normal</option><option value="HIGH">High</option><option value="URGENT">Urgent</option><option value="LOW">Low</option></select></div>
            <div class="field"><label for="t-desc">Description *</label><textarea id="t-desc" class="textarea" required></textarea></div>
            <button type="submit" class="btn btn-primary" style="width:100%">Submit Ticket</button>
          </form>
        `,
        onMount: (_root, close) => {
          document.getElementById('ticket-form').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            await api.post('/api/tickets', {
              subject: document.getElementById('t-subject').value.trim(),
              priority: document.getElementById('t-priority').value,
              description: document.getElementById('t-desc').value.trim(),
            });
            close();
            showToast('Support ticket submitted', 'success');
            render();
          });
        },
      });
    });
  };

  await render();

  // Deep-link from emailed payment link: /my-bookings?pay=<bookingRequestId>
  const autoPayId = query?.get('pay');
  if (autoPayId && activeTab === 'bookings') {
    const payBtn = container.querySelector(`[data-pay="${CSS.escape(autoPayId)}"]`);
    if (payBtn) payBtn.click();
  }
}
