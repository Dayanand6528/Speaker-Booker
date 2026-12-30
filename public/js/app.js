import { api } from './api.js';
import { store } from './store.js';
import {
  ensureSpeakersCached,
  openCommandPalette,
  openShortlistDrawer,
  renderCompareDock,
} from './components.js';
import { escapeHtml, formatTimeAgo, icons, openDrawer, openModal, roleLabel, showToast } from './ui.js';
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
const cmdTrigger = document.getElementById('cmd-trigger');
const themeToggleBtn = document.getElementById('theme-toggle');
const footerCmdBtn = document.getElementById('footer-cmd-btn');

let currentUser = null;
let userDropdownOpen = false;

// Strictly two themes only: 'dark' and 'light' (Lemon tone)
const themeColorMeta = document.getElementById('theme-color-meta');
const footerThemeToggle = document.getElementById('footer-theme-toggle');
const footerThemeLabel = document.getElementById('footer-theme-label');

function safeReadTheme() {
  try {
    const saved = localStorage.getItem('sb_theme');
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}
function applyTheme(rawTheme) {
  const theme = rawTheme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem('sb_theme', theme); } catch { /* ignore */ }
  const nextLabel = theme === 'dark' ? 'Switch to Lemon Light theme' : 'Switch to Dark theme';
  const themeText = theme === 'dark' ? 'Dark' : 'Lemon Light';
  if (themeToggleBtn) {
    themeToggleBtn.innerHTML = theme === 'dark' ? icons.sun : icons.moon;
    themeToggleBtn.setAttribute('title', nextLabel);
    themeToggleBtn.setAttribute('aria-label', nextLabel);
  }
  if (footerThemeLabel) footerThemeLabel.textContent = themeText;
  if (footerThemeToggle) footerThemeToggle.setAttribute('aria-label', nextLabel);
  const dashThemeBtn = document.getElementById('dash-theme-toggle');
  if (dashThemeBtn) {
    dashThemeBtn.innerHTML = theme === 'dark' ? icons.sun : icons.moon;
    dashThemeBtn.setAttribute('title', nextLabel);
    dashThemeBtn.setAttribute('aria-label', nextLabel);
  }
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', theme === 'dark' ? '#0d0d10' : '#fcfbe8');
  }
  const appleBar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (appleBar) {
    appleBar.setAttribute('content', theme === 'dark' ? 'black-translucent' : 'default');
  }
}
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  applyTheme(next);
}
applyTheme(safeReadTheme() || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
themeToggleBtn?.addEventListener('click', toggleTheme);
footerThemeToggle?.addEventListener('click', toggleTheme);

// Reactive shortlist badge inside open drawer + compare dock sync
function syncShortlistBadge() {
  const count = store.getShortlist().length;
  const drawerBadge = document.getElementById('lnav-shortlist-count');
  if (drawerBadge) drawerBadge.textContent = String(count);
}
store.subscribe((event) => {
  if (event === 'shortlist') syncShortlistBadge();
  if (event === 'compare') renderCompareDock();
});

async function openNotificationsModal() {
  if (!currentUser) return;
  const data = await api.get('/api/notifications');
  const items = data.notifications || [];
  openModal({
    title: `Notifications (${data.unreadCount || 0})`,
    bodyHtml: `
      <div class="flex-between mb-2">
        <span class="text-sm text-muted">Latest booking, payment, and security updates.</span>
        <button type="button" class="btn-link" id="modal-notif-read-all">Mark all read</button>
      </div>
      <div class="notif-list" style="max-height:55vh">
        ${
          items.length
            ? items
                .map(
                  (n) => `
            <button type="button" class="notif-item ${n.readAt ? '' : 'unread'}" data-modal-notif-id="${escapeHtml(n.id)}">
              <strong>${escapeHtml(n.title)}</strong>
              <span>${escapeHtml(n.body)}</span>
              <span style="margin-top:0.2rem;font-size:0.72rem;opacity:0.75">${escapeHtml(formatTimeAgo(n.createdAt))}</span>
            </button>
          `
                )
                .join('')
            : '<div class="empty-state" style="padding:1.5rem">No notifications yet.</div>'
        }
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

// Left-hand side merged 3-line navigation drawer (houses navigation, search, shortlist, notifications & account controls — theme toggle lives in dashboards)
function openLeftNav() {
  const isAdmin = Boolean(currentUser && (currentUser.roles.includes('SUPER_ADMIN') || currentUser.roles.includes('SUB_ADMIN')));
  const path = window.location.pathname;
  const userInitials = currentUser
    ? currentUser.fullName.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()
    : '';
  const unread = currentUser?.unreadNotifications || 0;

  openDrawer({
    title: '',
    side: 'left',
    showHeader: false,
    bodyHtml: `
      <div class="left-nav-top">
        <div class="left-nav-section">
          <div class="left-nav-heading">Explore</div>
          <a href="/" class="left-nav-link ${path === '/' ? 'active' : ''}" data-lnav data-link><span>Home</span></a>
          <a href="/speakers" class="left-nav-link ${path.startsWith('/speakers') ? 'active' : ''}" data-lnav data-link><span>Speaker Directory</span></a>
          <a href="/request" class="left-nav-link ${path.startsWith('/request') ? 'active' : ''}" data-lnav data-link><span>Request a Quotation</span></a>
          <a href="/about" class="left-nav-link ${path === '/about' ? 'active' : ''}" data-lnav data-link><span>About Us</span></a>
          <a href="/contact" class="left-nav-link ${path === '/contact' ? 'active' : ''}" data-lnav data-link><span>Contact &amp; Support</span></a>
          <button type="button" class="left-nav-link" id="lnav-shortlist"><span>Saved Shortlist</span><span class="badge badge-neutral" id="lnav-shortlist-count">${store.getShortlist().length}</span></button>
        </div>

        ${
          currentUser
            ? `
          <div class="left-nav-section">
            <div class="left-nav-heading">Workspace</div>
            <a href="/my-bookings" class="left-nav-link ${path === '/my-bookings' ? 'active' : ''}" data-lnav data-link><span>My Bookings</span></a>
            <button type="button" class="left-nav-link" id="lnav-notifications"><span>Notifications</span>${unread > 0 ? `<span class="badge badge-accent">${unread}</span>` : '<span class="badge badge-neutral">0</span>'}</button>
            ${isAdmin ? `<a href="/dashboard" class="left-nav-link ${path === '/dashboard' ? 'active' : ''}" data-lnav data-link><span>Admin Console</span></a>` : ''}
          </div>
        `
            : ''
        }
      </div>

      <div class="left-nav-footer">
        <div class="left-nav-user-menu hidden" id="lnav-user-menu" role="menu">
          ${
            currentUser
              ? `
            <a href="/my-bookings?tab=profile" class="left-nav-link" data-lnav data-link><span>Profile Details</span></a>
            <a href="/my-bookings?tab=profile#security" class="left-nav-link" data-lnav data-link><span>Security</span></a>
            <button type="button" class="left-nav-link" id="lnav-logout" style="color:var(--danger)"><span>Sign Out</span></button>
          `
              : `
            <a href="/auth/login" class="left-nav-link" data-lnav data-link><span>Sign In / Sign Up</span></a>
          `
          }
        </div>

        <button type="button" class="left-nav-user left-nav-user-btn" id="lnav-user-toggle" aria-expanded="false" aria-controls="lnav-user-menu">
          <span class="speaker-avatar speaker-avatar-sm ${currentUser?.avatarUrl ? 'has-photo' : ''}" style="background:${currentUser ? 'var(--accent)' : 'var(--border-strong)'};color:#fff">
            ${currentUser?.avatarUrl ? `<img src="${escapeHtml(currentUser.avatarUrl)}" alt="${escapeHtml(currentUser.fullName)}" style="width:100%;height:100%;object-fit:cover;border-radius:inherit" />` : currentUser ? escapeHtml(userInitials) : icons.user}
          </span>
          <div style="min-width:0;flex:1;text-align:left">
            <strong style="display:block;font-size:0.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${currentUser ? escapeHtml(currentUser.fullName) : 'Account'}</strong>
            <div class="text-subtle" style="font-size:0.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${currentUser ? escapeHtml(currentUser.email) : 'Sign in to continue'}</div>
            ${currentUser ? `<span class="badge badge-accent" style="margin-top:0.2rem">${escapeHtml(roleLabel(currentUser.role))}</span>` : ''}
          </div>
          <span class="left-nav-user-caret" id="lnav-user-caret" aria-hidden="true">▾</span>
        </button>
      </div>
    `,
    onMount: (root, close) => {
      hamburgerBtn.setAttribute('aria-expanded', 'true');
      const wrapClose = () => {
        hamburgerBtn.setAttribute('aria-expanded', 'false');
        close();
      };
      root.querySelectorAll('[data-lnav]').forEach((a) => a.addEventListener('click', wrapClose));
      document.getElementById('lnav-shortlist')?.addEventListener('click', () => {
        wrapClose();
        openShortlistDrawer();
      });
      document.getElementById('lnav-notifications')?.addEventListener('click', () => {
        wrapClose();
        openNotificationsModal();
      });
      const userToggle = document.getElementById('lnav-user-toggle');
      const userMenu = document.getElementById('lnav-user-menu');
      const userCaret = document.getElementById('lnav-user-caret');
      userToggle?.addEventListener('click', () => {
        const isHidden = userMenu.classList.toggle('hidden');
        userToggle.setAttribute('aria-expanded', String(!isHidden));
        userCaret.classList.toggle('open', !isHidden);
      });
      document.getElementById('lnav-logout')?.addEventListener('click', async () => {
        try {
          await api.post('/api/auth/logout', {});
        } catch {
          // Always clear local session even if server logout returns 401
        } finally {
          api.setAuthToken(null);
          currentUser = null;
          userDropdownOpen = false;
          renderHeaderAuth();
          wrapClose();
          showToast('Signed out', 'info');
          navigate('/');
        }
      });
    },
  });
}

hamburgerBtn.addEventListener('click', openLeftNav);

// Global Command Palette (Ctrl+K / Cmd+K)
const launchCmd = () => openCommandPalette({ navigate, user: currentUser, toggleTheme });
cmdTrigger?.addEventListener('click', launchCmd);
footerCmdBtn?.addEventListener('click', launchCmd);
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    launchCmd();
  }
});

async function refreshAuth() {
  try {
    const res = await api.get('/api/auth/me');
    currentUser = res.user;
  } catch (err) {
    // Only clear the session on an explicit 401 — never log users out on transient network/5xx blips
    if (err?.status === 401) {
      api.setAuthToken(null);
      currentUser = null;
    }
  }
  renderHeaderAuth();
}

function renderHeaderAuth() {
  if (!currentUser) {
    authControlsEl.innerHTML = `
      <a href="/auth/login" class="btn btn-primary btn-sm" data-link>Sign In / Sign Up</a>
    `;
    return;
  }

  const unread = currentUser.unreadNotifications || 0;
  const isAdmin = currentUser.roles.includes('SUPER_ADMIN') || currentUser.roles.includes('SUB_ADMIN');
  const firstName = currentUser.fullName.split(' ')[0];

  authControlsEl.innerHTML = `
    <button type="button" class="user-menu-btn" id="user-menu-btn" aria-label="Account menu" aria-expanded="false" title="${escapeHtml(currentUser.fullName)}">
      ${currentUser.avatarUrl ? `<img src="${escapeHtml(currentUser.avatarUrl)}" alt="${escapeHtml(currentUser.fullName)}" style="width:22px;height:22px;border-radius:50%;object-fit:cover;border:1px solid var(--border)" />` : icons.user}
      <span class="user-menu-label">${escapeHtml(firstName)}</span>
    </button>
    <div id="user-dropdown-mount"></div>
  `;

  document.getElementById('user-menu-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    userDropdownOpen = !userDropdownOpen;
    const mount = document.getElementById('user-dropdown-mount');
    const trigger = document.getElementById('user-menu-btn');
    trigger?.setAttribute('aria-expanded', String(userDropdownOpen));
    if (!userDropdownOpen) {
      mount.innerHTML = '';
      return;
    }

    mount.innerHTML = `
      <div class="user-dropdown" role="menu">
        <div class="user-dropdown-head">
          <strong style="display:block;font-size:0.92rem">${escapeHtml(currentUser.fullName)}</strong>
          <div class="text-subtle" style="font-size:0.78rem;overflow:hidden;text-overflow:ellipsis">${escapeHtml(currentUser.email)}</div>
          <div class="flex-gap mt-1">
            <span class="badge badge-accent">${escapeHtml(roleLabel(currentUser.role))}</span>
          </div>
        </div>
        <div class="user-dropdown-actions">
          <a href="/my-bookings" class="user-dropdown-item" data-user-nav data-link>My Bookings &amp; Profile</a>
          <button type="button" class="user-dropdown-item" id="user-dropdown-notifs">Notifications${unread > 0 ? ` (${unread})` : ''}</button>
          ${isAdmin ? `<a href="/dashboard" class="user-dropdown-item" data-user-nav data-link>Admin Console</a>` : ''}
          <button type="button" class="user-dropdown-item danger" id="user-dropdown-logout">Sign Out</button>
        </div>
      </div>
    `;

    mount.querySelectorAll('[data-user-nav]').forEach((a) => {
      a.addEventListener('click', () => {
        userDropdownOpen = false;
        trigger?.setAttribute('aria-expanded', 'false');
        mount.innerHTML = '';
      });
    });

    document.getElementById('user-dropdown-notifs')?.addEventListener('click', () => {
      userDropdownOpen = false;
      trigger?.setAttribute('aria-expanded', 'false');
      mount.innerHTML = '';
      openNotificationsModal();
    });

    document.getElementById('user-dropdown-logout')?.addEventListener('click', async () => {
      try {
        await api.post('/api/auth/logout', {});
      } catch {
        // Always clear local session even if server logout returns 401
      } finally {
        api.setAuthToken(null);
        currentUser = null;
        userDropdownOpen = false;
        renderHeaderAuth();
        showToast('Signed out', 'info');
        navigate('/');
      }
    });
  });
}

document.addEventListener('click', (e) => {
  if (userDropdownOpen && !e.target.closest('#auth-controls')) {
    userDropdownOpen = false;
    document.getElementById('user-menu-btn')?.setAttribute('aria-expanded', 'false');
    const userMount = document.getElementById('user-dropdown-mount');
    if (userMount) userMount.innerHTML = '';
  }
});

// SPA Routes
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
    document.getElementById('user-menu-btn')?.setAttribute('aria-expanded', 'false');
    const userMount = document.getElementById('user-dropdown-mount');
    if (userMount) userMount.innerHTML = '';
  }
  const url = new URL(target, window.location.origin);
  if (replace) window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  else window.history.pushState({}, '', url.pathname + url.search + url.hash);
  await renderCurrentRoute();
  if (!url.hash) {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

async function renderCurrentRoute() {
  const pathname = window.location.pathname.length > 1
    ? window.location.pathname.replace(/\/+$/, '')
    : '/';
  const query = new URLSearchParams(window.location.search);

  let matched = null;
  let params = {};
  for (const r of routes) {
    const m = pathname.match(r.pattern);
    if (m) {
      matched = r;
      if (r.keys) {
        r.keys.forEach((k, i) => {
          params[k] = decodeURIComponent(m[i + 1]);
        });
      }
      break;
    }
  }

  try {
    if (!matched) {
      appEl.innerHTML = `
        <div class="container">
          <div class="card empty-state" style="padding:3.5rem">
            <h1 style="font-family:var(--font-display);margin:0 0 0.5rem">Page not found</h1>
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
      toggleTheme,
      onAuthChange: async (user) => {
        currentUser = user;
        renderHeaderAuth();
      },
    });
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
  if (!href || href.startsWith('http') || href.startsWith('mailto:')) return;
  e.preventDefault();
  navigate(href);
});

window.addEventListener('popstate', () => {
  renderCurrentRoute();
});

(async function init() {
  try {
    syncShortlistBadge();
    await Promise.all([refreshAuth(), ensureSpeakersCached()]);
    renderCompareDock();
    await renderCurrentRoute();
  } catch (err) {
    console.error('[ui] Startup error:', err);
    appEl.innerHTML = `
      <div class="container">
        <div class="card empty-state" style="padding:3rem">
          <h2>Unable to load Speaker Booker</h2>
          <p class="text-muted">${escapeHtml(err?.message || 'Unexpected startup error')}</p>
          <button type="button" class="btn btn-primary" id="startup-retry-btn">Retry</button>
        </div>
      </div>
    `;
    document.getElementById('startup-retry-btn')?.addEventListener('click', () => window.location.reload());
  }
})();
