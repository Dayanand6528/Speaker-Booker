import { api } from '../api.js';
import { escapeHtml, formatCurrency, formatDate, icons, showToast, speakerAvatarHtml } from '../ui.js';
import { isValidEmailClient, mountPhoneInput } from '../phone.js';
import { renderIndianStateOptions } from '../india.js';

export async function renderBookingWizard(container, { query, user, refreshAuth }) {
  const currentUrl = window.location.pathname + window.location.search;

  // STRICT AUTH GATE: login is mandatory to submit any booking request
  if (!user) {
    container.innerHTML = `
      <div class="container reveal" style="max-width:600px">
        <div class="card" style="padding:2.5rem;text-align:center">
          <div style="width:58px;height:58px;border-radius:16px;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center;margin:0 auto 1rem">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          </div>
          <h1 style="font-family:var(--font-display);margin:0 0 0.5rem">Sign in required to book</h1>
          <p class="text-muted" style="margin:0 auto 1.5rem;max-width:440px">
            Only verified users can submit speaker booking requests. Sign in (or switch to Sign Up inside the login screen) and we’ll bring you right back to this request form.
          </p>
          <div class="flex-gap" style="justify-content:center">
            <a href="/auth/login?next=${encodeURIComponent(currentUrl)}" class="btn btn-primary btn-lg" data-link>Sign In / Sign Up</a>
          </div>
          <p class="text-subtle text-sm mt-2" style="margin-bottom:0">
            Still exploring? <a href="/speakers" class="btn-link" data-link>Browse public speaker profiles</a> without signing in.
          </p>
        </div>
      </div>
    `;
    return;
  }

  const prefillSpeaker = query.get('speaker') || '';
  const prefillDate = query.get('date') || '';
  const prefillState = query.get('state') || '';
  const rawBudget = Number(query.get('budget'));
  const prefillBudget = query.get('budget') !== null && query.get('budget') !== '' && Number.isFinite(rawBudget) && rawBudget >= 0 ? String(rawBudget) : '';
  const validFormats = ['keynote', 'fireside_chat', 'workshop', 'panel_moderation', 'lecture'];
  const rawFormat = query.get('format') || 'keynote';
  const prefillFormat = validFormats.includes(rawFormat) ? rawFormat : 'keynote';
  const speakersRes = await api.get('/api/speakers');
  const speakers = speakersRes.speakers || [];
  const matched = speakers.find((s) => s.id === prefillSpeaker || s.slug === prefillSpeaker);

  const form = {
    organizationName: user.companyName || '',
    eventName: '',
    eventDescription: '',
    eventType: 'conference',
    eventMode: 'offline',
    eventDate: prefillDate,
    alternativeDates: '',
    preferredTime: '10:00',
    sessionDurationMin: '60',
    format: prefillFormat,
    venueCity: '',
    venueState: prefillState,
    venueAddress: '',
    country: 'India',
    expectedAudience: '250',
    audienceType: '',
    budgetAmount: prefillBudget || (matched?.feeRangeMin ? String(matched.feeRangeMin) : '200000'),
    language: 'English',
    preferredSpeakerId: matched ? matched.id : '',
    topicPreferences: matched?.categories?.slice(0, 1) || [],
    notes: '',
    contactName: user.fullName || '',
    contactEmail: user.email || '',
    contactPhone: user.phone || '',
    phoneCountry: 'IN',
    consentGranted: true,
  };

  let step = 1;
  const stepLabels = ['Event Details', 'Venue & Budget', 'Preferences', 'Review & Submit'];
  const topicOptions = [
    ['TECHNOLOGY_AND_AI', 'Technology & AI'],
    ['BUSINESS_LEADERSHIP', 'Business & Leadership'],
    ['LEADERSHIP_AND_MANAGEMENT', 'Management & Culture'],
    ['SCIENCE_AND_MEDICINE', 'Science & Medicine'],
    ['HEALTH_AND_WELLNESS', 'Health & Wellness'],
    ['POLICY_AND_GOVERNANCE', 'Policy & Climate'],
    ['CREATIVE_AND_ART', 'Creative & Design'],
    ['EDUCATION_AND_LEARNING', 'Education & Learning'],
    ['MOTIVATION_AND_INSPIRATION', 'Inspiration'],
    ['MUSIC_AND_PERFORMANCE', 'Music & Performance'],
  ];

  const buildSummaryHtml = () => {
    const sp = speakers.find((s) => s.id === form.preferredSpeakerId);
    return `
      <div class="card wizard-summary-sticky">
        <div class="flex-between mb-1">
          <strong style="font-size:0.9rem">Live Request Summary</strong>
          <span class="badge badge-info">Step ${step} / 4</span>
        </div>
        <div class="match-bar mb-2"><div class="match-bar-fill" style="width:${(step / 4) * 100}%"></div></div>

        <div style="display:flex;align-items:center;gap:0.75rem;padding:0.75rem;border-radius:var(--radius-sm);background:var(--bg-subtle);margin-bottom:1rem">
          ${sp ? speakerAvatarHtml(sp, 'speaker-avatar-sm') : `<span class="speaker-avatar speaker-avatar-sm" style="background:var(--accent)">?</span>`}
          <div style="min-width:0">
            <strong style="display:block;font-size:0.9rem">${escapeHtml(sp ? sp.name : 'Admin will recommend')}</strong>
            <span class="text-subtle" style="font-size:0.76rem">${escapeHtml(sp ? sp.feeRange : 'Tell us your theme & budget')}</span>
          </div>
        </div>

        <div class="wizard-kv-grid">
          <div class="kv-item"><span>Event</span><strong>${escapeHtml(form.eventName || '—')}</strong></div>
          <div class="kv-item"><span>Date</span><strong>${form.eventDate ? escapeHtml(formatDate(form.eventDate)) : '—'}</strong></div>
          <div class="kv-item"><span>Mode</span><strong>${escapeHtml(form.eventMode)}</strong></div>
          <div class="kv-item"><span>Location</span><strong>${escapeHtml([form.venueCity, form.venueState].filter(Boolean).join(', ') || 'India')}</strong></div>
          <div class="kv-item"><span>Format</span><strong>${escapeHtml(form.format.replace(/_/g, ' '))}</strong></div>
          <div class="kv-item"><span>Budget</span><strong>${formatCurrency(form.budgetAmount)}</strong></div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:1rem 0" />
        <div class="text-subtle text-sm" style="display:flex;flex-direction:column;gap:0.4rem">
          <div>${icons.check} Admin reviews before speaker allocation</div>
          <div>${icons.check} No charge until quote &amp; availability confirmed</div>
        </div>
      </div>
    `;
  };

  const render = () => {
    const selectedSp = speakers.find((s) => s.id === form.preferredSpeakerId);
    container.innerHTML = `
      <div class="container reveal">
        <div class="page-header">
          <div>
            <h1>Request a <span>Booking</span></h1>
            <p>Submit your event brief below. Our Admin reviews every request personally, checks speaker availability, and confirms final charges before payment.</p>
          </div>
        </div>

        <div class="stepper">
          ${stepLabels
            .map((label, idx) => {
              const n = idx + 1;
              const cls = n < step ? 'done' : n === step ? 'active' : '';
              return `<div class="stepper-item ${cls}"><span class="stepper-dot">${n < step ? '✓' : n}</span><span>${label}</span></div>`;
            })
            .join('')}
        </div>

        <div class="wizard-layout">
          <form class="card" id="wizard-form" style="padding:1.65rem">
            <div id="wizard-error"></div>

            ${
              step === 1
                ? `
              <h3 style="margin:0 0 1rem">Step 1 — Event Details</h3>
              <input type="text" name="website" class="hidden" tabindex="-1" autocomplete="off" />
              <div class="field">
                <label for="w-org">Organization / College / Individual Name</label>
                <input id="w-org" name="organizationName" class="input" placeholder="e.g., IIT Delhi / TechCorp India" value="${escapeHtml(form.organizationName)}" />
              </div>
              <div class="field">
                <label for="w-eventName">Event Name *</label>
                <input id="w-eventName" name="eventName" class="input" required placeholder="e.g., Annual Engineering Summit 2027" value="${escapeHtml(form.eventName)}" />
              </div>
              <div class="field">
                <label for="w-desc">Event Description</label>
                <textarea id="w-desc" name="eventDescription" class="textarea" style="min-height:80px" placeholder="Theme, goals, and key takeaways…">${escapeHtml(form.eventDescription)}</textarea>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-eventType">Event Type *</label>
                  <select id="w-eventType" name="eventType" class="select">
                    ${['conference', 'tedx', 'corporate', 'workshop', 'seminar', 'university', 'panel']
                      .map((v) => `<option value="${v}" ${form.eventType === v ? 'selected' : ''}>${v.toUpperCase()}</option>`)
                      .join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="w-eventMode">Event Mode</label>
                  <select id="w-eventMode" name="eventMode" class="select">
                    <option value="offline" ${form.eventMode === 'offline' ? 'selected' : ''}>Offline (In-person)</option>
                    <option value="online" ${form.eventMode === 'online' ? 'selected' : ''}>Online (Virtual)</option>
                    <option value="hybrid" ${form.eventMode === 'hybrid' ? 'selected' : ''}>Hybrid</option>
                  </select>
                </div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-eventDate">Preferred Event Date *</label>
                  <input id="w-eventDate" name="eventDate" type="date" class="input" required value="${escapeHtml(form.eventDate)}" />
                </div>
                <div class="field">
                  <label for="w-altDates">Alternative Dates (optional)</label>
                  <input id="w-altDates" name="alternativeDates" class="input" placeholder="e.g., Flexible ±1 week" value="${escapeHtml(form.alternativeDates)}" />
                </div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-prefTime">Preferred Time</label>
                  <input id="w-prefTime" name="preferredTime" class="input" placeholder="10:00 AM IST" value="${escapeHtml(form.preferredTime)}" />
                </div>
                <div class="field">
                  <label for="w-format">Session Format</label>
                  <select id="w-format" name="format" class="select">
                    ${['keynote', 'fireside_chat', 'workshop', 'panel_moderation', 'lecture']
                      .map((v) => `<option value="${v}" ${form.format === v ? 'selected' : ''}>${v.replace(/_/g, ' ')}</option>`)
                      .join('')}
                  </select>
                </div>
              </div>
            `
                : ''
            }

            ${
              step === 2
                ? `
              <h3 style="margin:0 0 1rem">Step 2 — Venue, Audience &amp; Budget</h3>
              <div class="form-row">
                <div class="field">
                  <label for="w-state">State / Union Territory (India) *</label>
                  <select id="w-state" name="venueState" class="select" required>
                    ${renderIndianStateOptions(form.venueState, { placeholder: 'Select Indian State / UT' })}
                  </select>
                </div>
                <div class="field">
                  <label for="w-city">City *</label>
                  <input id="w-city" name="venueCity" class="input" required placeholder="e.g., Bengaluru" value="${escapeHtml(form.venueCity)}" />
                </div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-country">Country</label>
                  <input id="w-country" name="country" class="input" value="India" readonly />
                </div>
                <div class="field">
                  <label for="w-address">Venue / Hotel / Link</label>
                  <input id="w-address" name="venueAddress" class="input" placeholder="Optional venue or virtual platform" value="${escapeHtml(form.venueAddress)}" />
                </div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-audience">Expected Audience Size</label>
                  <input id="w-audience" name="expectedAudience" type="number" min="1" class="input" value="${escapeHtml(form.expectedAudience)}" />
                </div>
                <div class="field">
                  <label for="w-audienceType">Audience Profile</label>
                  <input id="w-audienceType" name="audienceType" class="input" placeholder="e.g., Founders, engineers, students" value="${escapeHtml(form.audienceType)}" />
                </div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-budget">Target Budget (INR — 0 to any amount)</label>
                  <input id="w-budget" name="budgetAmount" type="number" min="0" step="any" inputmode="decimal" class="input" placeholder="0 or any amount (no upper limit)" value="${escapeHtml(form.budgetAmount)}" />
                </div>
                <div class="field">
                  <label for="w-lang">Preferred Language</label>
                  <input id="w-lang" name="language" class="input" value="${escapeHtml(form.language)}" />
                </div>
              </div>
              <div class="field">
                <label for="w-duration">Session Duration (minutes)</label>
                <input id="w-duration" name="sessionDurationMin" type="number" min="15" max="480" class="input" value="${escapeHtml(form.sessionDurationMin)}" />
              </div>
            `
                : ''
            }

            ${
              step === 3
                ? `
              <h3 style="margin:0 0 1rem">Step 3 — Speaker Preferences &amp; Contact</h3>
              <div class="field">
                <label for="w-speaker">Preferred Speaker (optional — not guaranteed until Admin allocates)</label>
                <select id="w-speaker" name="preferredSpeakerId" class="select">
                  <option value="">Let the Admin recommend the best match</option>
                  ${speakers
                    .map(
                      (s) => `<option value="${escapeHtml(s.id)}" ${form.preferredSpeakerId === s.id ? 'selected' : ''}>${escapeHtml(s.name)} — ${escapeHtml(s.feeRange)}</option>`
                    )
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label>Desired Topic Areas</label>
                <div class="chip-row">
                  ${topicOptions
                    .map(
                      ([code, label]) => `
                    <label class="checkbox-card">
                      <input type="checkbox" name="topicPref" value="${code}" ${form.topicPreferences.includes(code) ? 'checked' : ''} />
                      <span>${escapeHtml(label)}</span>
                    </label>
                  `
                    )
                    .join('')}
                </div>
              </div>
              <div class="field">
                <label for="w-notes">Special Requirements &amp; Additional Notes</label>
                <textarea id="w-notes" name="notes" class="textarea" placeholder="Theme, AV needs, recording policy, travel notes…">${escapeHtml(form.notes)}</textarea>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="w-name">Contact Person *</label>
                  <input id="w-name" name="contactName" class="input" required value="${escapeHtml(form.contactName)}" />
                </div>
                <div class="field">
                  <label for="w-email">Contact Email *</label>
                  <input id="w-email" name="contactEmail" type="email" class="input" required value="${escapeHtml(form.contactEmail)}" />
                </div>
              </div>
              <div class="field">
                <label for="w-phone">Phone (optional)</label>
                <div id="w-phone-mount"></div>
              </div>
            `
                : ''
            }

            ${
              step === 4
                ? `
              <h3 style="margin:0 0 1rem">Step 4 — Review &amp; Submit Request</h3>
              <div class="alert alert-info">
                Submitting sends your request to our Admin queue (status: <strong>SUBMITTED</strong>).
                No speaker is reserved and no payment is charged until the Admin reviews and approves.
              </div>
              <div class="kv-grid mb-2">
                <div class="kv-item"><span>Organization</span><strong>${escapeHtml(form.organizationName || '—')}</strong></div>
                <div class="kv-item"><span>Event</span><strong>${escapeHtml(form.eventName)}</strong></div>
                <div class="kv-item"><span>Type / Mode</span><strong>${escapeHtml(form.eventType)} • ${escapeHtml(form.eventMode)}</strong></div>
                <div class="kv-item"><span>Date</span><strong>${escapeHtml(formatDate(form.eventDate))}</strong></div>
                <div class="kv-item"><span>Location</span><strong>${escapeHtml([form.venueCity, form.venueState, 'India'].filter(Boolean).join(', '))}</strong></div>
                <div class="kv-item"><span>Target Budget</span><strong>${formatCurrency(form.budgetAmount)}</strong></div>
                <div class="kv-item"><span>Preferred Speaker</span><strong>${escapeHtml(selectedSp ? selectedSp.name : 'Admin recommendation')}</strong></div>
                <div class="kv-item"><span>Contact</span><strong>${escapeHtml(form.contactName)} (${escapeHtml(form.contactEmail)})</strong></div>
              </div>
              ${form.notes ? `<div class="card" style="background:var(--bg-subtle);padding:0.9rem;margin-bottom:1rem"><strong class="text-sm">Notes</strong><p class="text-sm text-muted" style="margin:0.25rem 0 0">${escapeHtml(form.notes)}</p></div>` : ''}
              <label class="checkbox-line">
                <input type="checkbox" name="consentGranted" ${form.consentGranted ? 'checked' : ''} required />
                <span>I consent to Speaker Booker processing this event brief under the <a href="/legal/privacy" class="btn-link" data-link>Privacy Policy</a> and <a href="/legal/terms" class="btn-link" data-link>Terms</a> (DPDP Act 2023).</span>
              </label>
            `
                : ''
            }

            <div class="flex-between mt-3" style="padding-top:1rem;border-top:1px solid var(--border)">
              <button type="button" class="btn btn-secondary" id="w-prev" ${step === 1 ? 'disabled' : ''}>← Back</button>
              <button type="submit" class="btn btn-primary" id="w-next">
                ${step < 4 ? 'Continue →' : 'Submit Booking Request'}
              </button>
            </div>
          </form>

          ${buildSummaryHtml()}
        </div>
      </div>
    `;

    const formEl = document.getElementById('wizard-form');
    let wizardPhone = null;
    if (step === 3) {
      wizardPhone = mountPhoneInput(document.getElementById('w-phone-mount'), {
        id: 'w-phone',
        name: 'contactPhone',
        initialValue: form.contactPhone || '',
      });
    }
    const syncFields = () => {
      formEl.querySelectorAll('input[name], select[name], textarea[name]').forEach((el) => {
        if (el.name === 'topicPref' || el.name === 'website' || el.name === 'contactPhone') return;
        if (el.name === 'consentGranted') form.consentGranted = el.checked;
        else form[el.name] = el.value;
      });
      if (step === 3) {
        if (wizardPhone) {
          form.contactPhone = wizardPhone.getValue();
          form.phoneCountry = wizardPhone.getCountryIso();
        }
        form.topicPreferences = Array.from(formEl.querySelectorAll('input[name="topicPref"]:checked')).map((el) => el.value);
      }
    };

    document.getElementById('w-prev')?.addEventListener('click', () => {
      syncFields();
      step = Math.max(1, step - 1);
      render();
    });

    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('wizard-error');
      errEl.innerHTML = '';
      syncFields();
      if (step === 3) {
        if (!isValidEmailClient(form.contactEmail)) {
          errEl.innerHTML = `<div class="alert alert-danger">Enter a valid contact email address.</div>`;
          return;
        }
        if (wizardPhone && !wizardPhone.validate(false).valid) {
          return;
        }
      }
      if (step < 4) {
        step += 1;
        render();
        return;
      }

      const btn = document.getElementById('w-next');
      btn.disabled = true;
      btn.textContent = 'Submitting…';

      try {
        const res = await api.post('/api/bookings', {
          ...form,
          expectedAudience: form.expectedAudience ? Number(form.expectedAudience) : null,
          budgetAmount: form.budgetAmount !== '' && form.budgetAmount !== null && form.budgetAmount !== undefined ? Number(form.budgetAmount) : null,
          sessionDurationMin: form.sessionDurationMin ? Number(form.sessionDurationMin) : null,
        });
        const booking = res.booking;
        showToast(`Request ${booking.reference} submitted!`, 'success');

        container.innerHTML = `
          <div class="container reveal" style="max-width:640px">
            <div class="card" style="padding:2.5rem;text-align:center">
              <span class="badge badge-success mb-1">Request Submitted</span>
              <h1 style="font-family:var(--font-display);margin:0.5rem 0">Reference ${escapeHtml(booking.reference)}</h1>
              <p class="text-muted">
                Thank you! Your request for <strong>${escapeHtml(booking.eventName)}</strong> is now in the Admin curation queue.
                We will verify speaker availability and notify <strong>${escapeHtml(booking.contactEmail || '')}</strong> with next steps.
              </p>
              <div class="flex-gap mt-3" style="justify-content:center">
                <a href="/my-bookings" class="btn btn-primary" data-link>Track in My Bookings</a>
                <a href="/speakers" class="btn btn-secondary" data-link>Browse More Speakers</a>
              </div>
            </div>
          </div>
        `;
      } catch (err) {
        if (err.status === 401 && typeof refreshAuth === 'function') {
          await refreshAuth();
          errEl.innerHTML = `<div class="alert alert-danger">Your session expired or was reset. Please <a href="/auth/login?next=${encodeURIComponent(currentUrl)}" class="btn-link" data-link>sign in again</a> to submit this request.</div>`;
        } else {
          errEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
        }
        btn.disabled = false;
        btn.textContent = 'Submit Booking Request';
      }
    });
  };

  render();
}
