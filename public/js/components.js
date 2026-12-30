import { api } from './api.js';
import { store } from './store.js';
import {
  categoryLabel,
  escapeHtml,
  formatDate,
  getInitials,
  icons,
  openDrawer,
  openModal,
  showToast,
  speakerAvatarHtml,
  speakerGradient,
} from './ui.js';

export async function ensureSpeakersCached() {
  let list = store.getCachedSpeakers();
  if (!list.length) {
    try {
      const res = await api.get('/api/speakers');
      list = res.speakers || [];
      store.setCachedSpeakers(list);
    } catch {
      list = [];
    }
  }
  return list;
}

export async function openQuickViewModal(idOrSlug) {
  const res = await api.get(`/api/speakers/${encodeURIComponent(idOrSlug)}`);
  const s = res.speaker;
  const saved = store.isSaved(s.id);
  const compared = store.isCompared(s.id);
  const nextSlot = (s.availability || [])[0];

  openModal({
    title: s.name,
    bodyHtml: `
      <div class="detail-hero" style="background:${speakerGradient(s.slug || s.name)};padding:1.35rem;margin-bottom:1rem">
        ${speakerAvatarHtml(s)}
        <div style="flex:1">
          <div class="flex-gap mb-1">
            ${s.verified ? `<span class="badge badge-light">${icons.check} Verified</span>` : ''}
            <span class="badge badge-light">${escapeHtml(s.city || 'India')}</span>
            ${s.ratingCount ? `<span class="badge badge-light">★ ${Number(s.ratingAverage).toFixed(2)}</span>` : ''}
          </div>
          <div style="font-size:1.1rem;font-weight:700">${escapeHtml(s.headline)}</div>
          <div style="opacity:0.9;font-size:0.86rem;margin-top:0.2rem">${escapeHtml(s.availabilityLabel || 'Available on Request')} • ${s.yearsOfExperience || 10}+ yrs experience</div>
        </div>
      </div>

      <p class="text-muted text-sm" style="margin:0 0 1rem">${escapeHtml(s.longBio || s.shortBio)}</p>

      <div class="kv-grid mb-2">
        <div class="kv-item"><span>Languages</span><strong>${escapeHtml((s.languages || []).join(', ') || 'English')}</strong></div>
        <div class="kv-item"><span>Location</span><strong>${escapeHtml([s.city, s.state].filter(Boolean).join(', ') || 'India')}</strong></div>
        <div class="kv-item"><span>Next Open Window</span><strong>${nextSlot ? escapeHtml(formatDate(nextSlot.date)) : 'On Request'}</strong></div>
      </div>

      ${(s.presentationTopics || []).length
        ? `<div class="mb-2"><div class="text-subtle" style="font-size:0.75rem;font-weight:700;text-transform:uppercase;margin-bottom:0.4rem">Signature Topics</div><div class="chip-row">${s.presentationTopics.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div></div>`
        : ''}

      <div class="flex-between mt-3" style="padding-top:1rem;border-top:1px solid var(--border)">
        <div class="flex-gap">
          <button type="button" class="btn btn-secondary btn-sm" id="qv-save">${icons.bookmark(saved)} ${saved ? 'Saved' : 'Save'}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="qv-compare">${icons.scale} ${compared ? 'Compared' : 'Compare'}</button>
        </div>
        <div class="flex-gap">
          <a href="/speakers/${escapeHtml(s.slug || s.id)}" class="btn btn-ghost btn-sm" id="qv-full" data-link>Full Profile →</a>
          <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn btn-primary btn-sm" id="qv-req" data-link>Request a Quotation</a>
        </div>
      </div>
    `,
    onMount: (_root, close) => {
      document.getElementById('qv-save')?.addEventListener('click', (e) => {
        const nowSaved = store.toggleShortlist(s.id);
        e.currentTarget.innerHTML = `${icons.bookmark(nowSaved)} ${nowSaved ? 'Saved' : 'Save'}`;
        showToast(nowSaved ? `Saved ${s.name} to shortlist` : `Removed ${s.name} from shortlist`, 'info');
      });
      document.getElementById('qv-compare')?.addEventListener('click', (e) => {
        const res = store.toggleCompare(s.id);
        if (res.limitReached) {
          showToast('You can compare up to 3 speakers at once', 'error');
          return;
        }
        e.currentTarget.innerHTML = `${icons.scale} ${res.added ? 'Compared' : 'Compare'}`;
      });
      document.getElementById('qv-full')?.addEventListener('click', close);
      document.getElementById('qv-req')?.addEventListener('click', close);
    },
  });
}

export async function openCompareModal() {
  const speakers = await ensureSpeakersCached();
  const ids = store.getCompare();
  const selected = ids.map((id) => speakers.find((s) => s.id === id)).filter(Boolean);
  if (selected.length < 2) {
    showToast('Add at least 2 speakers to compare side-by-side', 'info');
    return;
  }

  openModal({
    title: `Compare Speakers (${selected.length})`,
    wide: true,
    bodyHtml: `
      <div class="table-wrap">
        <table class="data-table compare-table">
          <thead>
            <tr>
              <th>Metric</th>
              ${selected
                .map(
                  (s) => `
                <th>
                  <div class="flex-gap">
                    ${speakerAvatarHtml(s, 'speaker-avatar-sm')}
                    <div>
                      <div style="color:var(--text);font-size:0.95rem">${escapeHtml(s.name)}</div>
                      <div style="font-weight:400;font-size:0.75rem;color:var(--text-subtle);text-transform:none">${escapeHtml(s.city || 'India')}</div>
                    </div>
                  </div>
                </th>
              `
                )
                .join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Headline</td>
              ${selected.map((s) => `<td class="text-sm">${escapeHtml(s.headline)}</td>`).join('')}
            </tr>
            <tr>
              <td>Experience</td>
              ${selected.map((s) => `<td><strong>${s.yearsOfExperience || 10}+ yrs</strong></td>`).join('')}
            </tr>
            <tr>
              <td>Availability</td>
              ${selected.map((s) => `<td><span class="badge badge-info">${escapeHtml(s.availabilityLabel || 'Available on Request')}</span></td>`).join('')}
            </tr>
            <tr>
              <td>Formats</td>
              ${selected.map((s) => `<td class="text-sm">${escapeHtml((s.eventModes || ['offline', 'online']).join(', '))}</td>`).join('')}
            </tr>
            <tr>
              <td>Verification</td>
              ${selected.map((s) => `<td>${s.verified ? '<span class="badge badge-success">Verified</span>' : '<span class="badge badge-warning">Pending</span>'}</td>`).join('')}
            </tr>
            <tr>
              <td>Categories</td>
              ${selected.map((s) => `<td><div class="chip-row">${(s.categories || []).map((c) => `<span class="tag">${escapeHtml(categoryLabel(c))}</span>`).join('')}</div></td>`).join('')}
            </tr>
            <tr>
              <td>Expertise</td>
              ${selected.map((s) => `<td><div class="chip-row">${(s.expertise || []).map((e) => `<span class="tag">${escapeHtml(e)}</span>`).join('')}</div></td>`).join('')}
            </tr>
            <tr>
              <td>Languages</td>
              ${selected.map((s) => `<td class="text-sm">${escapeHtml((s.languages || []).join(', '))}</td>`).join('')}
            </tr>
            <tr>
              <td>Action</td>
              ${selected
                .map(
                  (s) => `
                <td>
                  <div class="flex-gap">
                    <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn btn-primary btn-sm" data-cmp-nav data-link>Request</a>
                    <button type="button" class="btn btn-ghost btn-sm" data-cmp-remove="${escapeHtml(s.id)}">Remove</button>
                  </div>
                </td>
              `
                )
                .join('')}
            </tr>
          </tbody>
        </table>
      </div>
    `,
    onMount: (root, close) => {
      root.querySelectorAll('[data-cmp-nav]').forEach((a) => a.addEventListener('click', close));
      root.querySelectorAll('[data-cmp-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          store.toggleCompare(btn.dataset.cmpRemove);
          if (store.getCompare().length < 2) close();
          else openCompareModal();
        });
      });
    },
  });
}

export async function renderCompareDock() {
  const root = document.getElementById('compare-dock-root');
  if (!root) return;
  const ids = store.getCompare();
  if (!ids.length) {
    root.innerHTML = '';
    return;
  }
  const speakers = await ensureSpeakersCached();
  const selected = ids.map((id) => speakers.find((s) => s.id === id)).filter(Boolean);
  if (!selected.length) {
    root.innerHTML = '';
    return;
  }

  root.innerHTML = `
    <div class="compare-dock">
      <span style="font-size:0.8rem;font-weight:700;opacity:0.8">Compare (${selected.length}/3):</span>
      ${selected
        .map(
          (s) => `
        <span class="compare-pill">
          ${s.photoUrl ? `<img src="${escapeHtml(s.photoUrl)}" alt="${escapeHtml(s.name)}" style="width:20px;height:20px;border-radius:50%;object-fit:cover;object-position:top center" />` : `<span style="width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font-size:0.65rem;background:${speakerGradient(s.slug || s.name)}">${escapeHtml(getInitials(s.name))}</span>`}
          <span>${escapeHtml(s.name.split(' ').slice(0, 2).join(' '))}</span>
          <button type="button" data-dock-remove="${escapeHtml(s.id)}" aria-label="Remove">×</button>
        </span>
      `
        )
        .join('')}
      <button type="button" class="btn btn-primary btn-sm" id="dock-open-compare" ${selected.length < 2 ? 'disabled' : ''}>
        Compare Side-by-Side
      </button>
      <button type="button" class="btn btn-ghost btn-sm" style="color:inherit;opacity:0.75" id="dock-clear-compare">Clear</button>
    </div>
  `;

  root.querySelectorAll('[data-dock-remove]').forEach((btn) => {
    btn.addEventListener('click', () => store.toggleCompare(btn.dataset.dockRemove));
  });
  document.getElementById('dock-open-compare')?.addEventListener('click', openCompareModal);
  document.getElementById('dock-clear-compare')?.addEventListener('click', () => store.clearCompare());
}

export async function openShortlistDrawer() {
  const speakers = await ensureSpeakersCached();
  const renderBody = () => {
    const ids = store.getShortlist();
    const saved = ids.map((id) => speakers.find((s) => s.id === id)).filter(Boolean);
    if (!saved.length) {
      return `
        <div class="empty-state">
          <p>Your shortlist is empty.</p>
          <p class="text-sm text-subtle">Click the bookmark icon on any speaker card to save candidates for your event.</p>
          <a href="/speakers" class="btn btn-primary btn-sm" data-drawer-nav data-link>Browse Speakers</a>
        </div>
      `;
    }
    return `
      <div style="display:flex;flex-direction:column;gap:0.85rem">
        ${saved
          .map(
            (s) => `
          <div class="card" style="padding:0.9rem">
            <div class="flex-gap" style="align-items:flex-start">
              ${speakerAvatarHtml(s, 'speaker-avatar-sm')}
              <div style="flex:1;min-width:0">
                <a href="/speakers/${escapeHtml(s.slug || s.id)}" data-drawer-nav data-link><strong>${escapeHtml(s.name)}</strong></a>
                <div class="text-subtle" style="font-size:0.78rem">${escapeHtml(s.headline)}</div>
                <div class="text-sm mt-1"><span class="badge badge-neutral">${escapeHtml(s.availabilityLabel || 'Available on Request')}</span></div>
              </div>
              <button type="button" class="icon-btn" style="width:28px;height:28px" data-sl-remove="${escapeHtml(s.id)}" title="Remove">×</button>
            </div>
            <div class="flex-gap mt-2">
              <a href="/request?speaker=${encodeURIComponent(s.slug || s.id)}" class="btn btn-primary btn-sm" style="flex:1" data-drawer-nav data-link>Request Quote</a>
              <button type="button" class="btn btn-secondary btn-sm" data-sl-compare="${escapeHtml(s.id)}">${store.isCompared(s.id) ? '✓ Compared' : '+ Compare'}</button>
            </div>
          </div>
        `
          )
          .join('')}
        <button type="button" class="btn btn-ghost btn-sm" id="sl-clear-all">Clear shortlist</button>
      </div>
    `;
  };

  openDrawer({
    title: `Saved Shortlist (${store.getShortlist().length})`,
    bodyHtml: renderBody(),
    onMount: (root, close) => {
      const bindEvents = () => {
        root.querySelectorAll('[data-drawer-nav]').forEach((a) => a.addEventListener('click', close));
        root.querySelectorAll('[data-sl-remove]').forEach((btn) => {
          btn.addEventListener('click', () => {
            store.toggleShortlist(btn.dataset.slRemove);
            root.querySelector('.drawer-body').innerHTML = renderBody();
            root.querySelector('.drawer-head h3').textContent = `Saved Shortlist (${store.getShortlist().length})`;
            bindEvents();
          });
        });
        root.querySelectorAll('[data-sl-compare]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const res = store.toggleCompare(btn.dataset.slCompare);
            if (res.limitReached) showToast('Compare up to 3 speakers', 'error');
            else {
              btn.textContent = res.added ? '✓ Compared' : '+ Compare';
            }
          });
        });
        document.getElementById('sl-clear-all')?.addEventListener('click', () => {
          store.clearShortlist();
          root.querySelector('.drawer-body').innerHTML = renderBody();
          root.querySelector('.drawer-head h3').textContent = 'Saved Shortlist (0)';
          bindEvents();
        });
      };
      bindEvents();
    },
  });
}

export async function openCommandPalette({ navigate, user, toggleTheme }) {
  const root = document.getElementById('cmd-root');
  if (!root) return;
  if (root.innerHTML) {
    root.innerHTML = '';
    return;
  }

  const speakers = await ensureSpeakersCached();
  let bookings = [];
  if (user) {
    try {
      const res = await api.get('/api/bookings?limit=20');
      bookings = res.bookings || [];
    } catch {
      bookings = [];
    }
  }

  const isAdminPanelUser = Boolean(user?.roles?.includes('SUPER_ADMIN') || user?.roles?.includes('SUB_ADMIN'));
  const baseItems = [
    { group: 'Pages', label: 'Home', sub: 'Overview & How Speaker Booking Works', action: () => navigate('/') },
    { group: 'Pages', label: 'Speaker Directory', sub: 'Filter, browse, and compare verified speakers', action: () => navigate('/speakers') },
    { group: 'Pages', label: 'Request a Quotation', sub: 'Submit event details for a custom quotation', action: () => navigate('/request') },
    { group: 'Pages', label: 'About Us', sub: 'Our platform and curated workflow', action: () => navigate('/about') },
    { group: 'Pages', label: 'Contact & Support', sub: 'Customer-care phone, email & hours', action: () => navigate('/contact') },
    ...(user
      ? [{ group: 'Pages', label: 'My Dashboard', sub: 'Quotation requests, quotations, bookings, payments & refunds', action: () => navigate('/my-bookings') }]
      : [
          { group: 'Pages', label: 'Sign In / Sign Up', sub: 'Access your dashboard or create an account', action: () => navigate('/auth/login') },
        ]),
    ...(isAdminPanelUser
      ? [{ group: 'Pages', label: 'Admin Console', sub: 'Quotations, bookings, manual payments & refunds', action: () => navigate('/dashboard') }]
      : []),
    { group: 'Actions', label: 'Open Saved Shortlist', sub: `${store.getShortlist().length} saved speaker(s)`, action: () => openShortlistDrawer() },
    { group: 'Actions', label: 'Compare Selected Speakers', sub: `${store.getCompare().length}/3 selected`, action: () => openCompareModal() },
    { group: 'Actions', label: 'Toggle Dark / Lemon Light Theme', sub: 'Switch appearance theme', action: toggleTheme },
    ...speakers.map((s) => ({
      group: 'Speakers',
      label: s.name,
      sub: `${s.headline} • ${[s.city, s.state].filter(Boolean).join(', ') || 'India'}`,
      action: () => navigate(`/speakers/${s.slug || s.id}`),
    })),
    ...bookings.map((b) => ({
      group: 'Bookings',
      label: `${b.reference} — ${b.eventName}`,
      sub: `${b.status.replace(/_/g, ' ')} • ${b.venueCity || 'TBD'}`,
      action: () => navigate(isAdminPanelUser ? '/dashboard' : '/my-bookings'),
    })),
  ];

  let activeIdx = 0;
  let filtered = baseItems;

  const close = () => {
    root.innerHTML = '';
    window.removeEventListener('keydown', onKey);
  };

  root.innerHTML = `
    <div class="cmd-backdrop" id="cmd-backdrop">
      <div class="cmd-panel" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="cmd-input-wrap">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="text" class="cmd-input" id="cmd-input" placeholder="Search speakers, pages, bookings, or actions…" autocomplete="off" />
          <kbd>Esc</kbd>
        </div>
        <div class="cmd-results" id="cmd-results"></div>
        <div class="cmd-foot">
          <span>↑↓ Navigate • Enter Select</span>
          <span>Ctrl+K to toggle</span>
        </div>
      </div>
    </div>
  `;

  const input = document.getElementById('cmd-input');
  const resultsEl = document.getElementById('cmd-results');

  const paint = () => {
    if (!filtered.length) {
      resultsEl.innerHTML = `<div class="empty-state" style="padding:1.5rem">No matches for "${escapeHtml(input.value)}"</div>`;
      return;
    }
    let lastGroup = '';
    resultsEl.innerHTML = filtered
      .map((item, idx) => {
        const head = item.group !== lastGroup ? `<div class="cmd-group-label">${escapeHtml(item.group)}</div>` : '';
        lastGroup = item.group;
        return `${head}<button type="button" class="cmd-item ${idx === activeIdx ? 'active' : ''}" data-cmd-idx="${idx}"><span><strong>${escapeHtml(item.label)}</strong></span><span class="cmd-item-sub">${escapeHtml(item.sub)}</span></button>`;
      })
      .join('');

    resultsEl.querySelectorAll('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = filtered[Number(btn.dataset.cmdIdx)];
        close();
        chosen?.action();
      });
    });
    resultsEl.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' });
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % Math.max(1, filtered.length);
      paint();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length);
      paint();
    } else if (e.key === 'Enter' && filtered[activeIdx]) {
      e.preventDefault();
      const chosen = filtered[activeIdx];
      close();
      chosen.action();
    }
  };

  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    filtered = q
      ? baseItems.filter((it) => `${it.label} ${it.sub} ${it.group}`.toLowerCase().includes(q))
      : baseItems;
    activeIdx = 0;
    paint();
  });

  document.getElementById('cmd-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'cmd-backdrop') close();
  });

  window.addEventListener('keydown', onKey);
  paint();
  input.focus();
}

export function bindSpeakerCardActions(container) {
  container.querySelectorAll('[data-toggle-save]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.dataset.toggleSave;
      const saved = store.toggleShortlist(id);
      btn.classList.toggle('active', saved);
      btn.innerHTML = icons.bookmark(saved);
      showToast(saved ? 'Saved to shortlist' : 'Removed from shortlist', 'info');
    });
  });

  container.querySelectorAll('[data-toggle-compare]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.dataset.toggleCompare;
      const res = store.toggleCompare(id);
      if (res.limitReached) {
        showToast('Compare up to 3 speakers at a time', 'error');
        return;
      }
      btn.classList.toggle('active', res.added);
      btn.textContent = res.added ? '✓ Added' : '+ Compare';
      btn.closest('[data-speaker-card]')?.classList.toggle('selected-compare', res.added);
    });
  });

  container.querySelectorAll('[data-quick-view]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openQuickViewModal(btn.dataset.quickView);
    });
  });
}
