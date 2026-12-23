import { api } from '../api.js';
import { store } from '../store.js';
import { bindSpeakerCardActions } from '../components.js';
import { renderIndianStateOptions } from '../india.js';
import {
  escapeHtml,
  formatCurrency,
  icons,
  renderSkeletonCards,
  renderSpeakerCard,
  speakerAvatarHtml,
} from '../ui.js';

export async function renderSpeakers(container, { query }) {
  container.innerHTML = `<div class="container"><div class="grid-3 mt-3">${renderSkeletonCards(6)}</div></div>`;

  const [catsRes, allRes] = await Promise.all([
    api.get('/api/speakers/categories'),
    api.get('/api/speakers'),
  ]);

  const allSpeakers = allRes.speakers || [];
  store.setCachedSpeakers(allSpeakers);
  const categories = catsRes.categories || [];
  const cities = allRes.cities || [];
  const languages = allRes.languages || [];
  const minAvailableFee = 0;
  const maxAvailableFee = Math.max(400000, ...allSpeakers.map((s) => Number(s.feeRangeMax || s.feeRangeMin || 0)));
  const rawMaxFeeParam = query.get('maxFee');
  const qMaxFee = rawMaxFeeParam !== null && rawMaxFeeParam !== '' ? Number(rawMaxFeeParam) : NaN;

  const getSpeakerTopics = (s) => {
    const out = new Set();
    (s.presentationTopics || []).forEach((t) => { if (t) out.add(t); });
    (s.expertise || []).forEach((t) => { if (t) out.add(t); });
    return [...out];
  };

  let state = {
    category: query.get('category') || '',
    topic: query.get('topic') || '',
    search: query.get('search') || '',
    indianState: query.get('state') || '',
    city: query.get('city') || '',
    language: query.get('language') || '',
    minExp: 0,
    maxFee: Number.isFinite(qMaxFee) && qMaxFee >= 0 ? qMaxFee : null,
    tedxOnly: query.get('tedx') === 'true',
    verifiedOnly: false,
    sort: 'rating',
    view: 'grid',
  };

  container.innerHTML = `
    <div class="container">
      <div class="page-header">
        <div>
          <h1>Verified <span>Speakers</span></h1>
          <p>Filter, sort, quick-view, save to your shortlist, or compare up to 3 speakers side-by-side.</p>
        </div>
        <div class="flex-gap">
          <div class="segmented" id="sp-view-toggle">
            <button type="button" data-view="grid" class="active">Grid</button>
            <button type="button" data-view="list">List</button>
          </div>
          <a href="/request" class="btn btn-primary btn-sm" data-link>+ Custom Match</a>
        </div>
      </div>

      <div class="card mb-2">
        <div class="filter-bar">
          <input type="search" id="sp-search" class="input" placeholder="Search name, topic, expertise, city, or state…" value="${escapeHtml(state.search)}" />
          <select id="sp-topic" class="select" style="max-width:210px">
            <option value="">All topics &amp; expertise</option>
          </select>
          <select id="sp-state" class="select" style="max-width:190px">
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
          <select id="sp-sort" class="select" style="max-width:175px">
            <option value="rating">Sort: Top Rated</option>
            <option value="bookings">Sort: Most Booked</option>
            <option value="fee_asc">Sort: Fee Low → High</option>
            <option value="fee_desc">Sort: Fee High → Low</option>
            <option value="name">Sort: Name A–Z</option>
          </select>
          <label class="checkbox-card" style="padding:0.48rem 0.68rem">
            <input type="checkbox" id="sp-tedx" ${state.tedxOnly ? 'checked' : ''} />
            <span>TEDx</span>
          </label>
          <label class="checkbox-card" style="padding:0.48rem 0.68rem">
            <input type="checkbox" id="sp-verified" />
            <span>Verified only</span>
          </label>
        </div>

        <div class="flex-between mb-1" style="gap:1rem">
          <div style="flex:1;min-width:240px;max-width:440px">
            <div class="flex-between text-subtle" style="font-size:0.78rem;margin-bottom:0.3rem;gap:0.75rem;flex-wrap:wrap">
              <span>Max Starting Fee: <strong id="sp-fee-val" style="color:var(--text)">${state.maxFee === null ? 'No limit' : formatCurrency(state.maxFee)}</strong></span>
              <input type="number" id="sp-fee-input" class="input" min="0" step="any" inputmode="decimal" placeholder="No limit" value="${state.maxFee === null ? '' : escapeHtml(String(state.maxFee))}" aria-label="Exact max starting fee in INR" style="max-width:145px;padding:0.24rem 0.5rem;font-size:0.82rem" />
            </div>
            <input type="range" id="sp-fee" class="range-slider" min="${minAvailableFee}" max="${maxAvailableFee}" step="1" value="${state.maxFee === null ? maxAvailableFee : Math.min(maxAvailableFee, state.maxFee)}" />
            <div class="flex-between text-subtle" style="font-size:0.72rem"><span>₹0</span><span>${formatCurrency(maxAvailableFee)}+ (No limit)</span></div>
          </div>
          <button type="button" id="sp-clear" class="btn btn-ghost btn-sm">Reset Filters</button>
        </div>

        <div class="chip-row mt-1" id="sp-cats">
          <button type="button" class="chip ${!state.category ? 'active' : ''}" data-cat="">All categories</button>
          ${categories
            .filter((c) => c.speakerCount > 0)
            .map(
              (c) => `
            <button type="button" class="chip ${state.category === c.slug ? 'active' : ''}" data-cat="${escapeHtml(c.slug)}">
              ${escapeHtml(c.name)} (${c.speakerCount})
            </button>
          `
            )
            .join('')}
        </div>
      </div>

      <div class="flex-between mb-1">
        <span class="text-sm text-subtle" id="sp-count"></span>
        <div class="chip-row" id="sp-active-pills"></div>
      </div>

      <div id="sp-results"></div>
    </div>
  `;

  const resultsEl = document.getElementById('sp-results');
  const countEl = document.getElementById('sp-count');
  const pillsEl = document.getElementById('sp-active-pills');
  const searchInput = document.getElementById('sp-search');
  const topicSelect = document.getElementById('sp-topic');
  const stateSelect = document.getElementById('sp-state');
  const citySelect = document.getElementById('sp-city');
  const langSelect = document.getElementById('sp-lang');
  const sortSelect = document.getElementById('sp-sort');
  const tedxCheck = document.getElementById('sp-tedx');
  const verifiedCheck = document.getElementById('sp-verified');
  const feeSlider = document.getElementById('sp-fee');
  const feeInput = document.getElementById('sp-fee-input');
  const feeVal = document.getElementById('sp-fee-val');

  const populateTopics = () => {
    const catObj = state.category ? categories.find((c) => c.slug === state.category || c.code === state.category) : null;
    const code = catObj?.code || state.category;
    const topicSet = new Set();
    allSpeakers
      .filter((s) => !code || (s.categories || []).includes(code))
      .forEach((s) => getSpeakerTopics(s).forEach((t) => topicSet.add(t)));
    if (state.topic && !topicSet.has(state.topic)) topicSet.add(state.topic);
    const sorted = [...topicSet].sort((a, b) => a.localeCompare(b));
    topicSelect.innerHTML = `<option value="">All topics &amp; expertise</option>${sorted.map((t) => `<option value="${escapeHtml(t)}" ${t === state.topic ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}`;
  };

  const getFiltered = () => {
    let list = [...allSpeakers];
    if (state.category) {
      const catObj = categories.find((c) => c.slug === state.category || c.code === state.category);
      const code = catObj?.code || state.category;
      list = list.filter((s) => (s.categories || []).includes(code));
    }
    if (state.topic) {
      const qTopic = state.topic.toLowerCase();
      list = list.filter((s) => getSpeakerTopics(s).some((t) => t.toLowerCase() === qTopic || t.toLowerCase().includes(qTopic)));
    }
    if (state.indianState) {
      list = list.filter((s) => (s.state || '').toLowerCase() === state.indianState.toLowerCase());
    }
    if (state.city) {
      list = list.filter((s) => (s.city || '').toLowerCase() === state.city.toLowerCase());
    }
    if (state.language) {
      list = list.filter((s) => (s.languages || []).some((l) => l.toLowerCase() === state.language.toLowerCase()));
    }
    if (state.tedxOnly) {
      list = list.filter((s) => s.isTedxSpeaker);
    }
    if (state.verifiedOnly) {
      list = list.filter((s) => s.verified);
    }
    if (state.maxFee !== null) {
      list = list.filter((s) => Number(s.feeRangeMin || 0) <= state.maxFee);
    }
    if (state.search) {
      const q = state.search.toLowerCase();
      list = list.filter((s) =>
        `${s.name} ${s.headline} ${s.shortBio} ${(s.expertise || []).join(' ')} ${(s.presentationTopics || []).join(' ')} ${s.city || ''} ${s.state || ''}`
          .toLowerCase()
          .includes(q)
      );
    }
    switch (state.sort) {
      case 'bookings':
        list.sort((a, b) => (b.bookingCount || 0) - (a.bookingCount || 0));
        break;
      case 'fee_asc':
        list.sort((a, b) => (a.feeRangeMin || 0) - (b.feeRangeMin || 0));
        break;
      case 'fee_desc':
        list.sort((a, b) => (b.feeRangeMin || 0) - (a.feeRangeMin || 0));
        break;
      case 'name':
        list.sort((a, b) => a.name.localeCompare(b.name));
        break;
      default:
        list.sort((a, b) => (b.ratingAverage || 0) - (a.ratingAverage || 0));
    }
    return list;
  };

  const paintActivePills = () => {
    const pills = [];
    if (state.category) pills.push(['category', `Category: ${state.category}`]);
    if (state.topic) pills.push(['topic', `Topic: ${state.topic}`]);
    if (state.indianState) pills.push(['indianState', `State: ${state.indianState}`]);
    if (state.city) pills.push(['city', `City: ${state.city}`]);
    if (state.language) pills.push(['language', `Language: ${state.language}`]);
    if (state.tedxOnly) pills.push(['tedxOnly', 'TEDx']);
    if (state.verifiedOnly) pills.push(['verifiedOnly', 'Verified only']);
    if (state.maxFee !== null) pills.push(['maxFee', `≤ ${formatCurrency(state.maxFee)}`]);
    if (state.search) pills.push(['search', `"${state.search}"`]);

    pillsEl.innerHTML = pills
      .map(([k, label]) => `<span class="chip chip-active-filter">${escapeHtml(label)} <button type="button" data-drop="${k}">×</button></span>`)
      .join('');

    pillsEl.querySelectorAll('[data-drop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.drop;
        if (k === 'category') { state.category = ''; populateTopics(); }
        if (k === 'topic') { state.topic = ''; topicSelect.value = ''; }
        if (k === 'indianState') { state.indianState = ''; stateSelect.value = ''; }
        if (k === 'city') { state.city = ''; citySelect.value = ''; }
        if (k === 'language') { state.language = ''; langSelect.value = ''; }
        if (k === 'tedxOnly') { state.tedxOnly = false; tedxCheck.checked = false; }
        if (k === 'verifiedOnly') { state.verifiedOnly = false; verifiedCheck.checked = false; }
        if (k === 'maxFee') { state.maxFee = null; feeSlider.value = String(maxAvailableFee); if (feeInput) feeInput.value = ''; feeVal.textContent = 'No limit'; }
        if (k === 'search') { state.search = ''; searchInput.value = ''; }
        document.querySelectorAll('#sp-cats .chip').forEach((el) => el.classList.toggle('active', el.dataset.cat === state.category));
        paint();
      });
    });
  };

  const paint = () => {
    const list = getFiltered();
    countEl.textContent = `${list.length} of ${allSpeakers.length} verified speakers`;
    paintActivePills();

    if (!list.length) {
      resultsEl.innerHTML = `<div class="card empty-state">No speakers match your filters. Try adjusting the fee slider or <a href="/request" class="btn-link" data-link>submit a custom request</a>.</div>`;
      return;
    }

    if (state.view === 'grid') {
      resultsEl.innerHTML = `<div class="grid-3">${list.map((s, idx) => renderSpeakerCard(s, idx)).join('')}</div>`;
    } else {
      resultsEl.innerHTML = `
        <div class="card table-wrap reveal">
          <table class="data-table">
            <thead><tr><th>Speaker</th><th>Location</th><th>Rating</th><th>Talks</th><th>Fee Range</th><th>Actions</th></tr></thead>
            <tbody>
              ${list
                .map((s) => {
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
                  <td><strong>★ ${Number(s.ratingAverage || 0).toFixed(2)}</strong></td>
                  <td>${s.bookingCount || 0}</td>
                  <td><strong>${escapeHtml(s.feeRange)}</strong></td>
                  <td>
                    <div class="flex-gap">
                      <button type="button" class="btn btn-ghost btn-sm" data-quick-view="${escapeHtml(s.slug || s.id)}" title="Quick view">${icons.eye}</button>
                      <button type="button" class="btn btn-ghost btn-sm ${saved ? 'active' : ''}" data-toggle-save="${escapeHtml(s.id)}" title="Save">${icons.bookmark(saved)}</button>
                      <button type="button" class="btn btn-secondary btn-sm ${compared ? 'active' : ''}" data-toggle-compare="${escapeHtml(s.id)}">${compared ? '✓ Added' : '+ Compare'}</button>
                      <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn btn-primary btn-sm" data-link>Request</a>
                    </div>
                  </td>
                </tr>
              `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    }
    bindSpeakerCardActions(resultsEl);
  };

  populateTopics();
  paint();

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = searchInput.value.trim();
      paint();
    }, 150);
  });
  topicSelect.addEventListener('change', () => { state.topic = topicSelect.value; paint(); });
  stateSelect.addEventListener('change', () => { state.indianState = stateSelect.value; paint(); });
  citySelect.addEventListener('change', () => { state.city = citySelect.value; paint(); });
  langSelect.addEventListener('change', () => { state.language = langSelect.value; paint(); });
  tedxCheck.addEventListener('change', () => { state.tedxOnly = tedxCheck.checked; paint(); });
  sortSelect.addEventListener('change', () => { state.sort = sortSelect.value; paint(); });
  verifiedCheck.addEventListener('change', () => { state.verifiedOnly = verifiedCheck.checked; paint(); });
  feeSlider.addEventListener('input', () => {
    const val = Number(feeSlider.value);
    if (val >= maxAvailableFee) {
      state.maxFee = null;
      if (feeInput) feeInput.value = '';
      feeVal.textContent = 'No limit';
    } else {
      state.maxFee = val;
      if (feeInput) feeInput.value = String(val);
      feeVal.textContent = formatCurrency(val);
    }
    paint();
  });
  feeInput?.addEventListener('input', () => {
    const raw = feeInput.value.trim();
    if (raw === '') {
      state.maxFee = null;
      feeSlider.value = String(maxAvailableFee);
      feeVal.textContent = 'No limit';
    } else {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        state.maxFee = parsed;
        feeSlider.value = String(Math.min(maxAvailableFee, parsed));
        feeVal.textContent = formatCurrency(parsed);
      }
    }
    paint();
  });

  document.getElementById('sp-view-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    state.view = btn.dataset.view;
    document.querySelectorAll('#sp-view-toggle button').forEach((b) => b.classList.toggle('active', b === btn));
    paint();
  });

  document.getElementById('sp-cats').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.category = btn.dataset.cat || '';
    state.topic = '';
    populateTopics();
    document.querySelectorAll('#sp-cats .chip').forEach((el) => el.classList.toggle('active', el === btn));
    paint();
  });

  document.getElementById('sp-clear').addEventListener('click', () => {
    state = { ...state, category: '', topic: '', search: '', indianState: '', city: '', language: '', tedxOnly: false, maxFee: null, verifiedOnly: false, sort: 'rating' };
    searchInput.value = '';
    populateTopics();
    topicSelect.value = '';
    stateSelect.value = '';
    citySelect.value = '';
    langSelect.value = '';
    tedxCheck.checked = false;
    sortSelect.value = 'rating';
    verifiedCheck.checked = false;
    feeSlider.value = String(maxAvailableFee);
    if (feeInput) feeInput.value = '';
    feeVal.textContent = 'No limit';
    document.querySelectorAll('#sp-cats .chip').forEach((el, idx) => el.classList.toggle('active', idx === 0));
    paint();
  });
}
