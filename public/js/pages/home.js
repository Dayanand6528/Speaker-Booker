import { api } from '../api.js';
import { store } from '../store.js';
import { bindSpeakerCardActions } from '../components.js';
import {
  animateCounters,
  escapeHtml,
  renderSkeletonCards,
  renderSpeakerCard,
} from '../ui.js';

export async function renderHome(container) {
  container.innerHTML = `<div class="container"><div class="grid-3 mt-3">${renderSkeletonCards(3)}</div></div>`;

  const [speakersRes, catsRes, contactRes] = await Promise.all([
    api.get('/api/speakers'),
    api.get('/api/speakers/categories'),
    api.get('/api/contact-info').catch(() => ({ contact: {} })),
  ]);

  const allSpeakers = speakersRes.speakers || [];
  store.setCachedSpeakers(allSpeakers);
  const featured = allSpeakers.filter((s) => s.isFeatured);
  const featuredList = featured.length ? featured : allSpeakers.slice(0, 4);
  const categories = (catsRes.categories || []).filter((c) => c.speakerCount > 0);
  const contact = contactRes?.contact || {};

  const steps = [
    ['1', 'Browse Speakers', 'Explore verified speaker profiles, topics, expertise, languages, and location — no account needed.'],
    ['2', 'Request a Quotation', 'Submit your event date, audience, format, and preferred speaker. Receive a unique Request ID instantly.'],
    ['3', 'Receive Official Quotation', 'Our team reviews requirements, coordinates availability, and emails a custom itemized quotation PDF.'],
    ['4', 'Accept or Request Changes', 'Review commercial terms privately in your dashboard and explicitly accept, decline, or ask for clarification.'],
    ['5', 'Request Payment Instructions', 'After acceptance, click Request Payment Instructions to receive customer-care details and payment guidance.'],
    ['6', 'Manual Verification & Confirm', 'Pay through the agreed channel and share proof. Once manually verified by Admin, your booking is confirmed.'],
  ];

  container.innerHTML = `
    <div class="container">
      <section class="hero">
        <div class="container">
          <h1>Discover speakers. Request a <span>custom quotation.</span></h1>
          <p>
            Connect colleges, enterprises, and event organizers across India with verified keynote speakers, educators,
            and industry leaders. No public fee lists — every quotation is prepared personally by our team.
          </p>
          <div class="hero-actions">
            <a href="/speakers" class="btn btn-primary btn-lg" data-link>Browse All Speakers</a>
            <a href="/request" class="btn btn-secondary btn-lg" data-link>Request a Quotation</a>
          </div>

          <div class="stats-strip">
            <div class="stats-strip-item">
              <strong data-count-to="${allSpeakers.length}">0</strong>
              <span>Published Speakers</span>
            </div>
            <div class="stats-strip-item">
              <strong data-count-to="${categories.length}">0</strong>
              <span>Active Categories</span>
            </div>
            <div class="stats-strip-item">
              <strong>Custom</strong>
              <span>Private Quotations</span>
            </div>
            <div class="stats-strip-item">
              <strong>Manual</strong>
              <span>Payment Verification</span>
            </div>
          </div>
        </div>
      </section>

      <!-- How the Booking Process Works -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>How the Booking Process Works</h2>
            <p>Simple, transparent, and personally coordinated from discovery to confirmation.</p>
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
              ${num === '6' ? `<span class="badge badge-success mt-1">Admin Verified</span>` : ''}
            </div>
          `
            )
            .join('')}
        </div>
      </section>

      <!-- Featured Speakers -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Featured Speakers</h2>
            <p>Selected voices available for conferences, colleges, workshops, and leadership summits.</p>
          </div>
          <a href="/speakers" class="btn btn-secondary btn-sm" data-link>View all speakers →</a>
        </div>
        <div class="grid-3">
          ${featuredList.slice(0, 6).map((s, idx) => renderSpeakerCard(s, idx)).join('')}
        </div>
      </section>

      <!-- Speaker Categories -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Speaker Categories</h2>
            <p>Filter the directory by domain, industry, language, experience, and event mode.</p>
          </div>
          <a href="/speakers" class="btn btn-ghost btn-sm" data-link>Open full directory →</a>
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

      <!-- Browse All Speakers Preview -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Browse All Speakers</h2>
            <p>Open any profile for complete qualifications, speaking topics, achievements, and availability.</p>
          </div>
          <a href="/speakers" class="btn btn-primary btn-sm" data-link>Filter &amp; Search Directory</a>
        </div>
        <div class="grid-3">
          ${allSpeakers.slice(0, 6).map((s, idx) => renderSpeakerCard(s, idx)).join('')}
        </div>
      </section>

      <!-- Contact & Customer Support -->
      <section class="section">
        <div class="section-head">
          <div>
            <h2>Contact &amp; Customer Support</h2>
            <p>Questions about speaker availability, quotations, or manual payment verification? Reach our coordination desk.</p>
          </div>
          <a href="/contact" class="btn btn-secondary btn-sm" data-link>Contact Page →</a>
        </div>
        <div class="support-strip">
          <div class="support-item">
            <span>Customer Care Email</span>
            <strong>${escapeHtml(contact.customerCareEmail || 'support@speakerbooker.in')}</strong>
          </div>
          <div class="support-item">
            <span>Customer Care Phone</span>
            <strong>${escapeHtml(contact.customerCarePhone || '+91 98200 10001')}</strong>
          </div>
          <div class="support-item">
            <span>Support Hours &amp; Office</span>
            <strong>${escapeHtml(contact.supportHours || 'Mon–Sat, 9:30 AM – 6:30 PM IST')}</strong>
            <div class="text-subtle text-sm">${escapeHtml(contact.officeCity || 'New Delhi, India')}</div>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="card" style="padding:2.35rem;text-align:center;background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent)">
          <h2 style="font-family:var(--font-display);margin:0 0 0.45rem;font-size:1.95rem">Ready to request a custom quotation?</h2>
          <p class="text-muted" style="max-width:540px;margin:0 auto 1.35rem">
            Tell us about your event date, audience, and preferred speaker. No public prices or instant charges — we send an official quotation PDF for your review.
          </p>
          <a href="/request" class="btn btn-primary btn-lg" data-link>Request a Quotation →</a>
        </div>
      </section>
    </div>
  `;

  animateCounters(container);
  bindSpeakerCardActions(container);
}
