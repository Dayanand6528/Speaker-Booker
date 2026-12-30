import { api } from '../api.js';
import { store } from '../store.js';
import {
  categoryLabel,
  escapeHtml,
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

  // Build map of open availability windows (strictly maintained by Admin/Speaker)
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
        <a href="/speakers" class="btn btn-ghost btn-sm" data-link>← Back to Directory</a>
        <div class="flex-gap">
          <button type="button" class="btn btn-secondary btn-sm" id="sd-save">${icons.bookmark(saved)} ${saved ? 'Saved' : 'Save to Shortlist'}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sd-compare">${icons.scale} ${compared ? '✓ Compared' : '+ Compare'}</button>
        </div>
      </div>

      <div class="detail-hero" style="background:${grad}">
        ${speakerAvatarHtml(s, 'speaker-avatar-lg')}
        <div style="flex:1;min-width:240px">
          <div class="flex-gap mb-1" style="flex-wrap:wrap">
            ${s.verified ? `<span class="badge badge-light">${icons.check} Verified Speaker</span>` : ''}
            <span class="badge badge-light">${escapeHtml([s.city, s.state, 'India'].filter(Boolean).join(', '))}</span>
            <span class="badge badge-light">${escapeHtml(s.availabilityLabel || 'Available on Request')}</span>
          </div>
          <h1>${escapeHtml(s.name)}</h1>
          <p>${escapeHtml(s.headline)}</p>
          <div class="flex-gap" style="flex-wrap:wrap;font-size:0.88rem;opacity:0.92">
            <span>${s.yearsOfExperience || 10}+ years experience</span>
            <span>• ${escapeHtml((s.languages || []).join(', ') || 'English')}</span>
            <span>• ${escapeHtml((s.eventModes || ['offline', 'online']).map((m) => m[0].toUpperCase() + m.slice(1)).join(' / '))}</span>
          </div>
        </div>
        <div>
          <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}${selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : ''}" id="sd-hero-req" class="btn btn-lg" style="background:#fff;color:#18181b" data-link>
            Request a Quotation
          </a>
        </div>
      </div>

      <div class="split-layout-wide">
        <div style="display:flex;flex-direction:column;gap:1.25rem">
          <div class="card">
            <h3 style="margin:0 0 0.65rem">Biography &amp; Introduction</h3>
            <p class="text-muted" style="margin:0;white-space:pre-line">${escapeHtml(s.longBio || s.shortBio)}</p>
            <div class="chip-row mt-2">
              ${(s.categories || []).map((c) => `<span class="badge badge-accent">${escapeHtml(categoryLabel(c))}</span>`).join('')}
            </div>
          </div>

          ${s.education ? `
          <div class="card">
            <h3 style="margin:0 0 0.5rem">Education &amp; Qualifications</h3>
            <p class="text-muted" style="margin:0">${escapeHtml(s.education)}</p>
          </div>` : ''}

          <div class="card">
            <h3 style="margin:0 0 0.75rem">Speaking Topics</h3>
            <div style="display:flex;flex-direction:column;gap:0.55rem">
              ${(s.presentationTopics || []).length
                ? s.presentationTopics.map((t, i) => `<div style="padding:0.75rem 0.95rem;border-radius:var(--radius-sm);background:var(--bg-subtle);font-weight:500"><span class="text-subtle" style="margin-right:0.5rem">0${i + 1}</span>${escapeHtml(t)}</div>`).join('')
                : '<p class="text-subtle text-sm" style="margin:0">Custom session topics prepared per event brief.</p>'}
            </div>
          </div>

          ${(s.expertiseDetails || []).length ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Areas of Expertise</h3>
            <div style="display:flex;flex-direction:column;gap:0.85rem">
              ${s.expertiseDetails.map((e) => {
                const pct = Math.min(100, Math.round(((e.yearsOfExperience || 6) / 16) * 100));
                return `
                  <div>
                    <div class="flex-between text-sm">
                      <strong>${escapeHtml(e.topic)}</strong>
                      <span class="text-subtle">${e.yearsOfExperience || '—'} yrs • ${escapeHtml(e.proficiency)}</span>
                    </div>
                    <div class="match-bar"><div class="match-bar-fill" style="width:${pct}%"></div></div>
                  </div>`;
              }).join('')}
            </div>
          </div>` : ''}

          ${(s.achievements || []).length || (s.awards || []).length ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Achievements &amp; Recognitions</h3>
            <div style="display:flex;flex-direction:column;gap:0.75rem">
              ${(s.achievements || []).map((a) => `
                <div class="flex-between" style="padding-bottom:0.65rem;border-bottom:1px solid var(--border)">
                  <div>
                    <strong>${escapeHtml(a.title)}</strong>
                    <div class="text-subtle text-sm">${escapeHtml(a.issuer || '')} ${a.date ? `• ${escapeHtml(formatDate(a.date))}` : ''}</div>
                  </div>
                  ${a.isVerified ? `<span class="badge badge-success">Verified</span>` : ''}
                </div>`).join('')}
              ${(s.awards || []).map((aw) => `<div style="padding:0.4rem 0;border-bottom:1px solid var(--border)"><strong>${escapeHtml(aw)}</strong></div>`).join('')}
            </div>
          </div>` : ''}

          ${(s.previousEngagements || []).length || (s.organizations || []).length || (s.industries || []).length ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Experience, Previous Events &amp; Industries Served</h3>
            ${(s.industries || []).length ? `<div class="mb-2"><div class="text-subtle text-sm mb-1"><strong>Industries</strong></div><div class="chip-row">${s.industries.map((x) => `<span class="tag">${escapeHtml(x)}</span>`).join('')}</div></div>` : ''}
            ${(s.organizations || []).length ? `<div class="mb-2"><div class="text-subtle text-sm mb-1"><strong>Organizations</strong></div><div class="chip-row">${s.organizations.map((x) => `<span class="tag">${escapeHtml(x)}</span>`).join('')}</div></div>` : ''}
            ${(s.previousEngagements || []).length ? `<div><div class="text-subtle text-sm mb-1"><strong>Previous Events</strong></div><ul style="margin:0;padding-left:1.2rem">${s.previousEngagements.map((x) => `<li class="text-sm text-muted">${escapeHtml(typeof x === 'string' ? x : x.title || x.event || '')}</li>`).join('')}</ul></div>` : ''}
          </div>` : ''}

          ${(s.media || []).length ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Public Media &amp; Recordings</h3>
            <div style="display:flex;flex-direction:column;gap:0.55rem">
              ${s.media.map((m) => `
                <a href="${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer" class="flex-between" style="padding:0.7rem 0.9rem;border-radius:var(--radius-sm);background:var(--bg-subtle);border:1px solid var(--border)">
                  <span><strong>${escapeHtml(m.title || m.kind)}</strong> <span class="text-subtle text-sm">(${escapeHtml(m.kind)})</span></span>
                  <span class="btn-link text-sm">Open ↗</span>
                </a>
              `).join('')}
            </div>
          </div>` : ''}

          ${(s.testimonials || []).length ? `
          <div class="card">
            <h3 style="margin:0 0 0.75rem">Client Feedback</h3>
            <div style="display:flex;flex-direction:column;gap:0.9rem">
              ${s.testimonials.map((t) => `
                <div style="padding:0.9rem;border-radius:var(--radius-sm);background:var(--bg-subtle)">
                  <div style="color:var(--accent);font-size:0.86rem">${'★'.repeat(t.rating)}</div>
                  <p class="text-sm" style="margin:0.35rem 0">"${escapeHtml(t.body)}"</p>
                  <div class="text-subtle" style="font-size:0.78rem"><strong>${escapeHtml(t.customerName)}</strong>${t.customerRole ? ` — ${escapeHtml(t.customerRole)}` : ''}</div>
                </div>`).join('')}
            </div>
          </div>` : ''}

          <div class="card" style="text-align:center;background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent)">
            <h3 style="margin:0 0 0.35rem">Interested in inviting ${escapeHtml(s.name)}?</h3>
            <p class="text-sm text-muted" style="margin:0 0 1rem">Commercial fees are shared privately inside your official quotation after admin review.</p>
            <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn btn-primary btn-lg" data-link>Request a Quotation</a>
          </div>
        </div>

        <aside style="display:flex;flex-direction:column;gap:1.25rem">
          <div class="card">
            <div class="flex-between mb-1">
              <strong style="font-size:0.9rem">Availability Indicator</strong>
              <span class="badge badge-info" style="font-size:0.7rem">${escapeHtml(s.availabilityLabel || 'On Request')}</span>
            </div>
            <div class="calendar-header">
              <button type="button" class="icon-btn" style="width:32px;height:32px" id="cal-prev" aria-label="Previous month">‹</button>
              <strong id="cal-title"></strong>
              <button type="button" class="icon-btn" style="width:32px;height:32px" id="cal-next" aria-label="Next month">›</button>
            </div>
            <div class="calendar-grid" id="cal-grid"></div>
            <div id="cal-selected-info" class="mt-2"></div>
          </div>

          <div class="card">
            <h3 style="margin:0 0 0.65rem">Profile Summary</h3>
            <div class="kv-grid">
              <div class="kv-item"><span>Languages</span><strong>${escapeHtml((s.languages || []).join(', ') || 'English')}</strong></div>
              <div class="kv-item"><span>Event Formats</span><strong>${escapeHtml((s.preferredFormats || ['Keynote', 'Workshop', 'Fireside']).join(', '))}</strong></div>
              <div class="kv-item"><span>Delivery Mode</span><strong>${escapeHtml((s.eventModes || ['offline', 'online']).map((m) => m[0].toUpperCase() + m.slice(1)).join(' / '))}</strong></div>
              <div class="kv-item"><span>Travel</span><strong>${s.travelRequired ? 'Available across India' : 'City-based (India)'}</strong></div>
              <div class="kv-item"><span>Quotation</span><strong>Prepared privately by Admin</strong></div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  `;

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
      cells.push(
        open
          ? `<button type="button" class="cal-day ${statusCls} ${sel ? 'selected' : ''}" data-cal-date="${iso}">${day}</button>`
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

    const slots = selectedDate ? slotsByDate[selectedDate] || [] : [];
    calInfoEl.innerHTML = selectedDate && slots.length
      ? `
        <div style="padding:0.85rem;border-radius:var(--radius-sm);background:var(--bg-subtle);margin-top:0.5rem">
          <div class="text-sm mb-1"><strong>${escapeHtml(formatDate(selectedDate))}</strong></div>
          ${slots.map((sl) => `<div class="flex-between text-sm" style="padding:0.2rem 0"><span class="text-muted">${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}</span><span class="badge ${(sl.status || 'AVAILABLE') === 'TENTATIVE' ? 'badge-warning' : 'badge-success'}">${escapeHtml(sl.status || 'AVAILABLE')}</span></div>`).join('')}
          <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}&date=${encodeURIComponent(selectedDate)}" class="btn btn-primary btn-sm mt-1" style="width:100%" data-link>Request Quotation for This Date</a>
        </div>`
      : `<p class="text-subtle text-sm" style="margin:0.6rem 0 0">Dates highlighted are indicative. Submit a quotation request and our team will confirm real availability.</p>`;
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
}
