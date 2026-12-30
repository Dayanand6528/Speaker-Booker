import { api } from './api.js';
import { store } from './store.js';
import {
  ensureSpeakersCached,
  openCommandPalette,
  openShortlistDrawer,
  renderCompareDock,
} from './components.js';
import { escapeHtml, formatTimeAgo, openDrawer, openModal, roleLabel, showToast } from './ui.js';
import { renderHome } from './pages/home.js';
import { renderSpeakers } from './pages/speakers.js';
import { renderSpeakerDetail } from './pages/speaker-detail.js';
import { renderQuotationRequest } from './pages/quotation-request.js';
import { renderQuotationView } from './pages/quotation-view.js';
import { renderAbout, renderContact } from './pages/contact.js';
import { renderLogin, renderRegister } from './pages/auth.js';
import { renderMyBookings } from './pages/my-bookings.js';
import { renderInvoice } from './pages/invoice.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderLegalPage } from './pages/legal.js';

const appEl = document.getElementById('app');
const authControlsEl = document.getElementById('auth-controls');
const hamburgerBtn = document.getElementById('hamburger-btn');
const shortlistBtn = document.getElementById('header-shortlist-btn');
const shortlistCountEl = document.getElementById('header-shortlist-count');

let currentUser = null;
let userDropdownOpen = false;

function syncHeaderScrollState() {
  const path = window.location.pathname;
  const isHome = path === '/' || path === '';
  const hideQuote = path === '/my-bookings' || path.startsWith('/auth/');
  document.body.classList.toggle('is-home', isHome);
  document.body.classList.toggle('is-solid', !isHome || window.scrollY > 56);
  document.body.classList.toggle('hide-quote-cta', hideQuote);
}
window.addEventListener('scroll', syncHeaderScrollState, { passive: true });

function syncShortlistBadge() {
  const count = store.getShortlist().length;
  if (shortlistCountEl) {
    shortlistCountEl.textContent = String(count);
    shortlistCountEl.style.display = count > 0 ? 'inline-block' : 'none';
  }
  const drawerBadge = document.getElementById('lnav-shortlist-count');
  if (drawerBadge) drawerBadge.textContent = String(count);
}
store.subscribe((event) => {
  if (event === 'shortlist') syncShortlistBadge();
  if (event === 'compare') renderCompareDock();
});
shortlistBtn?.addEventListener('click', openShortlistDrawer);

function highlightActiveNav() {
  const p = window.location.pathname;
  document.querySelectorAll('[data-nav-link]').forEach((a) => {
    const target = a.getAttribute('data-nav-link');
    const active =
      (target === '/speakers' && p.startsWith('/speakers')) ||
      (target === '/about' && p === '/about') ||
      (target === '/contact' && p === '/contact');
    a.classList.toggle('cur', active);
  });
}

async function hydrateFooterContact() {
  try {
    const res = await api.get('/api/contact-info');
    const c = res?.contact || {};
    const set = (id, val, href) => {
      const el = document.getElementById(id);
      if (!el || !val) return;
      el.textContent = val;
      if (href) el.setAttribute('href', href);
    };
    set('bmv-footer-email', c.customerCareEmail, c.customerCareEmail ? `mailto:${c.customerCareEmail}` : null);
    set('bmv-footer-phone', c.customerCarePhone, c.customerCarePhone ? `tel:${c.customerCarePhone.replace(/\s+/g, '')}` : null);
    set('bmv-footer-city', c.officeCity);
    set('bmv-footer-hours', c.supportHours);
  } catch {
    // Keep clean fallback text
  }
}

async function openNotificationsModal() {
  if (!currentUser) return;
  const data = await api.get('/api/notifications');
  const items = data.notifications || [];
  openModal({
    title: `Notifications (${data.unreadCount || 0})`,
    bodyHtml: `
      <div class="flex-between mb-2">
        <span class="text-sm text-muted">Latest quotation, booking, and payment updates.</span>
        <button type="button" class="btn-link" id="modal-notif-read-all">Mark all read</button>
      </div>
      <div class="notif-list" style="max-height:55vh">
        ${items.length
          ? items.map((n) => `
              <button type="button" class="notif-item ${n.readAt ? '' : 'unread'}" data-modal-notif-id="${escapeHtml(n.id)}">
                <strong>${escapeHtml(n.title)}</strong>
                <span>${escapeHtml(n.body)}</span>
                <span style="margin-top:0.2rem;font-size:0.72rem;opacity:0.75">${escapeHtml(formatTimeAgo(n.createdAt))}</span>
              </button>`).join('')
          : '<div class="empty-state" style="padding:1.5rem">No notifications yet.</div>'}
      </div>
    `,
    onMount: (root, close) => {
      root.querySelector('#modal-notif-read-all')?.addEventListener('click', async () => {
        await api.put('/api/notifications/read-all', {});
        close();
        await refreshAuth();
      });
      root.querySelectorAll('[data-modal-notif-id]').forEach((el) => {
        el.addEventListener('click', async () => {
          await api.put(`/api/notifications/${encodeURIComponent(el.dataset.modalNotifId)}/read`, {});
          close();
          await refreshAuth();
        });
      });
    },
  });
}

function openMobileMenu() {
  const isAdmin = Boolean(currentUser && (currentUser.roles.includes('SUPER_ADMIN') || currentUser.roles.includes('SUB_ADMIN')));
  const path = window.location.pathname;
  const hideQuote = path === '/my-bookings' || path.startsWith('/auth/');
  const unread = currentUser?.unreadNotifications || 0;

  openDrawer({
    title: 'BookMyVakta',
    side: 'left',
    showHeader: true,
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:0.2rem">
        <a href="/" class="left-nav-link ${path === '/' ? 'active' : ''}" data-lnav data-link><span>Home</span></a>
        <a href="/speakers" class="left-nav-link ${path.startsWith('/speakers') ? 'active' : ''}" data-lnav data-link><span>Speakers</span></a>
        <a href="/#categories" class="left-nav-link" data-lnav data-link><span>Categories</span></a>
        <a href="/about" class="left-nav-link ${path === '/about' ? 'active' : ''}" data-lnav data-link><span>About Us</span></a>
        <a href="/contact" class="left-nav-link ${path === '/contact' ? 'active' : ''}" data-lnav data-link><span>Contact</span></a>
        ${hideQuote ? '' : `<a href="/request" class="left-nav-link ${path.startsWith('/request') ? 'active' : ''}" data-lnav data-link><span>Request a Quotation</span></a>`}
        <button type="button" class="left-nav-link" id="lnav-shortlist"><span>My Shortlist</span><span class="badge badge-neutral" id="lnav-shortlist-count">${store.getShortlist().length}</span></button>
        <hr style="border:0;border-top:1px solid var(--line);margin:0.75rem 0" />
        ${currentUser
          ? `
            <a href="/my-bookings" class="left-nav-link" data-lnav data-link><span>My Dashboard</span></a>
            <button type="button" class="left-nav-link" id="lnav-notifications"><span>Notifications</span><span class="badge badge-neutral">${unread}</span></button>
            ${isAdmin ? `<a href="/dashboard" class="left-nav-link" data-lnav data-link><span>Admin Console</span></a>` : ''}
            <button type="button" class="left-nav-link" id="lnav-logout" style="color:var(--red)"><span>Sign Out</span></button>
          `
          : `<a href="/auth/login" class="left-nav-link" data-lnav data-link><span>Sign In / Sign Up</span></a>`}
      </div>
    `,
    onMount: (root, close) => {
      hamburgerBtn?.setAttribute('aria-expanded', 'true');
      const wrapClose = () => {
        hamburgerBtn?.setAttribute('aria-expanded', 'false');
        close();
      };
      root.querySelectorAll('[data-lnav]').forEach((a) => a.addEventListener('click', wrapClose));
      document.getElementById('lnav-shortlist')?.addEventListener('click', () => { wrapClose(); openShortlistDrawer(); });
      document.getElementById('lnav-notifications')?.addEventListener('click', () => { wrapClose(); openNotificationsModal(); });
      document.getElementById('lnav-logout')?.addEventListener('click', async () => {
        try { await api.post('/api/auth/logout', {}); } catch { /* ignore */ }
        api.setAuthToken(null);
        currentUser = null;
        renderHeaderAuth();
        wrapClose();
        showToast('Signed out', 'info');
        navigate('/');
      });
    },
  });
}
hamburgerBtn?.addEventListener('click', openMobileMenu);

// Ctrl+K Quick Search still works silently as power-user shortcut
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openCommandPalette({ navigate, user: currentUser, toggleTheme: () => {} });
  }
});

async function refreshAuth() {
  try {
    const res = await api.get('/api/auth/me');
    currentUser = res.user;
  } catch (err) {
    if (err?.status === 401) {
      api.setAuthToken(null);
      currentUser = null;
    }
  }
  renderHeaderAuth();
}

function renderHeaderAuth() {
  if (!authControlsEl) return;
  if (!currentUser) {
    authControlsEl.innerHTML = `<a href="/auth/login" data-link style="text-decoration:none;white-space:nowrap">Sign In</a>`;
    return;
  }
  const unread = currentUser.unreadNotifications || 0;
  const isAdmin = currentUser.roles.includes('SUPER_ADMIN') || currentUser.roles.includes('SUB_ADMIN');
  const firstName = currentUser.fullName.split(' ')[0];
  const initial = (firstName[0] || 'U').toUpperCase();

  authControlsEl.innerHTML = `
    <button type="button" class="ph-user-btn" id="user-menu-btn" aria-expanded="false">
      <span class="ph-user-dot">${currentUser.avatarUrl ? `<img src="${escapeHtml(currentUser.avatarUrl)}" alt="" />` : escapeHtml(initial)}</span>
      <span>${escapeHtml(firstName)}</span>
    </button>
    <div id="user-dropdown-mount"></div>
  `;

  document.getElementById('user-menu-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    userDropdownOpen = !userDropdownOpen;
    const mount = document.getElementById('user-dropdown-mount');
    const trigger = document.getElementById('user-menu-btn');
    trigger?.setAttribute('aria-expanded', String(userDropdownOpen));
    if (!userDropdownOpen) { mount.innerHTML = ''; return; }

    mount.innerHTML = `
      <div class="user-dropdown" role="menu" style="color:var(--ink);border-radius:0">
        <div class="user-dropdown-head">
          <strong style="display:block;font-size:0.92rem">${escapeHtml(currentUser.fullName)}</strong>
          <div class="text-subtle" style="font-size:0.78rem;overflow:hidden;text-overflow:ellipsis">${escapeHtml(currentUser.email)}</div>
          <div class="mt-1"><span class="badge badge-accent">${escapeHtml(roleLabel(currentUser.role))}</span></div>
        </div>
        <div class="user-dropdown-actions">
          <a href="/my-bookings" class="user-dropdown-item" data-user-nav data-link>My Dashboard</a>
          <button type="button" class="user-dropdown-item" id="user-dropdown-notifs">Notifications${unread > 0 ? ` (${unread})` : ''}</button>
          ${isAdmin ? `<a href="/dashboard" class="user-dropdown-item" data-user-nav data-link>Admin Console</a>` : ''}
          <button type="button" class="user-dropdown-item danger" id="user-dropdown-logout">Sign Out</button>
        </div>
      </div>
    `;
    mount.querySelectorAll('[data-user-nav]').forEach((a) => {
      a.addEventListener('click', () => { userDropdownOpen = false; mount.innerHTML = ''; });
    });
    document.getElementById('user-dropdown-notifs')?.addEventListener('click', () => {
      userDropdownOpen = false; mount.innerHTML = ''; openNotificationsModal();
    });
    document.getElementById('user-dropdown-logout')?.addEventListener('click', async () => {
      try { await api.post('/api/auth/logout', {}); } catch { /* ignore */ }
      api.setAuthToken(null);
      currentUser = null;
      userDropdownOpen = false;
      renderHeaderAuth();
      showToast('Signed out', 'info');
      navigate('/');
    });
  });
}

document.addEventListener('click', (e) => {
  if (userDropdownOpen && !e.target.closest('#auth-controls')) {
    userDropdownOpen = false;
    document.getElementById('user-menu-btn')?.setAttribute('aria-expanded', 'false');
    const mount = document.getElementById('user-dropdown-mount');
    if (mount) mount.innerHTML = '';
  }
});

const routes = [
  { pattern: /^\/$/, handler: renderHome },
  { pattern: /^\/speakers$/, handler: renderSpeakers },
  { pattern: /^\/speakers\/([^/]+)$/, keys: ['id'], handler: renderSpeakerDetail },
  { pattern: /^\/request(\/booking)?$/, handler: renderQuotationRequest },
  { pattern: /^\/quotations\/([^/]+)$/, keys: ['id'], handler: renderQuotationView },
  { pattern: /^\/about$/, handler: renderAbout },
  { pattern: /^\/contact$/, handler: renderContact },
  { pattern: /^\/auth\/login$/, handler: renderLogin },
  { pattern: /^\/auth\/register$/, handler: renderRegister },
  { pattern: /^\/my-bookings$/, handler: renderMyBookings },
  { pattern: /^\/invoices\/([^/]+)$/, keys: ['id'], handler: renderInvoice },
  { pattern: /^\/dashboard$/, handler: renderDashboard },
  { pattern: /^\/legal\/([^/]+)$/, keys: ['slug'], handler: renderLegalPage },
  { pattern: /^\/legal$/, handler: renderLegalPage },
];

async function navigate(target, { replace = false } = {}) {
  if (userDropdownOpen) {
    userDropdownOpen = false;
    const mount = document.getElementById('user-dropdown-mount');
    if (mount) mount.innerHTML = '';
  }
  const url = new URL(target, window.location.origin);
  if (replace) window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  else window.history.pushState({}, '', url.pathname + url.search + url.hash);
  await renderCurrentRoute();
  if (url.hash) {
    const el = document.querySelector(url.hash);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  } else {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

async function renderCurrentRoute() {
  const pathname = window.location.pathname.length > 1
    ? window.location.pathname.replace(/\/+$/, '')
    : '/';
  const query = new URLSearchParams(window.location.search);
  syncHeaderScrollState();
  highlightActiveNav();

  let matched = null;
  let params = {};
  for (const r of routes) {
    const m = pathname.match(r.pattern);
    if (m) {
      matched = r;
      if (r.keys) r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      break;
    }
  }

  try {
    if (!matched) {
      appEl.innerHTML = `
        <div class="container">
          <div class="card empty-state" style="padding:3.5rem">
            <h1 style="font-family:var(--serif);margin:0 0 0.5rem">Page not found</h1>
            <p>The page you requested does not exist.</p>
            <a href="/" class="btn btn-primary" data-link>Back to Home</a>
          </div>
        </div>
      `;
      return;
    }

    if (currentUser && (pathname.startsWith('/request') || pathname === '/my-bookings' || pathname === '/dashboard')) {
      await refreshAuth();
    }

    await matched.handler(appEl, {
      params,
      query,
      user: currentUser,
      navigate,
      refreshAuth,
      toggleTheme: () => {},
      onAuthChange: async (user) => {
        currentUser = user;
        renderHeaderAuth();
      },
    });
    syncHeaderScrollState();
  } catch (err) {
    console.error('[ui] Route error:', err);
    if (err?.status === 401) {
      api.setAuthToken(null);
      currentUser = null;
      renderHeaderAuth();
      if (!pathname.startsWith('/auth/')) {
        showToast('Session expired — please sign in again', 'info');
        const next = encodeURIComponent(window.location.pathname + window.location.search);
        await navigate(`/auth/login?next=${next}`, { replace: true });
        return;
      }
    }
    appEl.innerHTML = `
      <div class="container">
        <div class="card empty-state">
          <h2>Something went wrong</h2>
          <p class="text-muted">${escapeHtml(err.message || 'Unexpected error')}</p>
          <a href="/" class="btn btn-secondary" data-link>Return Home</a>
        </div>
      </div>
    `;
  }
}

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-link]');
  if (!link) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.target === '_blank') return;
  const href = link.getAttribute('href');
  if (!href || href.startsWith('http') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
  e.preventDefault();
  navigate(href);
});

window.addEventListener('popstate', () => { renderCurrentRoute(); });

(async function init() {
  try {
    syncShortlistBadge();
    syncHeaderScrollState();
    await Promise.all([refreshAuth(), ensureSpeakersCached(), hydrateFooterContact()]);
    renderCompareDock();
    await renderCurrentRoute();
  } catch (err) {
    console.error('[ui] Startup error:', err);
    appEl.innerHTML = `
      <div class="container">
        <div class="card empty-state" style="padding:3rem">
          <h2>Unable to load BookMyVakta</h2>
          <p class="text-muted">${escapeHtml(err?.message || 'Unexpected startup error')}</p>
          <button type="button" class="btn btn-primary" id="startup-retry-btn">Retry</button>
        </div>
      </div>
    `;
    document.getElementById('startup-retry-btn')?.addEventListener('click', () => window.location.reload());
  }
})();
