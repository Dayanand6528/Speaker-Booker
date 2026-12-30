import { store } from './store.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatCurrency(amount, currency = 'INR') {
  if (amount === null || amount === undefined || amount === '' || Number.isNaN(Number(amount))) return 'Custom quote';
  const num = Number(amount);
  const maxFrac = Number.isInteger(num) ? 0 : 2;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: maxFrac,
    }).format(num);
  } catch {
    return `${currency} ${num.toLocaleString('en-IN', { maximumFractionDigits: maxFrac })}`;
  }
}

export function formatDate(dateStr) {
  if (!dateStr) return 'TBD';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatTimeAgo(dateStr) {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function getInitials(name) {
  const words = String(name || 'SB')
    .replace(/^(dr\.?|prof\.?|mr\.?|ms\.?|mrs\.?|coach)\s+/i, '')
    .trim()
    .split(/\s+/);
  return words.slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || 'SB';
}

const GRADIENTS = [
  'linear-gradient(135deg, #b45309 0%, #e85d04 55%, #f59e0b 100%)',
  'linear-gradient(135deg, #1e293b 0%, #334155 55%, #475569 100%)',
  'linear-gradient(135deg, #0f766e 0%, #14b8a6 100%)',
  'linear-gradient(135deg, #4c1d95 0%, #7c3aed 100%)',
  'linear-gradient(135deg, #9f1239 0%, #e11d48 100%)',
  'linear-gradient(135deg, #1d4ed8 0%, #3b82f6 100%)',
];

export function speakerGradient(seed = '') {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return GRADIENTS[hash % GRADIENTS.length];
}

export function speakerAvatarHtml(speaker, sizeClass = '') {
  const initials = getInitials(speaker?.displayName || speaker?.name);
  const grad = speakerGradient(speaker?.slug || speaker?.displayName || speaker?.name || '');
  if (speaker?.photoUrl) {
    return `<span class="speaker-avatar ${sizeClass} has-photo" style="background:${grad}"><img src="${escapeHtml(speaker.photoUrl)}" alt="${escapeHtml(speaker.displayName || speaker.name || 'Speaker')}" loading="lazy" /></span>`;
  }
  return `<span class="speaker-avatar ${sizeClass}" style="background:${grad}">${escapeHtml(initials)}</span>`;
}

export function statusBadge(status) {
  const raw = String(status || '');
  const norm = raw.toUpperCase().replace(/\s+/g, '_');
  const label = raw.replace(/_/g, ' ');
  let cls = 'badge-neutral';
  if (['BOOKING_CONFIRMED', 'BOOKING_COMPLETED', 'CAPTURED', 'SUCCESSFULLY_PAID', 'VERIFIED', 'ACTIVE', 'CONFIRMED', 'PAID', 'RESOLVED', 'ACCEPTED', 'APPROVED', 'SENT'].includes(norm)) cls = 'badge-success';
  else if (['SUBMITTED', 'UNDER_REVIEW', 'PENDING_ADMIN_REVIEW', 'AWAITING_QUOTATION', 'SPEAKER_AVAILABILITY_CHECKING', 'OPEN', 'PENDING', 'IN_PROGRESS', 'AVAILABLE', 'VIEWED', 'DRAFT', 'REQUESTED', 'PROCESSING'].includes(norm)) cls = 'badge-info';
  else if (['PAYMENT_REQUESTED', 'PAYMENT_PENDING', 'PAYMENT_VERIFICATION', 'UNDER_VERIFICATION', 'PROOF_REQUESTED', 'PARTIALLY_PAID', 'ADDITIONAL_INFORMATION_REQUIRED', 'AWAITING_PAYMENT_INSTRUCTIONS', 'AWAITING_CUSTOMER_ACCEPTANCE', 'QUOTATION_SENT', 'QUOTATION_ACCEPTED', 'PROPOSED', 'REFUND_REQUESTED', 'PARTIALLY_REFUNDED', 'TENTATIVE', 'DISPUTED', 'PENDING_REVIEW'].includes(norm)) cls = 'badge-warning';
  else if (['SPEAKER_IDENTIFIED', 'PAYMENT_VERIFIED'].includes(norm)) cls = 'badge-purple';
  else if (['REJECTED', 'BOOKING_CANCELLED', 'CANCELLED', 'FAILED', 'SUSPENDED', 'DECLINED', 'REFUNDED', 'UNAVAILABLE', 'EXPIRED', 'ARCHIVED', 'UNPUBLISHED'].includes(norm)) cls = 'badge-danger';
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

export function roleLabel(role) {
  if (role === 'SUPER_ADMIN') return 'Super Admin';
  if (role === 'SUB_ADMIN') return 'Sub-Admin';
  if (role === 'SPEAKER') return 'Speaker';
  return 'Customer';
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

export function categoryLabel(code = '') {
  return String(code)
    .replace(/_/g, ' ')
    .replace(/\bAND\b/g, '&')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bAi\b/g, 'AI')
    .replace(/\bCsr\b/g, 'CSR');
}

export function bookingWorkflowIndex(status) {
  if (['SUBMITTED'].includes(status)) return 0;
  if (['UNDER_REVIEW', 'ADDITIONAL_INFORMATION_REQUIRED', 'SPEAKER_AVAILABILITY_CHECKING'].includes(status)) return 1;
  if (['SPEAKER_IDENTIFIED'].includes(status)) return 2;
  if (['PAYMENT_REQUESTED', 'PAYMENT_PENDING', 'PAYMENT_VERIFICATION'].includes(status)) return 3;
  if (['PAYMENT_VERIFIED'].includes(status)) return 4;
  if (['BOOKING_CONFIRMED', 'BOOKING_COMPLETED'].includes(status)) return 5;
  return -1;
}

export function renderMiniProgress(status) {
  const labels = ['Submitted', 'Review', 'Allocated', 'Payment', 'Verified', 'Confirmed'];
  const idx = bookingWorkflowIndex(status);
  return `
    <div class="mini-progress">
      ${labels
        .map((label, i) => {
          const state = idx >= 0 ? (i < idx ? 'done' : i === idx ? 'active' : '') : '';
          return `<div class="mini-step ${state}"><div class="mini-bar"></div><span>${label}</span></div>`;
        })
        .join('')}
    </div>
  `;
}

export function showToast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

let openOverlayCount = 0;
function lockBodyScroll() {
  openOverlayCount += 1;
  document.documentElement.classList.add('scroll-locked');
  document.body.classList.add('scroll-locked');
}
function unlockBodyScroll() {
  openOverlayCount = Math.max(0, openOverlayCount - 1);
  if (openOverlayCount === 0) {
    document.documentElement.classList.remove('scroll-locked');
    document.body.classList.remove('scroll-locked');
  }
}

export function openModal({ title, bodyHtml, wide = false, onMount }) {
  const root = document.getElementById('modal-root');
  if (!root) return () => {};
  const hadOpen = Boolean(root.innerHTML);
  root.innerHTML = `
    <div class="modal-backdrop" id="active-modal-backdrop">
      <div class="modal-panel ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-head">
          <h3>${escapeHtml(title)}</h3>
          <button type="button" class="icon-btn" id="active-modal-close" aria-label="Close modal">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  if (!hadOpen) lockBodyScroll();

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    root.innerHTML = '';
    window.removeEventListener('keydown', onKey);
    unlockBodyScroll();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);
  document.getElementById('active-modal-close')?.addEventListener('click', close);
  document.getElementById('active-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'active-modal-backdrop') close();
  });
  if (typeof onMount === 'function') onMount(root, close);
  return close;
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root && root.innerHTML) {
    root.innerHTML = '';
    unlockBodyScroll();
  }
}

export function openDrawer({ title, bodyHtml, side = 'right', showHeader = true, onMount }) {
  const root = document.getElementById('drawer-root');
  if (!root) return () => {};
  const hadOpen = Boolean(root.innerHTML);
  root.innerHTML = `
    <div class="drawer-backdrop ${side === 'left' ? 'drawer-left' : ''}" id="active-drawer-backdrop">
      <aside class="drawer-panel ${side === 'left' ? 'drawer-panel-left' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title || 'Menu')}">
        ${
          showHeader
            ? `<div class="drawer-head">
                ${title ? `<h3 style="margin:0;font-size:1.1rem">${escapeHtml(title)}</h3>` : `<span aria-hidden="true"></span>`}
                <button type="button" class="icon-btn" id="active-drawer-close" aria-label="Close drawer">✕</button>
              </div>`
            : ''
        }
        <div class="drawer-body">${bodyHtml}</div>
      </aside>
    </div>
  `;
  if (!hadOpen) lockBodyScroll();

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    root.innerHTML = '';
    window.removeEventListener('keydown', onKey);
    unlockBodyScroll();
    if (side === 'left') document.getElementById('hamburger-btn')?.setAttribute('aria-expanded', 'false');
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);
  document.getElementById('active-drawer-close')?.addEventListener('click', close);
  document.getElementById('active-drawer-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'active-drawer-backdrop') close();
  });
  if (typeof onMount === 'function') onMount(root, close);
  return close;
}

export function bindChartTooltip(container) {
  const tip = document.getElementById('chart-tooltip');
  if (!tip) return;
  container.querySelectorAll('[data-tooltip]').forEach((el) => {
    el.addEventListener('mouseenter', (e) => {
      tip.textContent = el.dataset.tooltip;
      tip.classList.remove('hidden');
      tip.style.left = `${e.clientX + 14}px`;
      tip.style.top = `${e.clientY - 12}px`;
    });
    el.addEventListener('mousemove', (e) => {
      tip.style.left = `${e.clientX + 14}px`;
      tip.style.top = `${e.clientY - 12}px`;
    });
    el.addEventListener('mouseleave', () => {
      tip.classList.add('hidden');
    });
  });
}

export function animateCounters(container) {
  container.querySelectorAll('[data-count-to]').forEach((el) => {
    const target = Number(el.dataset.countTo || 0);
    const suffix = el.dataset.suffix || '';
    const duration = 650;
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = `${Math.round(target * eased)}${suffix}`;
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

export const icons = {
  sun: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
  user: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>`,
  check: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>`,
  bookmark: (filled = false) =>
    `<svg viewBox="0 0 24 24" width="14" height="14" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  scale: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v18M5 7h14M5 7l-3 7h6l-3-7zM19 7l-3 7h6l-3-7z"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  google: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"/><path fill="#FBBC05" d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09z"/><path fill="#EA4335" d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg>`,
  github: `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.11.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.16 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.16-1.18 3.16-1.18.62 1.59.23 2.76.11 3.05.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.39-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.68.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>`,
};

export function renderSpeakerCard(speaker, index = 0) {
  const grad = speakerGradient(speaker.slug || speaker.name);
  const tags = (speaker.expertise || []).slice(0, 3);
  const saved = store.isSaved(speaker.id);
  const compared = store.isCompared(speaker.id);
  const delay = Math.min(index * 45, 280);
  const hasPhoto = Boolean(speaker.photoUrl);
  const primaryCat = (speaker.categories || [])[0] ? categoryLabel(speaker.categories[0]) : 'Expert';
  const loc = [speaker.city, speaker.state].filter(Boolean).join(', ') || 'India';
  const langs = (speaker.languages || []).slice(0, 2).join(', ') || 'English';

  return `
    <article class="card speaker-card reveal ${compared ? 'selected-compare' : ''}" data-speaker-card="${escapeHtml(speaker.id)}" style="animation-delay:${delay}ms">
      <div class="speaker-banner ${hasPhoto ? 'has-photo-banner' : ''}" style="background:${grad}">
        ${hasPhoto ? `<img class="speaker-cover-img" src="${escapeHtml(speaker.photoUrl)}" alt="${escapeHtml(speaker.name)}" loading="lazy" />` : ''}
        <div class="speaker-banner-scrim"></div>
        <div class="speaker-banner-top">
          <div class="flex-gap">
            ${speaker.verified ? `<span class="badge badge-light">${icons.check} Verified</span>` : ''}
            <span class="badge badge-light">${escapeHtml(speaker.availabilityLabel || 'Available on Request')}</span>
          </div>
          <div class="flex-gap">
            <button type="button" class="card-action-btn icon-only ${saved ? 'active' : ''}" data-toggle-save="${escapeHtml(speaker.id)}" title="${saved ? 'Remove from shortlist' : 'Save to shortlist'}" aria-label="Save speaker">
              ${icons.bookmark(saved)}
            </button>
            <button type="button" class="card-action-btn ${compared ? 'active' : ''}" data-toggle-compare="${escapeHtml(speaker.id)}" title="Compare speaker">
              ${compared ? '✓ Added' : '+ Compare'}
            </button>
          </div>
        </div>
        ${hasPhoto ? `<a href="/speakers/${escapeHtml(speaker.slug || speaker.id)}" class="speaker-photo-rating" data-link>${escapeHtml(primaryCat)}</a>` : `<a href="/speakers/${escapeHtml(speaker.slug || speaker.id)}" class="speaker-avatar" data-link>${escapeHtml(getInitials(speaker.name))}</a>`}
      </div>
      <div class="speaker-card-body">
        <a href="/speakers/${escapeHtml(speaker.slug || speaker.id)}" data-link>
          <h3>${escapeHtml(speaker.name)}</h3>
        </a>
        <p class="speaker-headline">${escapeHtml(speaker.headline)}</p>
        <p class="speaker-bio">${escapeHtml(speaker.shortBio)}</p>
        <div class="chip-row mb-1">
          ${tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}
        </div>
        <div class="speaker-meta">
          <span class="text-subtle">${escapeHtml(loc)} • ${escapeHtml(langs)}</span>
          <span class="text-subtle" style="font-weight:600">${speaker.yearsOfExperience || 10}+ yrs exp</span>
        </div>
        <div class="speaker-footer-actions">
          <a href="/speakers/${escapeHtml(speaker.slug || speaker.id)}" class="btn btn-secondary btn-sm" style="flex:1" data-link>
            View Profile
          </a>
          <a href="/request?speaker=${encodeURIComponent(speaker.slug || speaker.id)}" class="btn btn-primary btn-sm" style="flex:1" data-link>
            Request Quote
          </a>
        </div>
      </div>
    </article>
  `;
}

export function renderSkeletonCards(count = 6) {
  return Array.from({ length: count })
    .map(
      () => `
    <div class="card" style="padding:0;overflow:hidden">
      <div class="skeleton" style="height:220px;border-radius:0"></div>
      <div style="padding:1.15rem">
        <div class="skeleton" style="height:18px;width:62%;margin-bottom:0.5rem"></div>
        <div class="skeleton" style="height:14px;width:85%;margin-bottom:0.8rem"></div>
        <div class="skeleton" style="height:12px;width:100%;margin-bottom:0.35rem"></div>
        <div class="skeleton" style="height:12px;width:75%"></div>
      </div>
    </div>
  `
    )
    .join('');
}
