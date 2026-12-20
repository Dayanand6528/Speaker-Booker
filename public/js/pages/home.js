import { api } from '../api.js';
import { store } from '../store.js';
import { bindSpeakerCardActions } from '../components.js';
import { renderIndianStateOptions } from '../india.js';
import {
  animateCounters,
  categoryLabel,
  escapeHtml,
  formatCurrency,
  icons,
  openModal,
  renderSkeletonCards,
  renderSpeakerCard,
  showToast,
  speakerAvatarHtml,
} from '../ui.js';

export async function renderHome(container, { user } = {}) {
  const isAdmin = Boolean(user?.roles?.includes('SUPER_ADMIN'));
  container.innerHTML = `<div class="container"><div class="grid-3 mt-3">${renderSkeletonCards(3)}</div></div>`;

  const [speakersRes, catsRes, testimonialsRes, contentRes] = await Promise.all([
    api.get('/api/speakers'),
    api.get('/api/speakers/categories'),
    api.get('/api/testimonials'),
    api.get('/api/content?section=faq'),
  ]);

  const allSpeakers = speakersRes.speakers || [];
  store.setCachedSpeakers(allSpeakers);
  const categories = (catsRes.categories || []).filter((c) => c.speakerCount > 0);
  const testimonials = (testimonialsRes.testimonials || []).slice(0, 3);
  const faqs = contentRes.content || [];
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
                <label for="m-budget">Target Fee Ceiling: <strong id="m-budget-val" style="color:var(--accent)">₹2,50,000</strong></label>
                <input id="m-budget" type="range" min="50000" max="500000" step="10000" value="250000" class="range-slider" />
                <div class="flex-between text-subtle" style="font-size:0.74rem"><span id="m-budget-min-lbl">₹50,000</span><span id="m-budget-max-lbl">₹5,00,000</span></div>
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

      ${
        faqs.length
          ? `
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Frequently Asked Questions</h2>
            <p>Transparency around our administrator-approved booking model, payments, and privacy.</p>
          </div>
          ${isAdmin ? `<a href="/dashboard?tab=content" class="btn btn-secondary btn-sm" data-link>${icons.edit} Manage FAQs</a>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;gap:0.65rem" id="home-faq-list">
          ${faqs
            .map(
              (f, idx) => `
            <details class="card" style="padding:1rem 1.25rem;cursor:pointer" ${idx === 0 ? 'open' : ''}>
              <summary style="font-weight:600;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:0.75rem">
                <span>${escapeHtml(f.title)}</span>
                <span class="flex-gap" style="flex-shrink:0">
                  ${isAdmin ? `<button type="button" class="btn btn-ghost btn-sm" data-home-edit-faq="${escapeHtml(f.id)}">${icons.edit} Edit</button>` : ''}
                  <span style="color:var(--accent)">+</span>
                </span>
              </summary>
              <p class="text-muted text-sm" style="margin:0.65rem 0 0">${escapeHtml(f.body)}</p>
            </details>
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

  // Dynamic fee slider bounds from real speaker data
  const speakerFees = allSpeakers.map((s) => Number(s.feeRangeMin || 0)).filter((n) => n > 0);
  const dynMinFee = speakerFees.length ? Math.max(10000, Math.floor(Math.min(...speakerFees) / 10000) * 10000) : 50000;
  const dynMaxFee = speakerFees.length ? Math.max(400000, Math.ceil((Math.max(...speakerFees) * 1.25) / 10000) * 10000) : 500000;
  budgetEl.min = String(dynMinFee);
  budgetEl.max = String(dynMaxFee);
  budgetEl.value = String(Math.min(dynMaxFee, Math.max(dynMinFee, 260000)));
  if (budgetMinLbl) budgetMinLbl.textContent = formatCurrency(dynMinFee);
  if (budgetMaxLbl) budgetMaxLbl.textContent = formatCurrency(dynMaxFee);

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
    const budget = Number(budgetEl.value);
    const cat = catEl.value;
    const topic = topicEl.value;
    const format = formatEl.value;
    const chosenState = stateEl.value;
    const mult = FORMAT_MULT[format] || 1;
    budgetValEl.textContent = formatCurrency(budget);

    const qs = new URLSearchParams();
    if (cat) {
      const catObj = categories.find((c) => c.code === cat);
      qs.set('category', catObj?.slug || cat);
    }
    if (topic) qs.set('topic', topic);
    if (chosenState) qs.set('state', chosenState);
    if (budget < dynMaxFee) qs.set('maxFee', String(Math.round(budget / mult)));
    seeAllEl.setAttribute('href', `/speakers${qs.toString() ? `?${qs.toString()}` : ''}`);

    const evaluateSpeaker = (s) => {
      const estFee = Math.round(Number(s.feeRangeMin || 150000) * mult);
      const spTopics = getSpeakerTopics(s).map((t) => t.toLowerCase());
      const matchesCat = !cat || (s.categories || []).includes(cat);
      const matchesTopic = !topic || spTopics.some((t) => t === topic.toLowerCase() || t.includes(topic.toLowerCase()));
      const matchesState = !chosenState || Boolean(s.state && s.state.toLowerCase() === chosenState.toLowerCase());
      const matchesBudget = estFee <= budget;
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
      p.set('budget', String(budget));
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
  [topicEl, budgetEl, formatEl, stateEl].forEach((el) => {
    el.addEventListener('input', updateMatches);
    el.addEventListener('change', updateMatches);
  });
  updateMatches();

  if (isAdmin) {
    container.querySelectorAll('[data-home-edit-faq]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const item = faqs.find((f) => f.id === btn.dataset.homeEditFaq);
        if (!item) return;
        openModal({
          title: 'Edit FAQ',
          bodyHtml: `
            <form id="home-faq-edit-form">
              <div class="field"><label>Question *</label><input name="title" class="input" required minlength="3" value="${escapeHtml(item.title)}" /></div>
              <div class="field"><label>Answer *</label><textarea name="body" class="textarea" rows="4" required minlength="5">${escapeHtml(item.body)}</textarea></div>
              <label class="checkbox-line mb-2"><input type="checkbox" name="isActive" checked /><span>Visible on homepage</span></label>
              <button type="submit" class="btn btn-primary" style="width:100%">Save FAQ</button>
            </form>
          `,
          onMount: (_root, close) => {
            document.getElementById('home-faq-edit-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const fd = new FormData(ev.currentTarget);
              try {
                await api.patch(`/api/admin/content/${encodeURIComponent(item.id)}`, {
                  title: fd.get('title'),
                  body: fd.get('body'),
                  isActive: fd.get('isActive') === 'on',
                });
                close();
                showToast('FAQ updated!', 'success');
                renderHome(container, { user });
              } catch (err) {
                showToast(err.message, 'error');
              }
            });
          },
        });
      });
    });
  }
}
