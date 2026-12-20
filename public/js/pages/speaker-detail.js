import { api } from '../api.js';
import { store } from '../store.js';
import {
  categoryLabel,
  escapeHtml,
  formatCurrency,
  formatDate,
  icons,
  showToast,
  speakerAvatarHtml,
  speakerGradient,
} from '../ui.js';

export async function renderSpeakerDetail(container, { params }) {
  container.innerHTML = `<div class="container page-loading">Loading speaker profile…</div>`;
  const data = await api.get(`/api/speakers/${encodeURIComponent(params.id)}`);
  const s = data.speaker;
  const grad = speakerGradient(s.slug || s.name);
  const saved = store.isSaved(s.id);
  const compared = store.isCompared(s.id);

  // Build map of open availability windows by date
  const slotsByDate = {};
  (s.availability || []).forEach((slot) => {
    if (!slotsByDate[slot.date]) slotsByDate[slot.date] = [];
    slotsByDate[slot.date].push(slot);
  });
  const sortedDates = Object.keys(slotsByDate).sort();
  const initialDate = sortedDates[0] || '';
  const initialMonthBase = initialDate ? new Date(`${initialDate}T00:00:00Z`) : new Date();
  let calYear = initialMonthBase.getUTCFullYear();
  let calMonth = initialMonthBase.getUTCMonth();
  let selectedDate = initialDate;

  container.innerHTML = `
    <div class="container reveal">
      <div class="flex-between mb-2">
        <a href="/speakers" class="btn btn-ghost btn-sm" data-link>← Back to speakers</a>
        <div class="flex-gap">
          <button type="button" class="btn btn-secondary btn-sm" id="sd-save">${icons.bookmark(saved)} ${saved ? 'Saved' : 'Save to Shortlist'}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sd-compare">${icons.scale} ${compared ? '✓ Compared' : '+ Compare'}</button>
        </div>
      </div>

      <div class="detail-hero" style="background:${grad}">
        ${speakerAvatarHtml(s, 'speaker-avatar-lg')}
        <div style="flex:1;min-width:240px">
          <div class="flex-gap mb-1">
            ${s.verified ? `<span class="badge badge-light">${icons.check} Verified Expert</span>` : ''}
            <span class="badge badge-light">${escapeHtml([s.city, s.state, 'India'].filter(Boolean).join(', '))}</span>
            ${s.ratingCount ? `<span class="badge badge-light">★ ${Number(s.ratingAverage).toFixed(2)} (${s.ratingCount})</span>` : ''}
          </div>
          <h1>${escapeHtml(s.name)}</h1>
          <p>${escapeHtml(s.headline)}</p>
          <div class="flex-gap" style="flex-wrap:wrap">
            <strong style="font-size:1.12rem">${escapeHtml(s.feeRange)}</strong>
            ${s.hourlyRate ? `<span class="badge badge-light">${formatCurrency(s.hourlyRate, s.currency)} / hr</span>` : ''}
            <span style="opacity:.85;font-size:0.85rem">• ${s.bookingCount} confirmed engagements</span>
          </div>
        </div>
        <div>
          <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}${selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : ''}" id="sd-hero-req" class="btn btn-lg" style="background:#fff;color:#18181b" data-link>
            Request This Speaker
          </a>
        </div>
      </div>

      <div class="grid-2" style="align-items:start;grid-template-columns:1.55fr 1fr">
        <div style="display:flex;flex-direction:column;gap:1.25rem">
          <div class="card">
            <h3 style="margin:0 0 0.65rem">Biography</h3>
            <p class="text-muted" style="margin:0;white-space:pre-line">${escapeHtml(s.longBio || s.shortBio)}</p>
            <div class="chip-row mt-2">
              ${(s.categories || []).map((c) => `<span class="badge badge-accent">${escapeHtml(categoryLabel(c))}</span>`).join('')}
            </div>
          </div>

          <div class="card">
            <h3 style="margin:0 0 0.75rem">Signature Keynote Topics</h3>
            <div style="display:flex;flex-direction:column;gap:0.55rem">
              ${(s.presentationTopics || []).length
                ? s.presentationTopics.map((t, i) => `<div style="padding:0.75rem 0.95rem;border-radius:var(--radius-sm);background:var(--bg-subtle);font-weight:500"><span class="text-subtle" style="margin-right:0.5rem">0${i + 1}</span>${escapeHtml(t)}</div>`).join('')
                : '<p class="text-subtle text-sm" style="margin:0">Custom keynote topics prepared per event brief.</p>'}
            </div>
          </div>

          ${
            (s.expertiseDetails || []).length
              ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Deep Expertise</h3>
            <div style="display:flex;flex-direction:column;gap:0.85rem">
              ${s.expertiseDetails
                .map((e) => {
                  const pct = Math.min(100, Math.round(((e.yearsOfExperience || 6) / 16) * 100));
                  return `
                <div>
                  <div class="flex-between text-sm">
                    <strong>${escapeHtml(e.topic)}</strong>
                    <span class="text-subtle">${e.yearsOfExperience || '—'} yrs • ${escapeHtml(e.proficiency)}</span>
                  </div>
                  <div class="match-bar"><div class="match-bar-fill" style="width:${pct}%"></div></div>
                </div>
              `;
                })
                .join('')}
            </div>
          </div>
          `
              : ''
          }

          ${
            (s.achievements || []).length
              ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Verified Achievements</h3>
            <div style="display:flex;flex-direction:column;gap:0.75rem">
              ${s.achievements
                .map(
                  (a) => `
                <div class="flex-between" style="padding-bottom:0.65rem;border-bottom:1px solid var(--border)">
                  <div>
                    <strong>${escapeHtml(a.title)}</strong>
                    <div class="text-subtle text-sm">${escapeHtml(a.issuer || '')} ${a.date ? `• ${escapeHtml(formatDate(a.date))}` : ''}</div>
                  </div>
                  ${a.isVerified ? `<span class="badge badge-success">Verified</span>` : ''}
                </div>
              `
                )
                .join('')}
            </div>
          </div>
          `
              : ''
          }

          ${
            (s.testimonials || []).length
              ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Organizer Testimonials</h3>
            <div style="display:flex;flex-direction:column;gap:0.9rem">
              ${s.testimonials
                .map(
                  (t) => `
                <div style="padding:0.9rem;border-radius:var(--radius-sm);background:var(--bg-subtle)">
                  <div style="color:var(--accent);font-size:0.86rem">${'★'.repeat(t.rating)}</div>
                  <p class="text-sm" style="margin:0.35rem 0">"${escapeHtml(t.body)}"</p>
                  <div class="text-subtle" style="font-size:0.78rem"><strong>${escapeHtml(t.customerName)}</strong>${t.customerRole ? ` — ${escapeHtml(t.customerRole)}` : ''}</div>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
          `
              : ''
          }
        </div>

        <aside style="display:flex;flex-direction:column;gap:1.25rem">
          <!-- Interactive Monthly Availability Calendar -->
          <div class="card">
            <div class="flex-between mb-1">
              <strong style="font-size:0.9rem">Availability Calendar</strong>
              <span class="badge badge-neutral" style="font-size:0.68rem">Live</span>
            </div>
            <div class="calendar-header">
              <button type="button" class="icon-btn" style="width:32px;height:32px" id="cal-prev" aria-label="Previous month">‹</button>
              <strong id="cal-title"></strong>
              <button type="button" class="icon-btn" style="width:32px;height:32px" id="cal-next" aria-label="Next month">›</button>
            </div>
            <div class="calendar-grid" id="cal-grid"></div>
            <div id="cal-selected-info" class="mt-2"></div>
          </div>

          <!-- Interactive Fee Breakdown Estimator -->
          <div class="card">
            <h3 style="margin:0 0 0.65rem">Fee &amp; Payment Details</h3>
            ${
              s.hourlyRate || s.publicPaymentDetails
                ? `<div class="alert alert-info text-sm mb-2" style="margin-top:0">
                    ${s.hourlyRate ? `<div><strong>Charge Per Hour:</strong> ${formatCurrency(s.hourlyRate, s.currency)} / hr</div>` : ''}
                    ${s.publicPaymentDetails ? `<div style="margin-top:0.25rem;white-space:pre-line">${escapeHtml(s.publicPaymentDetails)}</div>` : ''}
                  </div>`
                : ''
            }
            <div class="field">
              <label for="est-format">Session Format</label>
              <select id="est-format" class="select">
                <option value="keynote">Keynote (60 min)</option>
                <option value="fireside_chat">Fireside Chat (45 min)</option>
                <option value="workshop">Half-Day Workshop (180 min)</option>
              </select>
            </div>
            <label class="checkbox-line mb-2">
              <input type="checkbox" id="est-travel" checked />
              <span>Include outstation travel & stay allowance (~₹25,000)</span>
            </label>
            <div style="background:var(--bg-subtle);border-radius:var(--radius-sm);padding:0.85rem;font-size:0.86rem">
              <div class="flex-between mb-1"><span class="text-muted">Estimated Fee</span><strong id="est-base">—</strong></div>
              <div class="flex-between mb-1"><span class="text-muted">Travel Estimate</span><strong id="est-travel-cost">—</strong></div>
              <div class="flex-between mb-1"><span class="text-muted">GST (18%)</span><strong id="est-gst">—</strong></div>
              <div class="flex-between" style="padding-top:0.5rem;border-top:1px solid var(--border);font-size:1rem">
                <strong>Est. Total</strong>
                <strong id="est-total" style="color:var(--accent)">—</strong>
              </div>
            </div>
            <p class="text-subtle" style="font-size:0.75rem;margin:0.65rem 0 0">Indicative estimate only. Final quote is confirmed by Admin after availability check.</p>
          </div>

          <div class="card">
            <div class="kv-grid">
              <div class="kv-item">
                <span>Languages</span>
                <strong>${escapeHtml((s.languages || []).join(', ') || 'English')}</strong>
              </div>
              <div class="kv-item">
                <span>Travel</span>
                <strong>${s.travelRequired ? 'Available across India' : 'City-based (India)'}</strong>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  `;

  // Save / Compare buttons
  document.getElementById('sd-save').addEventListener('click', (e) => {
    const nowSaved = store.toggleShortlist(s.id);
    e.currentTarget.innerHTML = `${icons.bookmark(nowSaved)} ${nowSaved ? 'Saved' : 'Save to Shortlist'}`;
    showToast(nowSaved ? `Saved ${s.name}` : `Removed ${s.name}`, 'info');
  });

  document.getElementById('sd-compare').addEventListener('click', (e) => {
    const res = store.toggleCompare(s.id);
    if (res.limitReached) {
      showToast('Compare up to 3 speakers at a time', 'error');
      return;
    }
    e.currentTarget.innerHTML = `${icons.scale} ${res.added ? '✓ Compared' : '+ Compare'}`;
  });

  // Calendar rendering
  const calTitleEl = document.getElementById('cal-title');
  const calGridEl = document.getElementById('cal-grid');
  const calInfoEl = document.getElementById('cal-selected-info');
  const heroReqEl = document.getElementById('sd-hero-req');

  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  const renderCalendar = () => {
    calTitleEl.textContent = `${MONTH_NAMES[calMonth]} ${calYear}`;
    const firstDow = new Date(Date.UTC(calYear, calMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(calYear, calMonth + 1, 0)).getUTCDate();

    const cells = DOW.map((d) => `<div class="cal-dow">${d}</div>`);
    for (let i = 0; i < firstDow; i += 1) cells.push(`<div class="cal-day empty"></div>`);
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const daySlots = slotsByDate[iso] || [];
      const open = daySlots.length > 0;
      const hasAvailable = daySlots.some((sl) => (sl.status || 'AVAILABLE') === 'AVAILABLE');
      const statusCls = open ? (hasAvailable ? 'available' : 'tentative') : '';
      const sel = iso === selectedDate;
      const titleText = open ? (hasAvailable ? 'Available' : 'Tentative — check with Admin') : '';
      cells.push(
        open
          ? `<button type="button" class="cal-day ${statusCls} ${sel ? 'selected' : ''}" data-cal-date="${iso}" title="${titleText}">${day}</button>`
          : `<div class="cal-day">${day}</div>`
      );
    }
    calGridEl.innerHTML = cells.join('');

    calGridEl.querySelectorAll('[data-cal-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedDate = btn.dataset.calDate;
        heroReqEl.setAttribute('href', `/request?speaker=${encodeURIComponent(s.slug || s.id)}&date=${encodeURIComponent(selectedDate)}`);
        renderCalendar();
      });
    });

    const legendHtml = `
      <div class="cal-legend">
        <span class="cal-legend-item"><span class="cal-legend-dot" style="background:var(--success)"></span>Available</span>
        <span class="cal-legend-item"><span class="cal-legend-dot" style="background:var(--warning)"></span>Tentative</span>
      </div>
    `;

    const slots = selectedDate ? slotsByDate[selectedDate] || [] : [];
    if (selectedDate && slots.length) {
      calInfoEl.innerHTML = `
        ${legendHtml}
        <div style="padding:0.85rem;border-radius:var(--radius-sm);background:var(--bg-subtle);margin-top:0.65rem">
          <div class="text-sm mb-1"><strong>${escapeHtml(formatDate(selectedDate))}</strong></div>
          ${slots
            .map(
              (sl) => `
            <div class="flex-between text-sm" style="padding:0.25rem 0">
              <span class="text-muted">${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)} (${escapeHtml(sl.timezone)})</span>
              <span class="badge ${(sl.status || 'AVAILABLE') === 'TENTATIVE' ? 'badge-warning' : 'badge-success'}">${escapeHtml(sl.status || 'AVAILABLE')}</span>
            </div>`
            )
            .join('')}
          <div class="text-subtle" style="font-size:0.72rem;margin:0.35rem 0 0">Published by speaker. Final booking is verified and confirmed by Admin.</div>
          <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}&date=${encodeURIComponent(selectedDate)}" class="btn btn-primary btn-sm mt-1" style="width:100%" data-link>
            Request This Date →
          </a>
        </div>
      `;
    } else {
      calInfoEl.innerHTML = `${legendHtml}<p class="text-subtle text-sm" style="margin:0.6rem 0 0">Green/amber dates are shared by the speaker. Select one or <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn-link" data-link>request a custom date</a>.</p>`;
    }
  };

  document.getElementById('cal-prev').addEventListener('click', () => {
    calMonth -= 1;
    if (calMonth < 0) { calMonth = 11; calYear -= 1; }
    renderCalendar();
  });
  document.getElementById('cal-next').addEventListener('click', () => {
    calMonth += 1;
    if (calMonth > 11) { calMonth = 0; calYear += 1; }
    renderCalendar();
  });
  renderCalendar();

  // Fee Estimator
  const formatSel = document.getElementById('est-format');
  const travelChk = document.getElementById('est-travel');
  const baseFee = Number(s.feeRangeMin || 150000);
  const MULT = { keynote: 1, fireside_chat: 0.85, workshop: 1.25 };

  const updateEstimate = () => {
    const fee = Math.round(baseFee * (MULT[formatSel.value] || 1));
    const travel = travelChk.checked ? 25000 : 0;
    const gst = Math.round((fee + travel) * 0.18);
    document.getElementById('est-base').textContent = formatCurrency(fee, s.currency);
    document.getElementById('est-travel-cost').textContent = formatCurrency(travel, s.currency);
    document.getElementById('est-gst').textContent = formatCurrency(gst, s.currency);
    document.getElementById('est-total').textContent = formatCurrency(fee + travel + gst, s.currency);
  };
  formatSel.addEventListener('change', updateEstimate);
  travelChk.addEventListener('change', updateEstimate);
  updateEstimate();
}
