import { api } from '../api.js';
import { store } from '../store.js';
import { categoryLabel, escapeHtml, showToast } from '../ui.js';

const EDITORIAL_SLIDES = [
  { img: '/images/editorial/crowd.webp', title: 'A full house, minutes before the first word', desc: 'Thousands of seats, one stage, and the quiet right before a keynote transforms the room.' },
  { img: '/images/editorial/hands.webp', title: 'Engaging rooms across India', desc: 'Campus forums, executive offsites, and annual summits built around substantive dialogue.' },
  { img: '/images/editorial/talk.webp', title: 'Voices that carry lived experience', desc: 'Founders, educators, scientists, and thinkers who share what they built — not recycled slides.' },
  { img: '/images/editorial/runway.webp', title: 'An evening made for the spotlight', desc: 'Hosted evenings, award ceremonies, and keynote openings coordinated personally.' },
  { img: '/images/editorial/hall.webp', title: 'Six hundred seats and one idea', desc: 'Conversations designed to stay with your audience long after the closing applause.' },
  { img: '/images/editorial/stage.webp', title: 'One person, one clear perspective', desc: 'Verified speakers prepared specifically for your audience, theme, and format.' },
];

const CAT_IMAGES = [
  '/images/editorial/crowd.webp',
  '/images/editorial/screen.webp',
  '/images/editorial/room.webp',
  '/images/editorial/students.webp',
  '/images/editorial/panel.webp',
  '/images/editorial/performer.webp',
  '/images/editorial/mic.webp',
  '/images/editorial/hands.webp',
  '/images/editorial/runway.webp',
  '/images/editorial/stage.webp',
  '/images/editorial/group.webp',
  '/images/editorial/hall.webp',
];

const WORKFLOW_STEPS = [
  ['1. Browse Speakers', 'Explore approved speaker profiles, expertise, qualifications, languages, and event formats publicly — no login or fees required to discover.'],
  ['2. Request a Quotation', 'Select a speaker (or ask us to recommend one) and share your event date, city, audience, and format. You receive a unique Request ID instantly.'],
  ['3. Receive Official Quotation PDF', 'Our team reviews your brief, verifies speaker suitability and availability, and emails a private itemized quotation PDF for your review.'],
  ['4. Accept or Request Changes', 'Review commercial terms confidentially inside your dashboard and explicitly accept, reject, or request clarification.'],
  ['5. Request Payment Instructions', 'Once accepted, click Request Payment Instructions to receive our customer-care email, phone desk, and payment coordination details.'],
  ['6. Manual Verification & Confirmation', 'After completing payment via the agreed channel, upload your proof. Our accounts team verifies it manually before confirming your booking.'],
];

let activeSlideTimer = null;

export async function renderHome(container) {
  if (activeSlideTimer) {
    clearInterval(activeSlideTimer);
    activeSlideTimer = null;
  }

  container.innerHTML = `<div class="bmv-hero"><img src="/images/editorial/back.webp" alt="Auditorium stage" /><div class="bmv-hi"><h1>Loading BookMyVakta…</h1></div></div>`;

  const [speakersRes, catsRes, testiRes, contactRes] = await Promise.all([
    api.get('/api/speakers'),
    api.get('/api/speakers/categories'),
    api.get('/api/testimonials').catch(() => ({ testimonials: [] })),
    api.get('/api/contact-info').catch(() => ({ contact: {} })),
  ]);

  const allSpeakers = speakersRes.speakers || [];
  store.setCachedSpeakers(allSpeakers);
  const featured = allSpeakers.filter((s) => s.isFeatured);
  const lead = featured[0] || allSpeakers[0] || null;
  const rest = [...featured.filter((s) => s !== lead), ...allSpeakers.filter((s) => s !== lead && !featured.includes(s))].slice(0, 5);
  const categories = (catsRes.categories || []).slice(0, 12);
  const testimonials = (testiRes.testimonials || []).slice(0, 3);
  const contact = contactRes.contact || {};

  // Pair slideshow entries with real live speakers so clicking links directly to live profiles
  const slides = EDITORIAL_SLIDES.map((sl, i) => ({
    ...sl,
    speaker: allSpeakers[i % Math.max(1, allSpeakers.length)] || null,
  }));

  let slideIdx = 0;
  let playing = true;

  const paintLeadShortlist = (s) => (store.isSaved(s.id) ? 'Saved in shortlist' : 'Add to shortlist');

  container.innerHTML = `
    <!-- 1. Full-Viewport Editorial Hero -->
    <section class="bmv-hero">
      <img src="/images/editorial/back.webp" alt="Stage facing a full auditorium" />
      <div class="bmv-hi">
        <h1>Bringing Extraordinary Voices to Extraordinary Stages.</h1>
        <div class="bmv-hr">
          <p>Connecting colleges, institutions, organizations, and event planners with verified speakers and influential voices — coordinated personally through private quotations.</p>
          <div class="bmv-hrow">
            <a href="/speakers" class="bmv-btn gold" data-link>Explore Our Network</a>
            <a href="/request" class="bmv-btn glass" data-link>Request a Quotation</a>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. Midnight Signature Slideshow -->
    <section class="bmv-sig" aria-labelledby="bmv-sigh">
      <div class="bmv-sighd">
        <h2 id="bmv-sigh">Moments That Speak for Themselves.</h2>
        <p>A glimpse into the stages, speakers, and conversations that shape the conferences, campuses, and summits we coordinate across India.</p>
      </div>
      <div class="bmv-ss playing" id="bmv-ss">
        <div class="bmv-ss-stage">
          ${slides.map((sl, k) => `
            <div class="bmv-ss-s ${k === 0 ? 'on' : ''}" data-slide="${k}">
              <img src="${escapeHtml(sl.img)}" alt="${escapeHtml(sl.title)}" loading="${k < 2 ? 'eager' : 'lazy'}" />
            </div>
          `).join('')}
        </div>
        <div class="bmv-ss-b">
          <div class="bmv-ss-c" id="bmv-ss-cap"></div>
          <div class="bmv-ss-ctl">
            <span class="bmv-ss-n" id="bmv-ss-n">1 of ${slides.length}</span>
            <button type="button" id="bmv-ss-prev">Previous</button>
            <button type="button" id="bmv-ss-pp">Pause</button>
            <button type="button" id="bmv-ss-next">Next</button>
          </div>
        </div>
        <div class="bmv-ss-th" id="bmv-ss-th">
          ${slides.map((sl, k) => `
            <button type="button" data-th="${k}" aria-label="Show ${escapeHtml(sl.title)}" aria-current="${k === 0}">
              <img src="${escapeHtml(sl.img)}" alt="" loading="lazy" />
              <u></u>
            </button>
          `).join('')}
        </div>
      </div>
    </section>

    <!-- 3. Our Network of Personalities -->
    <section class="bmv-net">
      <div class="bmv-nethd">
        <h2>Our network of personalities</h2>
        <div>
          <p class="bmv-lead">Every speaker profile is verified and coordinated directly by our team. Explore their expertise, speaking topics, and availability — commercial fees are shared privately inside official quotations only.</p>
        </div>
      </div>

      ${lead ? `
      <article class="bmv-lead1">
        <a href="/speakers/${escapeHtml(lead.slug || lead.id)}" class="bmv-lp" data-link tabindex="-1" aria-hidden="true">
          <img src="${escapeHtml(lead.photoUrl || '/images/editorial/talk.webp')}" alt="${escapeHtml(lead.name)}" />
        </a>
        <div class="bmv-lt">
          <h3>${escapeHtml(lead.name)}</h3>
          <p class="bmv-ct">${escapeHtml(lead.headline)}${lead.city ? `, ${escapeHtml(lead.city)}` : ''}</p>
          <p class="bmv-lq">${escapeHtml((lead.presentationTopics || [])[0] || lead.availabilityLabel || 'Available on Request')}</p>
          <p style="margin:0;max-width:56ch">${escapeHtml(lead.shortBio)}</p>
          <ul>
            ${((lead.presentationTopics || lead.expertise || []).slice(0, 3)).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
          </ul>
          <div class="bmv-hrow">
            <a href="/speakers/${escapeHtml(lead.slug || lead.id)}" class="bmv-btn light" data-link>Explore profile</a>
            <button type="button" class="bmv-slb ${store.isSaved(lead.id) ? 'on' : ''}" id="lead-shortlist-btn">${paintLeadShortlist(lead)}</button>
            <button type="button" class="bmv-slb ${store.isCompared(lead.id) ? 'on' : ''}" data-toggle-compare="${escapeHtml(lead.id)}">${store.isCompared(lead.id) ? '✓ Compared' : '+ Compare'}</button>
          </div>
        </div>
      </article>` : ''}

      <div class="bmv-five">
        ${rest.map((s, i) => `
          <article class="bmv-p${i}">
            <a href="/speakers/${escapeHtml(s.slug || s.id)}" data-link tabindex="-1" aria-hidden="true">
              <img src="${escapeHtml(s.photoUrl || '/images/editorial/stage.webp')}" alt="${escapeHtml(s.name)}" loading="lazy" />
            </a>
            <div>
              <h3><a href="/speakers/${escapeHtml(s.slug || s.id)}" data-link>${escapeHtml(s.name)}</a></h3>
              <p class="bmv-ct">${escapeHtml(s.headline)}</p>
              <p class="bmv-cm">${escapeHtml(categoryLabel((s.categories || [])[0] || 'Expert'))}${s.city ? ` • ${escapeHtml(s.city)}` : ''}</p>
              <p style="margin:0;max-width:44ch">${escapeHtml(s.shortBio)}</p>
              <div class="bmv-hrow" style="margin-top:6px">
                <a href="/speakers/${escapeHtml(s.slug || s.id)}" class="bmv-ul" data-link>Explore profile</a>
                <button type="button" class="bmv-slb ${store.isCompared(s.id) ? 'on' : ''}" data-toggle-compare="${escapeHtml(s.id)}">${store.isCompared(s.id) ? '✓ Added' : '+ Compare'}</button>
              </div>
            </div>
          </article>
        `).join('')}
      </div>

      <div class="bmv-netft">
        <a href="/speakers" class="bmv-btn line" data-link>View All Speakers</a>
      </div>
    </section>

    <!-- 4. Speaker Categories Mosaic Wall -->
    <section class="bmv-catsec" id="categories">
      <div class="bmv-catsec-hd">
        <h2>Whom would your audience remember?</h2>
      </div>
      <div class="bmv-wall">
        ${categories.map((c, k) => `
          <a href="/speakers?category=${encodeURIComponent(c.slug)}" class="bmv-w${k}" data-link>
            <img src="${CAT_IMAGES[k % CAT_IMAGES.length]}" alt="${escapeHtml(c.name)}" loading="lazy" />
            <span>
              <b>${escapeHtml(c.name)}</b>
              <small>${c.speakerCount ? `${c.speakerCount} speaker${c.speakerCount === 1 ? '' : 's'}` : 'Request recommendations'}</small>
            </span>
          </a>
        `).join('')}
      </div>
    </section>

    <!-- 5. Stone Editorial: How BookMyVakta Works -->
    <section class="bmv-whys" id="how-it-works">
      <div class="bmv-whyg">
        <div class="bmv-whyl">
          <h2>How BookMyVakta works</h2>
          <p class="bmv-lead" style="margin-top:16px">Every engagement is reviewed, quoted, and verified manually by our coordination desk — no automated bookings or public price lists.</p>
          <figure>
            <img src="/images/editorial/panel.webp" alt="Speakers seated in an evening panel discussion" loading="lazy" />
          </figure>
        </div>
        <dl>
          ${WORKFLOW_STEPS.map(([title, desc]) => `
            <div>
              <dt>${escapeHtml(title)}</dt>
              <dd>${escapeHtml(desc)}</dd>
            </div>
          `).join('')}
        </dl>
      </div>
    </section>

    <!-- 6. White Voices / Testimonials -->
    ${testimonials.length ? `
    <section class="bmv-voices">
      <div class="bmv-voices-in">
        <h2>What organizers tell us</h2>
        <div class="bmv-vg1">
          ${testimonials.map((t, i) => `
            <blockquote class="bmv-q${i}">
              <p>“${escapeHtml(t.body)}”</p>
              <footer>
                ${escapeHtml(t.customerName)}
                ${t.speakerName ? `<small>After a session with ${escapeHtml(t.speakerName)}</small>` : ''}
              </footer>
            </blockquote>
          `).join('')}
        </div>
      </div>
    </section>` : ''}

    <!-- 7. Closing Full-Bleed CTA -->
    <section class="bmv-cta">
      <img src="/images/editorial/theatre.webp" alt="An empty auditorium stage awaiting an event" loading="lazy" />
      <div class="bmv-cta-in">
        <h2>Let’s Make Your Next Event Unforgettable.</h2>
        <div class="bmv-hrow">
          <a href="/speakers" class="bmv-btn gold" data-link>Find a Speaker</a>
          <a href="/request" class="bmv-btn glass" data-link>Request a Quotation</a>
        </div>
      </div>
    </section>
  `;

  // Sync live customer-care contact info into footer
  const setText = (id, val, href) => {
    const el = document.getElementById(id);
    if (!el || !val) return;
    el.textContent = val;
    if (href) el.setAttribute('href', href);
  };
  setText('bmv-footer-email', contact.customerCareEmail, contact.customerCareEmail ? `mailto:${contact.customerCareEmail}` : null);
  setText('bmv-footer-phone', contact.customerCarePhone, contact.customerCarePhone ? `tel:${contact.customerCarePhone.replace(/\s+/g, '')}` : null);
  setText('bmv-footer-city', contact.officeCity);
  setText('bmv-footer-hours', contact.supportHours);

  // Lead shortlist toggle
  document.getElementById('lead-shortlist-btn')?.addEventListener('click', (e) => {
    if (!lead) return;
    const saved = store.toggleShortlist(lead.id);
    e.currentTarget.classList.toggle('on', saved);
    e.currentTarget.textContent = saved ? 'Saved in shortlist' : 'Add to shortlist';
    showToast(saved ? `${lead.name} added to your shortlist.` : `Removed ${lead.name} from shortlist.`, 'info');
  });

  // Wire "+ Compare" across lead speaker & 5 staggered cards (opens floating Compare Dock)
  container.querySelectorAll('[data-toggle-compare]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleCompare;
      const res = store.toggleCompare(id);
      if (res.limitReached) {
        showToast('Compare up to 3 speakers at a time.', 'error');
        return;
      }
      btn.classList.toggle('on', res.added);
      btn.textContent = res.added ? '✓ Added' : '+ Compare';
    });
  });

  // Slideshow controls
  const ssEl = document.getElementById('bmv-ss');
  const capEl = document.getElementById('bmv-ss-cap');
  const numEl = document.getElementById('bmv-ss-n');
  const ppBtn = document.getElementById('bmv-ss-pp');

  const renderSlide = (nextIdx) => {
    slideIdx = (nextIdx + slides.length) % slides.length;
    const sl = slides[slideIdx];
    ssEl.querySelectorAll('[data-slide]').forEach((el, k) => el.classList.toggle('on', k === slideIdx));
    ssEl.querySelectorAll('[data-th]').forEach((btn, k) => btn.setAttribute('aria-current', String(k === slideIdx)));
    numEl.textContent = `${slideIdx + 1} of ${slides.length}`;
    capEl.innerHTML = `
      <div>
        <h3>${escapeHtml(sl.title)}</h3>
        <p>${escapeHtml(sl.desc)}</p>
      </div>
      <div class="bmv-ss-m">
        ${sl.speaker ? `<p style="margin:0 0 8px"><a href="/speakers/${escapeHtml(sl.speaker.slug || sl.speaker.id)}" data-link>${escapeHtml(sl.speaker.name)}</a></p>` : ''}
        <p style="margin:0"><a href="/request${sl.speaker ? `?speaker=${encodeURIComponent(sl.speaker.slug || sl.speaker.id)}` : ''}" data-link>Request a Quotation →</a></p>
      </div>
    `;
  };

  const resetTimer = () => {
    if (activeSlideTimer) clearInterval(activeSlideTimer);
    ssEl.classList.toggle('playing', playing);
    ppBtn.textContent = playing ? 'Pause' : 'Play';
    if (playing) {
      activeSlideTimer = setInterval(() => {
        if (!document.getElementById('bmv-ss')) {
          clearInterval(activeSlideTimer);
          activeSlideTimer = null;
          return;
        }
        renderSlide(slideIdx + 1);
      }, 6500);
    }
  };

  document.getElementById('bmv-ss-prev')?.addEventListener('click', () => { renderSlide(slideIdx - 1); resetTimer(); });
  document.getElementById('bmv-ss-next')?.addEventListener('click', () => { renderSlide(slideIdx + 1); resetTimer(); });
  ppBtn?.addEventListener('click', () => { playing = !playing; resetTimer(); });
  document.getElementById('bmv-ss-th')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-th]');
    if (!b) return;
    renderSlide(Number(b.dataset.th));
    resetTimer();
  });

  renderSlide(0);
  resetTimer();
}
