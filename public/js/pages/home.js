import { api } from '../api.js';
import { store } from '../store.js';
import { bindSpeakerCardActions } from '../components.js';
import { renderIndianStateOptions } from '../india.js';
import {
  animateCounters,
  categoryLabel,
  escapeHtml,
  formatCurrency,
  renderSkeletonCards,
  renderSpeakerCard,
  speakerAvatarHtml,
} from '../ui.js';

export async function renderHome(container) {
  container.innerHTML = `<div class="container"><div class="grid-3 mt-3">${renderSkeletonCards(3)}</div></div>`;

  const [speakersRes, catsRes, testimonialsRes] = await Promise.all([
    api.get('/api/speakers'),
    api.get('/api/speakers/categories'),
    api.get('/api/testimonials'),
  ]);

  const allSpeakers = speakersRes.speakers || [];
  store.setCachedSpeakers(allSpeakers);
  const categories = (catsRes.categories || []).filter((c) => c.speakerCount > 0);
  const testimonials = (testimonialsRes.testimonials || []).slice(0, 3);
  const tedxSpeakers = allSpeakers.filter((s) => s.isTedxSpeaker);
  const totalEngagements = allSpeakers.reduce((sum, s) => sum + (s.bookingCount || 0), 0);

  // Exact 6-step structuring mandated by project owner
  const steps = [
    ['1', 'Customer explores speakers', 'Views verified public profiles and expertise.'],
    ['2', 'Customer submits a request', 'Provides event requirements, date, budget, and preferences.'],
    ['3', 'You review the request', 'Personally evaluate the requirement and contact the relevant speaker.'],
    ['4', 'You allocate the speaker', 'Confirm availability, session terms, and final price.'],
    ['5', 'Customer makes payment', 'Secure payment processing and server-side verification.'],
    ['6', 'You confirm the booking', 'Final approval — Official confirmation, invoice, and event details.'],
  ];

  container.innerHTML = `
    <div class="container">
      <section class="hero">
        <div class="container">
          <h1>Book <span>extraordinary</span> speakers with human curation.</h1>
          <p>
            Connect colleges, enterprises, and event organizers with verified experts, mentors, and conference speakers.
            Every booking is personally reviewed, allocated, and confirmed by our Admin.
          </p>
          <div class="hero-actions">
            <a href="/speakers" class="btn btn-primary btn-lg" data-link>Browse Verified Speakers</a>
            <a href="/request" class="btn btn-secondary btn-lg" data-link>Find the Right Speaker</a>
          </div>

          <div class="stats-strip">
            <div class="stats-strip-item">
              <strong data-count-to="${allSpeakers.length}" data-suffix="+">0</strong>
              <span>Verified Experts</span>
            </div>
            <div class="stats-strip-item">
              <strong data-count-to="${totalEngagements}" data-suffix="+">0</strong>
              <span>Confirmed Talks</span>
            </div>
            <div class="stats-strip-item">
              <strong data-count-to="12">0</strong>
              <span>Curated Categories</span>
            </div>
            <div class="stats-strip-item">
              <strong data-count-to="100" data-suffix="%">0</strong>
              <span>Admin-Approved</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Exact 6-Step Structuring -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>How Our Curated Booking Process Works</h2>
            <p>The platform administrator is the sole authority to allocate speakers and confirm every booking.</p>
          </div>
        </div>
        <div class="workflow-grid">
          ${steps
            .map(
              ([num, title, desc]) => `
            <div class="workflow-step">
              <div class="workflow-num">${num}</div>
              <h4>${escapeHtml(title)}</h4>
              <p>${escapeHtml(desc)}</p>
              ${num === '6' ? `<span class="badge badge-success mt-1">Final approval</span>` : ''}
            </div>
          `
            )
            .join('')}
        </div>
      </section>

      <!-- Interactive Smart Speaker Matcher -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Smart Speaker Matcher &amp; Budget Estimator</h2>
            <p>Preview relevant candidates in real time — final allocation is always made by the administrator.</p>
          </div>
        </div>
        <div class="matcher-card">
          <div class="matcher-grid">
            <div>
              <div class="form-row">
                <div class="field">
                  <label for="m-cat">Category / Domain</label>
                  <select id="m-cat" class="select">
                    <option value="">Any category</option>
                    ${categories.map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="m-topic">Specific Topic / Expertise</label>
                  <select id="m-topic" class="select">
                    <option value="">Any topic</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <div class="flex-between" style="gap:0.75rem;margin-bottom:0.35rem;flex-wrap:wrap">
                  <label for="m-budget" style="margin:0">Target Fee Ceiling: <strong id="m-budget-val" style="color:var(--accent)">₹2,50,000</strong></label>
                  <input id="m-budget-input" type="number" min="0" step="any" inputmode="decimal" class="input" placeholder="No limit" aria-label="Exact target budget in INR" style="max-width:155px;padding:0.3rem 0.55rem;font-size:0.86rem" />
                </div>
                <input id="m-budget" type="range" min="0" max="500000" step="1" value="250000" class="range-slider" />
                <div class="flex-between text-subtle" style="font-size:0.74rem"><span id="m-budget-min-lbl">₹0</span><span id="m-budget-max-lbl">₹5,00,000+ (No limit)</span></div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="m-format">Format</label>
                  <select id="m-format" class="select">
                    <option value="keynote">Keynote (1.0×)</option>
                    <option value="fireside_chat">Fireside Chat (0.85×)</option>
                    <option value="workshop">Workshop (1.25×)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="m-state">Preferred State / UT (India)</label>
                  <select id="m-state" class="select">
                    ${renderIndianStateOptions('', { placeholder: 'Any Indian State / UT' })}
                  </select>
                </div>
              </div>
              <div class="card" style="background:var(--accent-soft);border-color:transparent;padding:0.9rem">
                <div class="flex-between">
                  <span class="text-sm" style="font-weight:600;color:var(--accent)">Est. Total (incl. 18% GST)</span>
                  <strong id="m-total-gst" style="font-size:1.15rem;color:var(--accent)">—</strong>
                </div>
              </div>
            </div>
            <div>
              <div class="flex-between mb-1">
                <strong class="text-sm" id="m-match-heading">Top Live Matches</strong>
                <a href="/speakers" id="m-see-all" class="btn-link text-sm" data-link>See all matching →</a>
              </div>
              <div id="m-results" style="display:flex;flex-direction:column;gap:0.65rem"></div>
            </div>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <div>
            <h2>Explore by Category</h2>
            <p>Discover curated domains across technology, science, leadership, wellness, arts, and policy.</p>
          </div>
          <a href="/speakers" class="btn btn-ghost btn-sm" data-link>View all speakers →</a>
        </div>
        <div class="chip-row">
          ${categories
            .map(
              (c) => `
            <a href="/speakers?category=${encodeURIComponent(c.slug)}" class="chip" data-link>
              ${escapeHtml(c.name)} <span class="text-subtle">(${c.speakerCount})</span>
            </a>
          `
            )
            .join('')}
        </div>
      </section>

      ${
        tedxSpeakers.length
          ? `
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Conference &amp; TEDx Highlights</h2>
            <p>Speakers with independently verified conference and TEDx speaking experience.</p>
          </div>
          <a href="/speakers?tedx=true" class="btn btn-secondary btn-sm" data-link>View TEDx Speakers</a>
        </div>
        <div class="grid-3">
          ${tedxSpeakers.slice(0, 3).map((s, i) => renderSpeakerCard(s, i)).join('')}
        </div>
        <p class="text-subtle text-sm mt-1">
          <em>Disclaimer: Speaker Booker is an independent bureau and is not affiliated with or endorsed by TED or TEDx.</em>
        </p>
      </section>
      `
          : ''
      }

      <section class="section">
        <div class="section-head">
          <div>
            <h2>Featured Verified Speakers</h2>
            <p>Save candidates to your shortlist or click <strong>+ Compare</strong> to compare up to 3 side-by-side.</p>
          </div>
          <a href="/speakers" class="btn btn-secondary btn-sm" data-link>See full directory</a>
        </div>
        <div class="grid-3" id="home-featured-grid">
          ${allSpeakers.slice(0, 6).map((s, idx) => renderSpeakerCard(s, idx)).join('')}
        </div>
      </section>

      ${
        testimonials.length
          ? `
      <section class="section">
        <div class="section-head">
          <div>
            <h2>What Event Organizers Say</h2>
            <p>Published only with explicit speaker and customer consent.</p>
          </div>
        </div>
        <div class="grid-3">
          ${testimonials
            .map(
              (t) => `
            <div class="card">
              <div class="mb-1" style="color:var(--accent);font-size:0.95rem">${'★'.repeat(t.rating)}</div>
              <p class="text-sm" style="margin:0 0 1rem">"${escapeHtml(t.body)}"</p>
              <div>
                <strong class="text-sm">${escapeHtml(t.customerName)}</strong>
                <div class="text-subtle" style="font-size:0.78rem">${escapeHtml(t.customerRole || '')}</div>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </section>
      `
          : ''
      }

      <section class="section">
        <div class="card" style="padding:2.5rem;text-align:center;background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent)">
          <h2 style="font-family:var(--font-display);margin:0 0 0.5rem;font-size:2rem">Need help finding the right expert?</h2>
          <p class="text-muted" style="max-width:540px;margin:0 auto 1.5rem">
            Tell us about your event, college fest, summit, or executive offsite. Our curator personally recommends the ideal match.
          </p>
          <a href="/request" class="btn btn-primary btn-lg" data-link>Find the Right Speaker →</a>
        </div>
      </section>
    </div>
  `;

  animateCounters(container);
  bindSpeakerCardActions(container);

  const catEl = document.getElementById('m-cat');
  const topicEl = document.getElementById('m-topic');
  const budgetEl = document.getElementById('m-budget');
  const budgetInputEl = document.getElementById('m-budget-input');
  const budgetValEl = document.getElementById('m-budget-val');
  const budgetMinLbl = document.getElementById('m-budget-min-lbl');
  const budgetMaxLbl = document.getElementById('m-budget-max-lbl');
  const formatEl = document.getElementById('m-format');
  const stateEl = document.getElementById('m-state');
  const totalGstEl = document.getElementById('m-total-gst');
  const matchHeadingEl = document.getElementById('m-match-heading');
  const seeAllEl = document.getElementById('m-see-all');
  const resultsEl = document.getElementById('m-results');
  const FORMAT_MULT = { keynote: 1, fireside_chat: 0.85, workshop: 1.25 };

  // Slider spans ₹0 → dynamic speaker ceiling with step=1; exact input accepts ANY number ≥ 0 (no upper limit)
  const speakerFees = allSpeakers.map((s) => Number(s.feeRangeMax || s.feeRangeMin || 0)).filter((n) => n > 0);
  const dynMinFee = 0;
  const dynMaxFee = speakerFees.length ? Math.max(500000, Math.ceil((Math.max(...speakerFees) * 1.25) / 10000) * 10000) : 500000;
  let customBudget = 260000;
  if (customBudget > dynMaxFee) customBudget = dynMaxFee;
  budgetEl.min = String(dynMinFee);
  budgetEl.max = String(dynMaxFee);
  budgetEl.step = '1';
  budgetEl.value = String(customBudget);
  if (budgetInputEl) budgetInputEl.value = String(customBudget);
  if (budgetMinLbl) budgetMinLbl.textContent = formatCurrency(0);
  if (budgetMaxLbl) budgetMaxLbl.textContent = `${formatCurrency(dynMaxFee)}+ (No limit)`;

  const getSpeakerTopics = (s) => {
    const out = new Set();
    (s.presentationTopics || []).forEach((t) => { if (t) out.add(t); });
    (s.expertise || []).forEach((t) => { if (t) out.add(t); });
    return [...out];
  };

  const populateTopicOptions = () => {
    const selectedCat = catEl.value;
    const prevTopic = topicEl.value;
    const topicSet = new Set();
    allSpeakers
      .filter((s) => !selectedCat || (s.categories || []).includes(selectedCat))
      .forEach((s) => getSpeakerTopics(s).forEach((t) => topicSet.add(t)));
    const sorted = [...topicSet].sort((a, b) => a.localeCompare(b));
    topicEl.innerHTML = `<option value="">Any topic</option>${sorted.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('')}`;
    if (prevTopic && topicSet.has(prevTopic)) topicEl.value = prevTopic;
  };

  const updateMatches = () => {
    const budget = customBudget;
    const cat = catEl.value;
    const topic = topicEl.value;
    const format = formatEl.value;
    const chosenState = stateEl.value;
    const mult = FORMAT_MULT[format] || 1;
    budgetValEl.textContent = budget === null ? 'No limit' : formatCurrency(budget);

    const qs = new URLSearchParams();
    if (cat) {
      const catObj = categories.find((c) => c.code === cat);
      qs.set('category', catObj?.slug || cat);
    }
    if (topic) qs.set('topic', topic);
    if (chosenState) qs.set('state', chosenState);
    if (budget !== null) qs.set('maxFee', String(Math.round((budget / mult) * 100) / 100));
    seeAllEl.setAttribute('href', `/speakers${qs.toString() ? `?${qs.toString()}` : ''}`);

    const evaluateSpeaker = (s) => {
      const estFee = Math.round(Number(s.feeRangeMin || 150000) * mult);
      const spTopics = getSpeakerTopics(s).map((t) => t.toLowerCase());
      const matchesCat = !cat || (s.categories || []).includes(cat);
      const matchesTopic = !topic || spTopics.some((t) => t === topic.toLowerCase() || t.includes(topic.toLowerCase()));
      const matchesState = !chosenState || Boolean(s.state && s.state.toLowerCase() === chosenState.toLowerCase());
      const matchesBudget = budget === null || estFee <= budget;
      const exactMatch = matchesCat && matchesTopic && matchesState && matchesBudget;

      let score = 45;
      score += matchesCat ? (cat ? 24 : 12) : -18;
      score += matchesTopic ? (topic ? 20 : 8) : -16;
      score += matchesBudget ? 14 : -Math.min(26, Math.round((estFee - budget) / 15000));
      if (chosenState) score += matchesState ? 12 : -14;
      score += Math.round(((s.ratingAverage || 4.5) - 4.5) * 14);
      score = Math.max(18, Math.min(99, score));
      return { s, estFee, score, exactMatch, matchesCat, matchesTopic, matchesState, matchesBudget };
    };

    const allScored = allSpeakers.map(evaluateSpeaker).sort((a, b) => Number(b.exactMatch) - Number(a.exactMatch) || b.score - a.score);
    const exactMatches = allScored.filter((x) => x.exactMatch);
    const showingExact = exactMatches.length > 0;
    const displayList = (showingExact ? exactMatches : allScored).slice(0, 3);

    matchHeadingEl.textContent = showingExact
      ? `${exactMatches.length} Exact Match${exactMatches.length === 1 ? '' : 'es'} (Topic + State + Budget)`
      : 'No Exact Match — Closest Alternatives';

    totalGstEl.textContent = displayList[0] ? formatCurrency(Math.round(displayList[0].estFee * 1.18)) : '—';

    if (!displayList.length) {
      resultsEl.innerHTML = `<div class="empty-state" style="padding:1rem">No published speakers available yet.</div>`;
      return;
    }

    const reqQuery = (s) => {
      const p = new URLSearchParams({ speaker: s.slug || s.id, format });
      if (chosenState) p.set('state', chosenState);
      if (budget !== null) p.set('budget', String(budget));
      return p.toString();
    };

    resultsEl.innerHTML = displayList
      .map(
        ({ s, estFee, score, exactMatch }) => `
      <div class="matcher-result-item">
        ${speakerAvatarHtml(s, 'speaker-avatar-sm')}
        <div style="flex:1;min-width:0">
          <div class="flex-between" style="gap:0.4rem">
            <a href="/speakers/${escapeHtml(s.slug || s.id)}" data-link><strong>${escapeHtml(s.name)}</strong></a>
            <span class="badge ${exactMatch ? 'badge-success' : 'badge-accent'}">${exactMatch ? `${score}% Exact` : `${score}% Close`}</span>
          </div>
          <div class="text-subtle" style="font-size:0.78rem">${escapeHtml(categoryLabel((s.categories || [])[0] || 'OTHER'))} • ${escapeHtml([s.city, s.state].filter(Boolean).join(', ') || 'India')} • Est. ${formatCurrency(estFee)}</div>
          <div class="match-bar"><div class="match-bar-fill" style="width:${score}%"></div></div>
        </div>
        <a href="/request?${reqQuery(s)}" class="btn btn-primary btn-sm" data-link>Request</a>
      </div>
    `
      )
      .join('');
  };

  populateTopicOptions();
  catEl.addEventListener('change', () => { populateTopicOptions(); updateMatches(); });
  budgetEl.addEventListener('input', () => {
    const val = Number(budgetEl.value);
    if (val >= dynMaxFee) {
      customBudget = null;
      if (budgetInputEl) budgetInputEl.value = '';
    } else {
      customBudget = val;
      if (budgetInputEl) budgetInputEl.value = String(val);
    }
    updateMatches();
  });
  budgetInputEl?.addEventListener('input', () => {
    const raw = budgetInputEl.value.trim();
    if (raw === '') {
      customBudget = null;
      budgetEl.value = String(dynMaxFee);
    } else {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        customBudget = parsed;
        budgetEl.value = String(Math.min(dynMaxFee, parsed));
      }
    }
    updateMatches();
  });
  [topicEl, formatEl, stateEl].forEach((el) => {
    el.addEventListener('input', updateMatches);
    el.addEventListener('change', updateMatches);
  });
  updateMatches();
}
