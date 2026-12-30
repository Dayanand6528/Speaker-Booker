import { api } from '../api.js';
import { renderIndianStateOptions } from '../india.js';
import { mountPhoneInput } from '../phone.js';
import { escapeHtml, showToast } from '../ui.js';

export async function renderQuotationRequest(container, { user, query, navigate }) {
  if (!user) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    showToast('Please sign in to submit a quotation request.', 'info');
    navigate(`/auth/login?next=${next}`);
    return;
  }

  container.innerHTML = `<div class="container page-loading">Loading quotation form…</div>`;
  const spRes = await api.get('/api/speakers');
  const speakers = spRes.speakers || [];

  const preSpeaker = query.get('speaker') || '';
  const preDate = query.get('date') || '';
  const matchedSpeaker = speakers.find((s) => s.slug === preSpeaker || s.id === preSpeaker);

  container.innerHTML = `
    <div class="container reveal" style="max-width:860px">
      <div class="page-header">
        <div>
          <h1>Request a <span>Quotation</span></h1>
          <p>Share your event details below. No payment is required now — our team will review and email a custom quotation PDF.</p>
        </div>
        <a href="/speakers" class="btn btn-secondary btn-sm" data-link>← Browse Speakers</a>
      </div>

      <div id="qr-result-mount"></div>

      <form id="qr-form" class="card" style="padding:1.65rem">
        <div class="form-row">
          <div class="field">
            <label for="qr-name">Customer Full Name *</label>
            <input id="qr-name" class="input" required maxlength="140" value="${escapeHtml(user.fullName || '')}" />
          </div>
          <div class="field">
            <label for="qr-org">Organization / Company Name</label>
            <input id="qr-org" class="input" maxlength="180" value="${escapeHtml(user.companyName || user.organization || '')}" placeholder="College, corporate, or organizer name" />
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="qr-email">Email Address *</label>
            <input id="qr-email" type="email" class="input" required value="${escapeHtml(user.email || '')}" />
          </div>
          <div class="field">
            <label>Contact Number (India) *</label>
            <div id="qr-phone-mount"></div>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="qr-speaker">Selected Speaker</label>
            <select id="qr-speaker" class="select">
              <option value="">Recommend a suitable speaker for my event</option>
              ${speakers.map((s) => `<option value="${escapeHtml(s.id)}" ${matchedSpeaker?.id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} — ${escapeHtml(s.headline)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="qr-topic">Required Speaking Topic</label>
            <input id="qr-topic" class="input" maxlength="240" placeholder="e.g., Leadership through Change, Career Readiness" />
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="qr-event-name">Event Name *</label>
            <input id="qr-event-name" class="input" required maxlength="200" placeholder="e.g., Annual Leadership Summit 2027" />
          </div>
          <div class="field">
            <label for="qr-event-type">Event Type *</label>
            <select id="qr-event-type" class="select" required>
              <option value="conference">Conference / Summit</option>
              <option value="keynote">Keynote Session</option>
              <option value="workshop">Workshop / Training</option>
              <option value="college">College / University Event</option>
              <option value="corporate">Corporate Townhall / Offsite</option>
              <option value="fireside">Fireside Chat / Panel</option>
              <option value="webinar">Online Webinar</option>
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="qr-date">Event Date *</label>
            <input id="qr-date" type="date" class="input" required value="${escapeHtml(preDate)}" min="${new Date().toISOString().slice(0, 10)}" />
          </div>
          <div class="field">
            <label for="qr-mode">Online or Offline Event *</label>
            <select id="qr-mode" class="select" required>
              <option value="offline">Offline (In-person)</option>
              <option value="online">Online (Virtual)</option>
              <option value="hybrid">Hybrid</option>
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="qr-location">Event City / Venue *</label>
            <input id="qr-location" class="input" required maxlength="200" placeholder="e.g., Mumbai / IIT Auditorium / Zoom" />
          </div>
          <div class="field">
            <label for="qr-state">State / Union Territory</label>
            <select id="qr-state" class="select">
              ${renderIndianStateOptions('', { placeholder: 'Select State / UT' })}
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="qr-duration">Expected Event Duration (minutes)</label>
            <input id="qr-duration" type="number" min="15" max="1440" class="input" placeholder="e.g., 60" value="60" />
          </div>
          <div class="field">
            <label for="qr-audience">Expected Audience Size</label>
            <input id="qr-audience" type="number" min="1" max="500000" class="input" placeholder="e.g., 300" />
          </div>
        </div>

        <div class="field">
          <label for="qr-req">Additional Requirements</label>
          <textarea id="qr-req" class="textarea" rows="3" maxlength="1500" placeholder="AV needs, Q&A session, travel expectations, language preference…"></textarea>
        </div>

        <div class="field">
          <label for="qr-msg">Additional Message</label>
          <textarea id="qr-msg" class="textarea" rows="3" maxlength="1500" placeholder="Anything else our coordination team should know"></textarea>
        </div>

        <input type="text" name="website" id="qr-hp" style="display:none" tabindex="-1" autocomplete="off" />

        <div class="alert alert-info text-sm mb-2">
          <strong>Status on submission:</strong> Pending Admin Review. Pricing is never shown publicly and is prepared privately as an official quotation PDF.
        </div>

        <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
          <a href="/speakers" class="btn btn-ghost" data-link>Cancel</a>
          <button type="submit" class="btn btn-primary btn-lg" id="qr-submit">Submit Quotation Request</button>
        </div>
      </form>
    </div>
  `;

  const phoneCtrl = mountPhoneInput(document.getElementById('qr-phone-mount'), {
    id: 'qr-phone',
    initialValue: user.phone || '',
    required: true,
  });

  document.getElementById('qr-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('qr-submit');
    btn.disabled = true;
    btn.textContent = 'Submitting…';
    try {
      const phoneVal = phoneCtrl.getValue();
      const payload = {
        customerName: document.getElementById('qr-name').value.trim(),
        organizationName: document.getElementById('qr-org').value.trim(),
        email: document.getElementById('qr-email').value.trim(),
        phone: phoneVal.e164 || phoneVal.raw,
        phoneCountry: 'IN',
        speakerId: document.getElementById('qr-speaker').value || null,
        topicRequired: document.getElementById('qr-topic').value.trim(),
        eventName: document.getElementById('qr-event-name').value.trim(),
        eventType: document.getElementById('qr-event-type').value,
        eventDate: document.getElementById('qr-date').value,
        eventMode: document.getElementById('qr-mode').value,
        eventLocation: document.getElementById('qr-location').value.trim(),
        eventState: document.getElementById('qr-state').value,
        eventDurationMin: Number(document.getElementById('qr-duration').value) || null,
        expectedAudience: Number(document.getElementById('qr-audience').value) || null,
        additionalRequirements: document.getElementById('qr-req').value.trim(),
        message: document.getElementById('qr-msg').value.trim(),
        website: document.getElementById('qr-hp').value,
      };
      const res = await api.post('/api/quotation-requests', payload);
      const qr = res.quotationRequest;
      document.getElementById('qr-form').classList.add('hidden');
      document.getElementById('qr-result-mount').innerHTML = `
        <div class="card" style="padding:2rem;text-align:center">
          <span class="badge badge-info mb-1">Pending Admin Review</span>
          <h2 style="font-family:var(--font-display);margin:0.35rem 0">Quotation Request Submitted</h2>
          <p class="text-muted">Your unique Request Reference ID is:</p>
          <div style="font-size:1.55rem;font-weight:800;color:var(--accent);margin:0.4rem 0 1rem">${escapeHtml(qr.reference)}</div>
          <p class="text-sm text-muted" style="max-width:520px;margin:0 auto 1.4rem">
            An acknowledgement email has been logged for <strong>${escapeHtml(qr.email)}</strong>. Once our team prepares your official quotation, you will receive an email to review, download as PDF, and accept or reject it.
          </p>
          <div class="flex-gap" style="justify-content:center;flex-wrap:wrap">
            <a href="/my-bookings?tab=requests" class="btn btn-primary" data-link>Track in My Dashboard</a>
            <a href="/speakers" class="btn btn-secondary" data-link>Browse More Speakers</a>
          </div>
        </div>
      `;
      showToast(`Quotation request ${qr.reference} submitted!`, 'success');
    } catch (err) {
      showToast(err.message || 'Could not submit quotation request.', 'error');
      btn.disabled = false;
      btn.textContent = 'Submit Quotation Request';
    }
  });
}
