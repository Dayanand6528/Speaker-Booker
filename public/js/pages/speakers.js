import { api } from '../api.js';
import { store } from '../store.js';
import { bindSpeakerCardActions } from '../components.js';
import { renderIndianStateOptions } from '../india.js';
import {
  escapeHtml,
  icons,
  renderSkeletonCards,
  renderSpeakerCard,
  speakerAvatarHtml,
} from '../ui.js';

export async function renderSpeakers(container, { query }) {
  container.innerHTML = `<div class="container"><div class="grid-3 mt-3">${renderSkeletonCards(6)}</div></div>`;

  const [catsRes, metaRes] = await Promise.all([
    api.get('/api/speakers/categories'),
    api.get('/api/speakers'),
  ]);

  const categories = catsRes.categories || [];
  const allSpeakersMeta = metaRes.speakers || [];
  store.setCachedSpeakers(allSpeakersMeta);
  const cities = metaRes.cities || [];
  const languages = metaRes.languages || [];
  const expertiseList = metaRes.expertise || [];
  const industriesList = metaRes.industries || [];

  let state = {
    search: query.get('search') || '',
    category: query.get('category') || '',
    industry: query.get('industry') || '',
    expertise: query.get('expertise') || '',
    indianState: query.get('state') || '',
    city: query.get('city') || '',
    language: query.get('language') || '',
    minExp: query.get('minExp') || '',
    eventType: query.get('eventType') || '',
    mode: query.get('mode') || '',
    availability: query.get('availability') || '',
    sort: query.get('sort') || 'popular',
    page: Math.max(1, Number(query.get('page') || 1)),
    limit: 9,
    view: 'grid',
  };

  container.innerHTML = `
    <div class="container">
      <div class="page-header">
        <div>
          <h1>Speaker <span>Directory</span></h1>
          <p>Explore verified speakers across India. Request a private quotation from any profile — no fees are displayed publicly.</p>
        </div>
        <div class="flex-gap">
          <div class="segmented" id="sp-view-toggle">
            <button type="button" data-view="grid" class="active">Grid</button>
            <button type="button" data-view="list">List</button>
          </div>
          <a href="/request" class="btn btn-primary btn-sm" data-link>Request a Quotation</a>
        </div>
      </div>

      <div class="card mb-2">
        <div class="filter-bar">
          <input type="search" id="sp-search" class="input" placeholder="Search name, topic, expertise, city, or state…" value="${escapeHtml(state.search)}" />
          <select id="sp-cat-sel" class="select" style="max-width:195px">
            <option value="">All categories</option>
            ${categories.filter((c) => c.speakerCount > 0).map((c) => `<option value="${escapeHtml(c.slug)}" ${c.slug === state.category ? 'selected' : ''}>${escapeHtml(c.name)} (${c.speakerCount})</option>`).join('')}
          </select>
          <select id="sp-industry" class="select" style="max-width:175px">
            <option value="">All industries</option>
            ${industriesList.map((i) => `<option value="${escapeHtml(i)}" ${i === state.industry ? 'selected' : ''}>${escapeHtml(i)}</option>`).join('')}
          </select>
          <select id="sp-expertise" class="select" style="max-width:185px">
            <option value="">All expertise</option>
            ${expertiseList.map((x) => `<option value="${escapeHtml(x)}" ${x === state.expertise ? 'selected' : ''}>${escapeHtml(x)}</option>`).join('')}
          </select>
          <select id="sp-state" class="select" style="max-width:185px">
            ${renderIndianStateOptions(state.indianState, { placeholder: 'All States / UTs' })}
          </select>
          <select id="sp-city" class="select" style="max-width:155px">
            <option value="">All cities</option>
            ${cities.map((c) => `<option value="${escapeHtml(c)}" ${c === state.city ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
          <select id="sp-lang" class="select" style="max-width:150px">
            <option value="">All languages</option>
            ${languages.map((l) => `<option value="${escapeHtml(l)}" ${l === state.language ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
          </select>
          <select id="sp-exp" class="select" style="max-width:160px">
            <option value="">Any experience</option>
            <option value="5" ${state.minExp === '5' ? 'selected' : ''}>5+ years</option>
            <option value="10" ${state.minExp === '10' ? 'selected' : ''}>10+ years</option>
            <option value="15" ${state.minExp === '15' ? 'selected' : ''}>15+ years</option>
          </select>
          <select id="sp-event-type" class="select" style="max-width:170px">
            <option value="">All event types</option>
            <option value="keynote" ${state.eventType === 'keynote' ? 'selected' : ''}>Keynote</option>
            <option value="conference" ${state.eventType === 'conference' ? 'selected' : ''}>Conference</option>
            <option value="workshop" ${state.eventType === 'workshop' ? 'selected' : ''}>Workshop</option>
            <option value="fireside" ${state.eventType === 'fireside' ? 'selected' : ''}>Fireside Chat</option>
            <option value="college" ${state.eventType === 'college' ? 'selected' : ''}>College / Campus</option>
            <option value="corporate" ${state.eventType === 'corporate' ? 'selected' : ''}>Corporate Summit</option>
          </select>
          <select id="sp-mode" class="select" style="max-width:155px">
            <option value="">Online &amp; Offline</option>
            <option value="offline" ${state.mode === 'offline' ? 'selected' : ''}>In-person / Offline</option>
            <option value="online" ${state.mode === 'online' ? 'selected' : ''}>Online / Virtual</option>
            <option value="hybrid" ${state.mode === 'hybrid' ? 'selected' : ''}>Hybrid</option>
          </select>
          <select id="sp-avail" class="select" style="max-width:175px">
            <option value="">Any availability</option>
            <option value="available" ${state.availability === 'available' ? 'selected' : ''}>Available</option>
            <option value="request" ${state.availability === 'request' ? 'selected' : ''}>On Request</option>
            <option value="limited" ${state.availability === 'limited' ? 'selected' : ''}>Limited Slots</option>
          </select>
          <select id="sp-sort" class="select" style="max-width:175px">
            <option value="popular" ${state.sort === 'popular' ? 'selected' : ''}>Sort: Featured</option>
            <option value="experience" ${state.sort === 'experience' ? 'selected' : ''}>Sort: Most Experienced</option>
            <option value="name" ${state.sort === 'name' ? 'selected' : ''}>Sort: Name A–Z</option>
            <option value="newest" ${state.sort === 'newest' ? 'selected' : ''}>Sort: Newest</option>
          </select>
        </div>

        <div class="flex-between mt-1">
          <div class="chip-row" id="sp-active-pills"></div>
          <button type="button" id="sp-clear" class="btn btn-ghost btn-sm">Reset Filters</button>
        </div>
      </div>

      <div class="flex-between mb-1">
        <span class="text-sm text-subtle" id="sp-count">Loading speakers…</span>
      </div>

      <div id="sp-results"></div>
      <div id="sp-pagination"></div>
    </div>
  `;

  const resultsEl = document.getElementById('sp-results');
  const paginationEl = document.getElementById('sp-pagination');
  const countEl = document.getElementById('sp-count');
  const pillsEl = document.getElementById('sp-active-pills');

  const els = {
    search: document.getElementById('sp-search'),
    category: document.getElementById('sp-cat-sel'),
    industry: document.getElementById('sp-industry'),
    expertise: document.getElementById('sp-expertise'),
    indianState: document.getElementById('sp-state'),
    city: document.getElementById('sp-city'),
    language: document.getElementById('sp-lang'),
    minExp: document.getElementById('sp-exp'),
    eventType: document.getElementById('sp-event-type'),
    mode: document.getElementById('sp-mode'),
    availability: document.getElementById('sp-avail'),
    sort: document.getElementById('sp-sort'),
  };

  const paintActivePills = () => {
    const labels = [
      ['search', state.search ? `"${state.search}"` : ''],
      ['category', state.category ? `Category: ${state.category}` : ''],
      ['industry', state.industry ? `Industry: ${state.industry}` : ''],
      ['expertise', state.expertise ? `Expertise: ${state.expertise}` : ''],
      ['indianState', state.indianState ? `State: ${state.indianState}` : ''],
      ['city', state.city ? `City: ${state.city}` : ''],
      ['language', state.language ? `Lang: ${state.language}` : ''],
      ['minExp', state.minExp ? `${state.minExp}+ yrs` : ''],
      ['eventType', state.eventType ? `Type: ${state.eventType}` : ''],
      ['mode', state.mode ? `Mode: ${state.mode}` : ''],
      ['availability', state.availability ? `Status: ${state.availability}` : ''],
    ].filter(([, label]) => Boolean(label));

    pillsEl.innerHTML = labels
      .map(([k, label]) => `<span class="chip chip-active-filter">${escapeHtml(label)} <button type="button" data-drop="${k}">×</button></span>`)
      .join('');

    pillsEl.querySelectorAll('[data-drop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.drop;
        state[k] = '';
        state.page = 1;
        if (els[k]) els[k].value = '';
        fetchAndPaint();
      });
    });
  };

  const fetchAndPaint = async () => {
    paintActivePills();
    const qs = new URLSearchParams();
    if (state.search) qs.set('search', state.search);
    if (state.category) qs.set('category', state.category);
    if (state.industry) qs.set('industry', state.industry);
    if (state.expertise) qs.set('expertise', state.expertise);
    if (state.indianState) qs.set('state', state.indianState);
    if (state.city) qs.set('city', state.city);
    if (state.language) qs.set('language', state.language);
    if (state.minExp) qs.set('minExp', state.minExp);
    if (state.eventType) qs.set('eventType', state.eventType);
    if (state.mode) qs.set('mode', state.mode);
    if (state.availability) qs.set('availability', state.availability);
    if (state.sort) qs.set('sort', state.sort);
    qs.set('page', String(state.page));
    qs.set('limit', String(state.limit));

    resultsEl.innerHTML = `<div class="grid-3">${renderSkeletonCards(3)}</div>`;
    const res = await api.get(`/api/speakers?${qs.toString()}`);
    const list = res.speakers || [];
    const pg = res.pagination || { page: 1, pages: 1, total: list.length };

    countEl.textContent = `Showing ${list.length} of ${pg.total} published speaker${pg.total === 1 ? '' : 's'}`;

    if (!list.length) {
      resultsEl.innerHTML = `<div class="card empty-state">No speakers match your filters. Try clearing a filter or <a href="/request" class="btn-link" data-link>request a custom speaker recommendation</a>.</div>`;
      paginationEl.innerHTML = '';
      return;
    }

    if (state.view === 'grid') {
      resultsEl.innerHTML = `<div class="grid-3">${list.map((s, idx) => renderSpeakerCard(s, idx)).join('')}</div>`;
    } else {
      resultsEl.innerHTML = `
        <div class="card table-wrap reveal">
          <table class="data-table">
            <thead>
              <tr><th>Speaker</th><th>Location</th><th>Languages</th><th>Experience</th><th>Availability</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${list.map((s) => {
                const saved = store.isSaved(s.id);
                const compared = store.isCompared(s.id);
                return `
                  <tr>
                    <td>
                      <div class="flex-gap">
                        ${speakerAvatarHtml(s, 'speaker-avatar-sm')}
                        <div>
                          <a href="/speakers/${escapeHtml(s.slug || s.id)}" data-link><strong>${escapeHtml(s.name)}</strong></a>
                          <div class="text-subtle" style="font-size:0.78rem">${escapeHtml(s.headline)}</div>
                        </div>
                      </div>
                    </td>
                    <td>${escapeHtml([s.city, s.state].filter(Boolean).join(', ') || 'India')}</td>
                    <td class="text-sm">${escapeHtml((s.languages || []).join(', ') || 'English')}</td>
                    <td>${s.yearsOfExperience || 10}+ yrs</td>
                    <td><span class="badge badge-info">${escapeHtml(s.availabilityLabel || 'Available on Request')}</span></td>
                    <td>
                      <div class="flex-gap">
                        <button type="button" class="btn btn-ghost btn-sm ${saved ? 'active' : ''}" data-toggle-save="${escapeHtml(s.id)}" title="Save">${icons.bookmark(saved)}</button>
                        <button type="button" class="btn btn-secondary btn-sm ${compared ? 'active' : ''}" data-toggle-compare="${escapeHtml(s.id)}">${compared ? '✓ Added' : '+ Compare'}</button>
                        <a href="/speakers/${escapeHtml(s.slug || s.id)}" class="btn btn-secondary btn-sm" data-link>View Profile</a>
                        <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn btn-primary btn-sm" data-link>Request Quote</a>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    paginationEl.innerHTML = pg.pages > 1
      ? `
        <div class="pagination-bar">
          <span class="text-sm text-subtle">Page ${pg.page} of ${pg.pages} (${pg.total} speakers)</span>
          <div class="flex-gap">
            <button type="button" class="btn btn-secondary btn-sm" id="pg-prev" ${pg.page <= 1 ? 'disabled' : ''}>← Previous</button>
            <button type="button" class="btn btn-secondary btn-sm" id="pg-next" ${pg.page >= pg.pages ? 'disabled' : ''}>Next →</button>
          </div>
        </div>
      `
      : '';

    document.getElementById('pg-prev')?.addEventListener('click', () => { state.page -= 1; fetchAndPaint(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    document.getElementById('pg-next')?.addEventListener('click', () => { state.page += 1; fetchAndPaint(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

    bindSpeakerCardActions(resultsEl);
  };

  let timer = null;
  els.search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.search = els.search.value.trim(); state.page = 1; fetchAndPaint(); }, 180);
  });

  ['category', 'industry', 'expertise', 'indianState', 'city', 'language', 'minExp', 'eventType', 'mode', 'availability', 'sort'].forEach((k) => {
    els[k].addEventListener('change', () => {
      state[k] = els[k].value;
      state.page = 1;
      fetchAndPaint();
    });
  });

  document.getElementById('sp-view-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    state.view = btn.dataset.view;
    document.querySelectorAll('#sp-view-toggle button').forEach((b) => b.classList.toggle('active', b === btn));
    fetchAndPaint();
  });

  document.getElementById('sp-clear').addEventListener('click', () => {
    Object.keys(els).forEach((k) => {
      state[k] = k === 'sort' ? 'popular' : '';
      els[k].value = state[k];
    });
    state.page = 1;
    fetchAndPaint();
  });

  await fetchAndPaint();
}
