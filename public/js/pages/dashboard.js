import { api } from '../api.js';
import { store } from '../store.js';
import { renderIndianStateOptions } from '../india.js';
import { mountPhoneInput } from '../phone.js';
import {
  animateCounters,
  bindChartTooltip,
  escapeHtml,
  formatCurrency,
  formatDate,
  formatTimeAgo,
  icons,
  openModal,
  roleLabel,
  showToast,
  speakerAvatarHtml,
  statusBadge,
} from '../ui.js';

const VALID_ADMIN_TABS = new Set([
  'overview',
  'bookings',
  'applications',
  'speakers',
  'categories',
  'availability',
  'payments',
  'users',
  'support',
  'content',
  'security',
  'audit',
]);

const ALL_STATUSES = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'ADDITIONAL_INFORMATION_REQUIRED',
  'SPEAKER_AVAILABILITY_CHECKING',
  'SPEAKER_IDENTIFIED',
  'PAYMENT_REQUESTED',
  'PAYMENT_PENDING',
  'PAYMENT_VERIFIED',
  'BOOKING_CONFIRMED',
  'BOOKING_COMPLETED',
  'BOOKING_CANCELLED',
  'REJECTED',
  'REFUND_REQUESTED',
  'REFUNDED',
];

const KANBAN_COLS = [
  { id: 'SUBMITTED', label: 'Submitted', match: ['SUBMITTED'] },
  { id: 'UNDER_REVIEW', label: 'Reviewing', match: ['UNDER_REVIEW', 'ADDITIONAL_INFORMATION_REQUIRED', 'SPEAKER_AVAILABILITY_CHECKING'] },
  { id: 'SPEAKER_IDENTIFIED', label: 'Allocated', match: ['SPEAKER_IDENTIFIED'] },
  { id: 'PAYMENT_REQUESTED', label: 'Payment', match: ['PAYMENT_REQUESTED', 'PAYMENT_PENDING', 'PAYMENT_VERIFICATION'] },
  { id: 'PAYMENT_VERIFIED', label: 'Verified', match: ['PAYMENT_VERIFIED'] },
  { id: 'BOOKING_CONFIRMED', label: 'Confirmed', match: ['BOOKING_CONFIRMED', 'BOOKING_COMPLETED'] },
];

const CHART_COLORS = ['#e85d04', '#2563eb', '#7c3aed', '#0d9488', '#d97706', '#16a34a', '#dc2626', '#64748b'];

function renderDonutChartSvg(items) {
  const total = items.reduce((sum, x) => sum + x.count, 0);
  if (!total) return `<p class="text-subtle text-sm">No bookings yet.</p>`;

  const size = 180;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 64;
  const circ = 2 * Math.PI * radius;
  let offset = 0;

  const slices = items
    .map((item, i) => {
      const pct = item.count / total;
      const dash = pct * circ;
      const color = CHART_COLORS[i % CHART_COLORS.length];
      const svg = `<circle class="chart-donut-slice" cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${color}" stroke-width="26" stroke-dasharray="${dash} ${circ - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})" data-tooltip="${escapeHtml(item.status.replace(/_/g, ' '))}: ${item.count} (${Math.round(pct * 100)}%)" />`;
      offset += dash;
      return svg;
    })
    .join('');

  return `
    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:1.5rem">
      <div style="width:${size}px;flex-shrink:0">
        <svg viewBox="0 0 ${size} ${size}" class="chart-svg">
          ${slices}
          <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="currentColor" font-size="24" font-weight="700">${total}</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="var(--text-subtle)" font-size="11">Bookings</text>
        </svg>
      </div>
      <div class="chart-legend" style="flex:1;min-width:180px">
        ${items
          .map(
            (item, i) => `
          <div class="chart-legend-row">
            <span class="flex-gap" style="gap:0.45rem"><span class="chart-swatch" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></span><span>${escapeHtml(item.status.replace(/_/g, ' '))}</span></span>
            <strong>${item.count}</strong>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderSpeakerBarChartSvg(speakers) {
  const sorted = [...speakers].sort((a, b) => (b.bookingCount || 0) - (a.bookingCount || 0)).slice(0, 6);
  const max = Math.max(1, ...sorted.map((s) => s.bookingCount || 0));
  if (!sorted.length) return `<p class="text-subtle text-sm">No speakers yet.</p>`;

  return `
    <div style="display:flex;flex-direction:column;gap:0.75rem">
      ${sorted
        .map((s, idx) => {
          const pct = Math.round(((s.bookingCount || 0) / max) * 100);
          const color = CHART_COLORS[idx % CHART_COLORS.length];
          return `
        <div data-tooltip="${escapeHtml(s.name)}: ${s.bookingCount || 0} talks • ★ ${Number(s.ratingAverage || 0).toFixed(2)} • ${escapeHtml(s.feeRange)}">
          <div class="flex-between text-sm mb-1">
            <span style="font-weight:600">${escapeHtml(s.name)}</span>
            <span class="text-subtle">${s.bookingCount || 0} talks • ★ ${Number(s.ratingAverage || 0).toFixed(1)}</span>
          </div>
          <div style="height:10px;border-radius:99px;background:var(--bg-subtle);overflow:hidden">
            <div class="chart-bar-rect" style="height:100%;width:${pct}%;background:${color};border-radius:99px"></div>
          </div>
        </div>
      `;
        })
        .join('')}
    </div>
  `;
}

export async function renderDashboard(container, { user, navigate, query, toggleTheme }) {
  if (!user) {
    navigate('/auth/login?next=%2Fdashboard');
    return;
  }
  if (!user.roles.includes('SUPER_ADMIN')) {
    container.innerHTML = `
      <div class="container">
        <div class="card empty-state">
          <h2>Admin Access Required</h2>
          <p>The curation console is restricted to platform administrators.</p>
          <a href="/my-bookings" class="btn btn-primary" data-link>Go to My Bookings</a>
        </div>
      </div>
    `;
    return;
  }

  const requestedTab = query?.get('tab') || 'overview';
  let activeTab = VALID_ADMIN_TABS.has(requestedTab) ? requestedTab : 'overview';
  let bookingStatusFilter = 'all';
  let bookingSearch = '';
  let bookingsView = 'kanban';

  const loadTab = async () => {
    container.innerHTML = `
      <div class="container reveal">
        <div class="page-header">
          <div>
            <h1>Admin <span>Console</span></h1>
            <p>Central curation control center — speaker uploads &amp; edits, FAQ editing, booking pipeline, analytics, and audit logs.</p>
          </div>
          <div class="flex-gap">
            <span class="badge badge-accent">Admin: ${escapeHtml(user.fullName)}</span>
          </div>
        </div>

        <div class="tabs" id="admin-tabs">
          ${[
            ['overview', 'Overview'],
            ['bookings', 'Bookings'],
            ['applications', 'Applications'],
            ['speakers', 'Speakers'],
            ['categories', 'Categories'],
            ['availability', 'Availability'],
            ['payments', 'Payments'],
            ['users', 'Users'],
            ['support', 'Support & Reviews'],
            ['content', 'CMS / FAQs'],
            ['security', 'Security Center'],
            ['audit', 'Audit & Settings'],
          ]
            .map(
              ([id, label]) =>
                `<button type="button" class="tab-btn ${activeTab === id ? 'active' : ''}" data-tab="${id}">${label}</button>`
            )
            .join('')}
        </div>

        <div id="admin-tab-body"><div class="page-loading">Loading ${activeTab}…</div></div>
      </div>
    `;

    document.getElementById('admin-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      activeTab = btn.dataset.tab;
      const nextUrl = activeTab === 'overview' ? '/dashboard' : `/dashboard?tab=${encodeURIComponent(activeTab)}`;
      window.history.replaceState({}, '', nextUrl);
      loadTab();
    });

    const body = document.getElementById('admin-tab-body');

    if (activeTab === 'overview') {
      const [stats, activityRes, speakersRes] = await Promise.all([
        api.get('/api/dashboard/stats'),
        api.get('/api/dashboard/activity'),
        api.get('/api/speakers?all=true'),
      ]);
      const activity = activityRes.activity || [];
      const speakers = speakersRes.speakers || [];

      body.innerHTML = `
        <div class="grid-4 mb-2">
          <div class="kpi-card">
            <div class="kpi-label">Total Bookings</div>
            <div class="kpi-value" data-count-to="${stats.totalBookings}">0</div>
            <div class="kpi-sub">${stats.confirmedBookings} confirmed</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Needs Review</div>
            <div class="kpi-value" style="color:var(--info)" data-count-to="${stats.pendingRequests}">0</div>
            <div class="kpi-sub">${stats.readyToConfirm} paid & ready to confirm</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Verified Speakers</div>
            <div class="kpi-value">${stats.verifiedSpeakers} / ${stats.totalSpeakers}</div>
            <div class="kpi-sub">${stats.openTickets} open tickets</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Revenue Captured</div>
            <div class="kpi-value" style="color:var(--success)">${formatCurrency(stats.revenueCaptured)}</div>
            <div class="kpi-sub">${stats.conversionRate}% conversion • Refunds: ${formatCurrency(stats.refundsTotal || 0)}</div>
          </div>
        </div>

        <div class="grid-4 mb-2">
          <div class="kpi-card"><div class="kpi-label">Registered Users</div><div class="kpi-value" data-count-to="${stats.totalUsers || 0}">0</div></div>
          <div class="kpi-card"><div class="kpi-label">Published Speakers</div><div class="kpi-value" data-count-to="${stats.publishedSpeakers || 0}">0</div></div>
          <div class="kpi-card"><div class="kpi-label">Completed Events</div><div class="kpi-value" data-count-to="${stats.completedEvents || 0}">0</div></div>
          <div class="kpi-card"><div class="kpi-label">High Security Alerts</div><div class="kpi-value" style="color:${stats.securityAlerts > 0 ? 'var(--danger)' : 'var(--success)'}" data-count-to="${stats.securityAlerts || 0}">0</div></div>
        </div>

        <div class="grid-2" style="align-items:start">
          <div class="card">
            <h3 style="margin:0 0 1rem">Booking Pipeline Distribution</h3>
            ${renderDonutChartSvg(stats.statusBreakdown || [])}
          </div>

          <div class="card">
            <h3 style="margin:0 0 1rem">Top Speakers by Confirmed Talks</h3>
            ${renderSpeakerBarChartSvg(speakers)}
          </div>
        </div>

        <div class="split-layout-wide mt-2">
          <div class="card">
            <h3 style="margin:0 0 0.85rem">Recent Booking Activity</h3>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Reference</th><th>Event</th><th>Status</th><th>Actor</th><th>When</th></tr></thead>
                <tbody>
                  ${activity
                    .slice(0, 10)
                    .map(
                      (a) => `
                    <tr>
                      <td><strong>${escapeHtml(a.bookingReference)}</strong></td>
                      <td>${escapeHtml(a.eventName)}</td>
                      <td>${statusBadge(a.toStatus)}</td>
                      <td class="text-sm">${escapeHtml(a.actorName || a.actorRole)}</td>
                      <td class="text-sm text-subtle">${escapeHtml(formatTimeAgo(a.createdAt))}</td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <h3 style="margin:0 0 1rem">System Status</h3>
            <div class="flex-between" style="padding:0.55rem 0;border-bottom:1px solid var(--border)">
              <span class="text-sm text-muted">Runtime</span>
              <span class="badge badge-success">Node.js ${escapeHtml(stats.system.nodeVersion)}</span>
            </div>
            <div class="flex-between" style="padding:0.55rem 0;border-bottom:1px solid var(--border)">
              <span class="text-sm text-muted">Database</span>
              <span class="badge badge-success">${escapeHtml(stats.system.database)}</span>
            </div>
            <div class="flex-between" style="padding:0.55rem 0">
              <span class="text-sm text-muted">Payment Gateway</span>
              <span class="badge ${stats.system.razorpayMode === 'live' ? 'badge-success' : 'badge-warning'}">Razorpay ${escapeHtml(stats.system.razorpayMode.toUpperCase())}</span>
            </div>
          </div>
        </div>
      `;

      animateCounters(body);
      bindChartTooltip(body);
    }

    if (activeTab === 'bookings') {
      const [bookingsRes, speakersRes] = await Promise.all([
        api.get(`/api/bookings?limit=100&status=${encodeURIComponent(bookingsView === 'kanban' ? 'all' : bookingStatusFilter)}`),
        api.get('/api/speakers?all=true'),
      ]);
      const allBookings = bookingsRes.bookings || [];
      const speakers = speakersRes.speakers || [];

      const renderBookingsCanvas = () => {
        const canvas = document.getElementById('bk-canvas');
        if (!canvas) return;
        const q = bookingSearch.toLowerCase();
        const filtered = q
          ? allBookings.filter((b) =>
              `${b.reference} ${b.eventName} ${b.venueCity || ''} ${b.customer?.fullName || ''} ${b.selectedSpeaker?.displayName || ''}`
                .toLowerCase()
                .includes(q)
            )
          : allBookings;

        if (bookingsView === 'kanban') {
          canvas.innerHTML = `
            <div class="kanban-board">
              ${KANBAN_COLS.map((col) => {
                const items = filtered.filter((b) => col.match.includes(b.status));
                return `
                <div class="kanban-col" data-col-status="${col.id}">
                  <div class="kanban-col-head">
                    <span>${escapeHtml(col.label)}</span>
                    <span class="badge badge-neutral">${items.length}</span>
                  </div>
                  ${
                    items.length
                      ? items
                          .map(
                            (b) => `
                      <div class="kanban-card" draggable="true" data-drag-id="${escapeHtml(b.id)}" data-current-status="${escapeHtml(b.status)}">
                        <div class="flex-between">
                          <span class="text-subtle" style="font-size:0.74rem;font-weight:700">${escapeHtml(b.reference)}</span>
                          <span style="font-size:0.72rem;color:var(--accent);font-weight:700">${formatCurrency(b.finalAmount || b.budgetAmount)}</span>
                        </div>
                        <h4>${escapeHtml(b.eventName)}</h4>
                        <div class="text-subtle" style="font-size:0.76rem">${escapeHtml(formatDate(b.eventDate))} • ${escapeHtml(b.venueCity || 'TBD')}</div>
                        <div class="flex-between mt-1" style="padding-top:0.45rem;border-top:1px solid var(--border)">
                          <span style="font-size:0.74rem;color:var(--text-muted)">${escapeHtml(b.selectedSpeaker?.displayName || b.preferredSpeaker?.displayName || 'Unassigned')}</span>
                          <button type="button" class="btn-link" style="font-size:0.75rem" data-manage="${escapeHtml(b.id)}">Manage</button>
                        </div>
                      </div>
                    `
                          )
                          .join('')
                      : `<div class="kanban-empty">Drop here</div>`
                  }
                </div>
              `;
              }).join('')}
            </div>
          `;

          // Drag & Drop handlers wired directly to workflow API
          let draggedId = null;
          let draggedStatus = null;
          canvas.querySelectorAll('[data-drag-id]').forEach((card) => {
            card.addEventListener('dragstart', (e) => {
              draggedId = card.dataset.dragId;
              draggedStatus = card.dataset.currentStatus;
              card.classList.add('dragging');
              e.dataTransfer.effectAllowed = 'move';
            });
            card.addEventListener('dragend', () => {
              card.classList.remove('dragging');
              canvas.querySelectorAll('.kanban-col').forEach((c) => c.classList.remove('drag-over'));
            });
          });

          canvas.querySelectorAll('.kanban-col').forEach((col) => {
            col.addEventListener('dragover', (e) => {
              e.preventDefault();
              col.classList.add('drag-over');
            });
            col.addEventListener('dragleave', () => col.classList.remove('drag-over'));
            col.addEventListener('drop', async (e) => {
              e.preventDefault();
              col.classList.remove('drag-over');
              const targetStatus = col.dataset.colStatus;
              if (!draggedId || draggedStatus === targetStatus) return;

              const draggedBooking = allBookings.find((b) => b.id === draggedId);
              if (targetStatus === 'SPEAKER_IDENTIFIED' && draggedBooking && !draggedBooking.selectedSpeakerId) {
                showToast('Select a speaker and fee to complete allocation', 'info');
                openBookingManager(draggedId, speakers);
                return;
              }
              if (targetStatus === 'PAYMENT_REQUESTED' && draggedBooking && !draggedBooking.paymentRequest) {
                showToast('Set the payment amount to issue a payment link', 'info');
                openBookingManager(draggedId, speakers);
                return;
              }

              try {
                if (targetStatus === 'BOOKING_CONFIRMED' && draggedStatus === 'PAYMENT_VERIFIED') {
                  await api.post(`/api/bookings/${encodeURIComponent(draggedId)}/confirm`, {});
                  showToast('Booking confirmed & invoice generated!', 'success');
                } else {
                  await api.patch(`/api/bookings/${encodeURIComponent(draggedId)}/status`, {
                    status: targetStatus,
                    reason: `Moved via Kanban board to ${targetStatus.replace(/_/g, ' ')}`,
                  });
                  showToast(`Moved to ${targetStatus.replace(/_/g, ' ')}`, 'success');
                }
                loadTab();
              } catch (err) {
                showToast(err.message, 'error');
              }
            });
          });
        } else {
          canvas.innerHTML = `
            <div class="card table-wrap">
              <table class="data-table">
                <thead><tr><th>Ref</th><th>Event</th><th>Customer</th><th>Speaker</th><th>Amount</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>
                  ${filtered
                    .map(
                      (b) => `
                    <tr>
                      <td><strong>${escapeHtml(b.reference)}</strong><div class="text-subtle" style="font-size:0.75rem">${escapeHtml(formatDate(b.eventDate))}</div></td>
                      <td><strong>${escapeHtml(b.eventName)}</strong><div class="text-subtle" style="font-size:0.75rem">${escapeHtml(b.venueCity || 'TBD')}</div></td>
                      <td>${escapeHtml(b.customer?.fullName || b.contactName || '—')}</td>
                      <td>${escapeHtml(b.selectedSpeaker?.displayName || (b.preferredSpeaker ? `Pref: ${b.preferredSpeaker.displayName}` : '—'))}</td>
                      <td><strong>${formatCurrency(b.finalAmount || b.budgetAmount)}</strong></td>
                      <td>${statusBadge(b.status)}</td>
                      <td><button type="button" class="btn btn-primary btn-sm" data-manage="${escapeHtml(b.id)}">Manage</button></td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `;
        }

        canvas.querySelectorAll('[data-manage]').forEach((btn) => {
          btn.addEventListener('click', () => openBookingManager(btn.dataset.manage, speakers));
        });
      };

      const paintBookings = () => {
        body.innerHTML = `
          <div class="card mb-2" style="padding:0.95rem 1.15rem">
            <div class="flex-between" style="gap:0.75rem">
              <input type="search" id="bk-search" class="input" style="max-width:340px" placeholder="Filter bookings by ref, event, city, or speaker…" value="${escapeHtml(bookingSearch)}" />
              <div class="flex-gap">
                ${
                  bookingsView === 'table'
                    ? `<select id="admin-status-filter" class="select" style="max-width:220px">
                        <option value="all" ${bookingStatusFilter === 'all' ? 'selected' : ''}>All statuses</option>
                        ${ALL_STATUSES.map((s) => `<option value="${s}" ${bookingStatusFilter === s ? 'selected' : ''}>${s.replace(/_/g, ' ')}</option>`).join('')}
                      </select>`
                    : `<span class="text-subtle text-sm">Drag cards between stages to transition status</span>`
                }
                <div class="segmented" id="bk-view-toggle">
                  <button type="button" data-view="kanban" class="${bookingsView === 'kanban' ? 'active' : ''}">Kanban</button>
                  <button type="button" data-view="table" class="${bookingsView === 'table' ? 'active' : ''}">Table</button>
                </div>
              </div>
            </div>
          </div>

          <div id="bk-canvas"></div>
        `;

        renderBookingsCanvas();

        document.getElementById('bk-search').addEventListener('input', (e) => {
          bookingSearch = e.target.value;
          renderBookingsCanvas();
        });

        document.getElementById('bk-view-toggle').addEventListener('click', (e) => {
          const btn = e.target.closest('[data-view]');
          if (!btn) return;
          bookingsView = btn.dataset.view;
          loadTab();
        });

        document.getElementById('admin-status-filter')?.addEventListener('change', (e) => {
          bookingStatusFilter = e.target.value;
          loadTab();
        });
      };

      paintBookings();
    }

    if (activeTab === 'applications') {
      const res = await api.get('/api/admin/speaker-applications');
      const apps = res.applications || [];
      const pendingCount = apps.filter((a) => a.status === 'PENDING').length;

      body.innerHTML = `
        <div class="card mb-2" style="padding:1.1rem 1.25rem">
          <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
            <div>
              <h3 style="margin:0 0 0.2rem">Speaker Applications (${apps.length})</h3>
              <p class="text-sm text-subtle" style="margin:0">Applicants cannot sign in or appear publicly until you approve their account here.</p>
            </div>
            <span class="badge ${pendingCount > 0 ? 'badge-warning' : 'badge-success'}">${pendingCount} pending</span>
          </div>
        </div>
        <div class="card table-wrap">
          <table class="data-table">
            <thead><tr><th>Applicant</th><th>Contact</th><th>Location</th><th>Headline</th><th>Status</th><th>Submitted</th><th>Action</th></tr></thead>
            <tbody>
              ${
                apps.length
                  ? apps
                      .map(
                        (a) => `
                  <tr>
                    <td>
                      <div class="flex-gap">
                        ${speakerAvatarHtml({ name: a.fullName, photoUrl: a.photoUrl }, 'speaker-avatar-sm')}
                        <div>
                          <strong>${escapeHtml(a.fullName)}</strong>
                          <div class="text-subtle" style="font-size:0.75rem">${escapeHtml(a.yearsOfExperience)} yrs exp</div>
                        </div>
                      </div>
                    </td>
                    <td class="text-sm">${escapeHtml(a.email)}<div class="text-subtle">${escapeHtml(a.phone || '—')}</div></td>
                    <td class="text-sm">${escapeHtml([a.city, a.state].filter(Boolean).join(', ') || 'India')}</td>
                    <td class="text-sm">${escapeHtml(a.headline)}</td>
                    <td>${a.status === 'PENDING' ? '<span class="badge badge-warning">UNDER REVIEW</span>' : statusBadge(a.status)}</td>
                    <td class="text-sm text-subtle">${escapeHtml(formatDate(a.createdAt))}</td>
                    <td>
                      <button type="button" class="btn ${a.status === 'PENDING' ? 'btn-primary' : 'btn-secondary'} btn-sm" data-review-app="${escapeHtml(a.id)}">
                        ${a.status === 'PENDING' ? 'Review' : 'View'}
                      </button>
                    </td>
                  </tr>
                `
                      )
                      .join('')
                  : `<tr><td colspan="7" class="text-subtle">No speaker applications submitted yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `;

      body.querySelectorAll('[data-review-app]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const a = apps.find((x) => x.id === btn.dataset.reviewApp);
          if (!a) return;
          const isPending = a.status === 'PENDING';
          openModal({
            title: `Speaker Application — ${a.fullName}`,
            wide: true,
            bodyHtml: `
              <div class="modal-section">
                <div class="flex-between mb-1">
                  ${statusBadge(a.status)}
                  <span class="text-subtle text-sm">Submitted ${escapeHtml(formatDate(a.createdAt))}</span>
                </div>
                <div class="kv-grid mt-2">
                  <div class="kv-item"><span>Email</span><strong>${escapeHtml(a.email)}</strong></div>
                  <div class="kv-item"><span>Phone (India +91)</span><strong>${escapeHtml(a.phone || '—')}</strong></div>
                  <div class="kv-item"><span>Location</span><strong>${escapeHtml([a.city, a.state, 'India'].filter(Boolean).join(', '))}</strong></div>
                  <div class="kv-item"><span>Expected Fee</span><strong>${a.feeRangeMin || a.feeRangeMax ? `${formatCurrency(a.feeRangeMin || 0)} – ${formatCurrency(a.feeRangeMax || 0)}` : 'Not specified'}</strong></div>
                </div>
              </div>
              <div class="modal-section">
                <div class="text-subtle text-sm mb-1"><strong>Headline:</strong> ${escapeHtml(a.headline)}</div>
                <p class="text-sm text-muted" style="margin:0 0 0.75rem">${escapeHtml(a.shortBio)}</p>
                <div class="chip-row">
                  ${(a.categories || []).map((c) => `<span class="badge badge-accent">${escapeHtml(c.replace(/_/g, ' '))}</span>`).join('')}
                  ${(a.expertiseAreas || []).map((e) => `<span class="tag">${escapeHtml(e)}</span>`).join('')}
                  ${(a.languages || []).map((l) => `<span class="badge badge-neutral">${escapeHtml(l)}</span>`).join('')}
                </div>
                ${a.websiteUrl ? `<div class="text-sm mt-2"><strong>Website / Reel:</strong> <a href="${escapeHtml(a.websiteUrl)}" target="_blank" rel="noopener noreferrer" class="btn-link">${escapeHtml(a.websiteUrl)}</a></div>` : ''}
              </div>
              ${
                isPending
                  ? `
                <div class="modal-section">
                  <div class="field"><label for="app-admin-note">Admin Review Note (optional)</label><textarea id="app-admin-note" class="textarea" rows="2" placeholder="Credentials verified, ready to join roster…"></textarea></div>
                  <label class="checkbox-line mb-2"><input type="checkbox" id="app-publish-now" checked /><span>Publish speaker profile to the public directory immediately on approval</span></label>
                  <div class="flex-gap">
                    <button type="button" class="btn btn-success" style="flex:1" id="app-approve-btn">Approve &amp; Activate Account</button>
                    <button type="button" class="btn btn-danger" style="flex:1" id="app-reject-btn">Reject Application</button>
                  </div>
                </div>
              `
                  : `<div class="modal-section"><div class="alert alert-info text-sm" style="margin:0"><strong>Reviewed:</strong> ${escapeHtml(a.status)} ${a.adminNote ? `— ${escapeHtml(a.adminNote)}` : ''}</div></div>`
              }
            `,
            onMount: (_r, close) => {
              const submitDecision = async (decision) => {
                try {
                  await api.post(`/api/admin/speaker-applications/${encodeURIComponent(a.id)}/review`, {
                    decision,
                    adminNote: document.getElementById('app-admin-note')?.value.trim() || '',
                    publishNow: Boolean(document.getElementById('app-publish-now')?.checked),
                  });
                  try {
                    const pub = await api.get('/api/speakers');
                    store.setCachedSpeakers(pub.speakers || []);
                  } catch { /* ignore */ }
                  close();
                  showToast(
                    decision === 'APPROVED' ? `${a.fullName} approved & activated!` : `Application rejected`,
                    decision === 'APPROVED' ? 'success' : 'info'
                  );
                  loadTab();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              };
              document.getElementById('app-approve-btn')?.addEventListener('click', () => submitDecision('APPROVED'));
              document.getElementById('app-reject-btn')?.addEventListener('click', () => submitDecision('REJECTED'));
            },
          });
        });
      });
    }

    if (activeTab === 'speakers') {
      const [res, catsRes] = await Promise.all([
        api.get('/api/speakers?all=true'),
        api.get('/api/speakers/categories'),
      ]);
      const speakers = res.speakers || [];
      const categories = catsRes.categories || [];
      const syncSpeakerCache = async () => {
        try {
          const pub = await api.get('/api/speakers');
          store.setCachedSpeakers(pub.speakers || []);
        } catch {
          // ignore
        }
      };

      const openSpeakerEditorModal = (existing = null) => {
        const isEdit = Boolean(existing);
        const s = existing || {};
        const selectedCats = new Set(s.categories || []);
        let currentPhotoUrl = s.photoUrl || '';

        openModal({
          title: isEdit ? `Edit Speaker — ${s.name}` : 'Upload / Add New Speaker',
          wide: true,
          bodyHtml: `
            <form id="sp-editor-form">
              <div class="photo-upload-box mb-2">
                <div id="sp-photo-preview-wrap">
                  ${
                    currentPhotoUrl
                      ? `<img src="${escapeHtml(currentPhotoUrl)}" alt="Speaker preview" class="photo-preview" id="sp-photo-preview" />`
                      : `<div class="photo-preview photo-preview-empty" id="sp-photo-preview">No photo</div>`
                  }
                </div>
                <div style="flex:1;min-width:220px">
                  <div class="field" style="margin-bottom:0.5rem">
                    <label for="sp-photo-file">Upload Profile Picture (PNG, JPEG, WebP — max 3 MB)</label>
                    <input type="file" id="sp-photo-file" class="input" accept="image/png,image/jpeg,image/webp" />
                  </div>
                  <div class="flex-gap">
                    <input type="text" name="photoUrl" id="sp-photo-url" class="input" placeholder="/images/speakers/... or https://..." value="${escapeHtml(currentPhotoUrl)}" style="flex:1" />
                    <button type="button" class="btn btn-ghost btn-sm" id="sp-photo-clear">Clear</button>
                  </div>
                  <div class="text-subtle" id="sp-upload-status" style="font-size:0.75rem;margin-top:0.35rem">
                    Uploaded images are magic-byte verified on the server and saved to <code>/uploads/</code>.
                  </div>
                </div>
              </div>

              <div class="form-row">
                <div class="field"><label>Full Name *</label><input name="displayName" class="input" required value="${escapeHtml(s.displayName || s.name || '')}" /></div>
                <div class="field"><label>City</label><input name="city" class="input" placeholder="Mumbai" value="${escapeHtml(s.city || '')}" /></div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label>State / Union Territory (India)</label>
                  <select name="state" class="select">
                    ${renderIndianStateOptions(s.state || '', { placeholder: 'Select Indian State / UT' })}
                  </select>
                </div>
                <div class="field"><label>Country</label><input name="country" class="input" value="India" readonly /></div>
              </div>
              <div class="field"><label>Professional Headline *</label><input name="headline" class="input" required placeholder="AI Researcher & Keynote Speaker" value="${escapeHtml(s.headline || '')}" /></div>
              <div class="field"><label>Short Bio (min 10 chars) *</label><textarea name="shortBio" class="textarea" required minlength="10">${escapeHtml(s.shortBio || '')}</textarea></div>
              <div class="field"><label>Detailed Biography</label><textarea name="longBio" class="textarea" rows="3" placeholder="Full speaking background, impact, and key highlights…">${escapeHtml(s.longBio && s.longBio !== s.shortBio ? s.longBio : '')}</textarea></div>

              <div class="form-row">
                <div class="field"><label>Min Fee (INR)</label><input name="feeRangeMin" type="number" min="0" step="any" class="input" value="${escapeHtml(s.feeRangeMin ?? 150000)}" /></div>
                <div class="field"><label>Max Fee (INR)</label><input name="feeRangeMax" type="number" min="0" step="any" class="input" value="${escapeHtml(s.feeRangeMax ?? 250000)}" /></div>
                <div class="field"><label>Years Experience</label><input name="yearsOfExperience" type="number" min="0" class="input" value="${escapeHtml(s.yearsOfExperience ?? 10)}" /></div>
              </div>

              <div class="form-row">
                <div class="field"><label>Education / Credentials</label><input name="education" class="input" placeholder="PhD, IIT Bombay" value="${escapeHtml(s.education || '')}" /></div>
                <div class="field"><label>Website / Portfolio URL</label><input name="websiteUrl" class="input" placeholder="https://example.com" value="${escapeHtml(s.websiteUrl || '')}" /></div>
              </div>

              <div class="field">
                <label>Categories</label>
                <div class="checkbox-grid">
                  ${categories
                    .map(
                      (c) => `
                    <label class="checkbox-card" style="padding:0.45rem 0.65rem">
                      <input type="checkbox" name="categories" value="${escapeHtml(c.code)}" ${selectedCats.has(c.code) || (!isEdit && s.categories == null && c.code === categories[0]?.code) ? 'checked' : ''} />
                      <span style="font-size:0.82rem">${escapeHtml(c.name)}</span>
                    </label>
                  `
                    )
                    .join('')}
                </div>
              </div>

              <div class="form-row">
                <div class="field"><label>Expertise Areas (comma separated)</label><input name="expertiseAreas" class="input" placeholder="AI Strategy, Leadership" value="${escapeHtml((s.expertiseAreas || s.expertise || []).join(', '))}" /></div>
                <div class="field"><label>Languages (comma separated)</label><input name="languages" class="input" placeholder="English, Hindi" value="${escapeHtml((s.languages || ['English']).join(', '))}" /></div>
              </div>

              <div class="field"><label>Keynote / Speaking Topics (one per line)</label><textarea name="presentationTopics" class="textarea" rows="3" placeholder="AI Beyond the Hype&#10;Building High-Trust Teams">${escapeHtml((s.presentationTopics || []).join('\n'))}</textarea></div>

              <div class="form-row">
                <div class="field">
                  <label>Verification Status</label>
                  <select name="verificationStatus" class="select">
                    <option value="VERIFIED" ${(s.verificationStatus || 'VERIFIED') === 'VERIFIED' ? 'selected' : ''}>Verified</option>
                    <option value="PENDING" ${s.verificationStatus === 'PENDING' ? 'selected' : ''}>Pending</option>
                    <option value="REJECTED" ${s.verificationStatus === 'REJECTED' ? 'selected' : ''}>Rejected</option>
                  </select>
                </div>
                <div class="field">
                  <label>Speaker Status</label>
                  <select name="speakerStatus" class="select">
                    <option value="ACTIVE" ${(s.speakerStatus || 'ACTIVE') === 'ACTIVE' ? 'selected' : ''}>Active</option>
                    <option value="INACTIVE" ${s.speakerStatus === 'INACTIVE' ? 'selected' : ''}>Inactive</option>
                    <option value="SUSPENDED" ${s.speakerStatus === 'SUSPENDED' ? 'selected' : ''}>Suspended</option>
                  </select>
                </div>
              </div>

              <div class="flex-gap mb-2" style="flex-wrap:wrap;gap:1.25rem">
                <label class="checkbox-line"><input type="checkbox" name="isPublic" ${isEdit ? (s.isPublic ? 'checked' : '') : 'checked'} /><span>Published on public directory</span></label>
                <label class="checkbox-line"><input type="checkbox" name="isTedxSpeaker" ${s.isTedxSpeaker ? 'checked' : ''} /><span>Verified TEDx speaking history</span></label>
              </div>
              <div class="field"><label>TEDx Talk Note (optional)</label><input name="tedxTalks" class="input" placeholder="Independent TEDx keynote talk verified by bureau." value="${escapeHtml(s.tedxTalks || '')}" /></div>

              <div class="card mb-2" style="padding:1rem;background:var(--warning-soft);border-color:color-mix(in srgb,var(--warning) 35%,transparent)">
                <div class="text-sm mb-1" style="font-weight:700;color:var(--text)">Private Admin-Only Contact &amp; Pricing Notes</div>
                <p class="text-subtle" style="font-size:0.75rem;margin:0 0 0.65rem">Never exposed on public profiles or public APIs.</p>
                <div class="form-row">
                  <div class="field"><label>Private Contact Email</label><input name="adminContactEmail" type="email" class="input" placeholder="direct@speaker.example" value="${escapeHtml(s.adminContactEmail || '')}" /></div>
                  <div class="field"><label>Private Contact Phone (India +91)</label><div id="sp-admin-phone-mount"></div></div>
                </div>
                <div class="field" style="margin-bottom:0"><label>Internal Pricing &amp; Negotiation Notes</label><textarea name="adminPricingNotes" class="textarea" rows="2" placeholder="Minimum college discount, travel rider, or exclusivity notes…">${escapeHtml(s.adminPricingNotes || '')}</textarea></div>
              </div>

              <div class="card mb-2" style="padding:1rem;background:var(--bg-subtle)">
                <div class="text-sm mb-1" style="font-weight:700">Speaker Hourly Rate &amp; Public Payment Terms</div>
                <div class="form-row">
                  <div class="field"><label>Charge Per Hour (INR / hr)</label><input name="hourlyRate" type="number" min="0" class="input" placeholder="15000" value="${escapeHtml(s.hourlyRate ?? '')}" /></div>
                  <div class="field" style="display:flex;align-items:flex-end"><label class="checkbox-line"><input type="checkbox" name="showPublicPaymentDetails" ${s.showPublicPaymentDetails !== false ? 'checked' : ''} /><span>Show publicly on profile</span></label></div>
                </div>
                <div class="field"><label>Public Payment Details</label><textarea name="publicPaymentDetails" class="textarea" rows="2" placeholder="Terms the speaker wants displayed publicly…">${escapeHtml(s.publicPaymentDetails || '')}</textarea></div>
                ${
                  s.payoutUpiId || s.payoutAccountNumber || s.payoutIfsc
                    ? `<div class="alert alert-info text-sm" style="margin:0">
                        <strong>Encrypted Payout Credentials (Admin/Speaker only):</strong><br/>
                        ${s.payoutUpiId ? `UPI: <code>${escapeHtml(s.payoutUpiId)}</code><br/>` : ''}
                        ${s.payoutAccountHolder ? `Holder: ${escapeHtml(s.payoutAccountHolder)}<br/>` : ''}
                        ${s.payoutBankName ? `Bank: ${escapeHtml(s.payoutBankName)}<br/>` : ''}
                        ${s.payoutAccountNumber ? `A/C: <code>${escapeHtml(s.payoutAccountNumber)}</code> ` : ''}
                        ${s.payoutIfsc ? `IFSC: <code>${escapeHtml(s.payoutIfsc)}</code>` : ''}
                      </div>`
                    : `<div class="text-subtle text-sm">Speaker has not submitted encrypted payout credentials yet.</div>`
                }
              </div>

              <div class="flex-gap">
                <button type="submit" class="btn btn-primary" style="flex:1" id="sp-save-btn">${isEdit ? 'Save Speaker Changes' : 'Upload & Create Speaker'}</button>
              </div>
            </form>
          `,
          onMount: (_root, close) => {
            const fileInput = document.getElementById('sp-photo-file');
            const urlInput = document.getElementById('sp-photo-url');
            const previewWrap = document.getElementById('sp-photo-preview-wrap');
            const statusEl = document.getElementById('sp-upload-status');
            const saveBtn = document.getElementById('sp-save-btn');
            const adminPhoneWidget = mountPhoneInput(document.getElementById('sp-admin-phone-mount'), {
              id: 'sp-admin-phone',
              name: 'adminContactPhone',
              initialValue: s.adminContactPhone || '',
            });

            const renderPreview = (url) => {
              currentPhotoUrl = url;
              previewWrap.innerHTML = url
                ? `<img src="${escapeHtml(url)}" alt="Speaker preview" class="photo-preview" />`
                : `<div class="photo-preview photo-preview-empty">No photo</div>`;
            };

            urlInput.addEventListener('input', () => renderPreview(urlInput.value.trim()));
            document.getElementById('sp-photo-clear').addEventListener('click', () => {
              urlInput.value = '';
              fileInput.value = '';
              renderPreview('');
              statusEl.textContent = 'Photo cleared. Save changes to apply.';
            });

            fileInput.addEventListener('change', () => {
              const file = fileInput.files?.[0];
              if (!file) return;
              if (file.size > 3 * 1024 * 1024) {
                showToast('Image exceeds 3 MB limit', 'error');
                fileInput.value = '';
                return;
              }
              const reader = new FileReader();
              reader.onload = async () => {
                saveBtn.disabled = true;
                statusEl.textContent = 'Uploading & verifying image…';
                try {
                  const uploadRes = await api.post('/api/admin/upload', { dataUrl: reader.result });
                  urlInput.value = uploadRes.url;
                  renderPreview(uploadRes.url);
                  statusEl.textContent = `Uploaded successfully: ${uploadRes.url}`;
                  showToast('Portrait uploaded!', 'success');
                } catch (err) {
                  statusEl.textContent = `Upload failed: ${err.message}`;
                  showToast(err.message, 'error');
                } finally {
                  saveBtn.disabled = false;
                }
              };
              reader.readAsDataURL(file);
            });

            document.getElementById('sp-editor-form').addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const adminPhoneCheck = adminPhoneWidget.validate(false);
              if (!adminPhoneCheck.valid) return;
              const fd = new FormData(ev.currentTarget);
              const payload = {
                displayName: fd.get('displayName'),
                city: fd.get('city'),
                state: fd.get('state') || '',
                country: 'India',
                headline: fd.get('headline'),
                shortBio: fd.get('shortBio'),
                longBio: fd.get('longBio') || undefined,
                photoUrl: fd.get('photoUrl') || '',
                feeRangeMin: fd.get('feeRangeMin') !== '' && fd.get('feeRangeMin') !== null ? Number(fd.get('feeRangeMin')) : null,
                feeRangeMax: fd.get('feeRangeMax') !== '' && fd.get('feeRangeMax') !== null ? Number(fd.get('feeRangeMax')) : null,
                yearsOfExperience: fd.get('yearsOfExperience') !== '' ? Number(fd.get('yearsOfExperience')) : 10,
                education: fd.get('education') || '',
                websiteUrl: fd.get('websiteUrl') || '',
                categories: fd.getAll('categories'),
                expertiseAreas: String(fd.get('expertiseAreas') || '').split(',').map((v) => v.trim()).filter(Boolean),
                languages: String(fd.get('languages') || '').split(',').map((v) => v.trim()).filter(Boolean),
                presentationTopics: String(fd.get('presentationTopics') || '').split('\n').map((v) => v.trim()).filter(Boolean),
                verificationStatus: fd.get('verificationStatus'),
                speakerStatus: fd.get('speakerStatus'),
                isPublic: fd.get('isPublic') === 'on',
                isTedxSpeaker: fd.get('isTedxSpeaker') === 'on',
                tedxTalks: fd.get('tedxTalks') || '',
                adminContactEmail: fd.get('adminContactEmail') || '',
                adminContactPhone: adminPhoneCheck.e164 || '',
                adminPricingNotes: fd.get('adminPricingNotes') || '',
                hourlyRate: fd.get('hourlyRate') !== '' ? Number(fd.get('hourlyRate')) : null,
                publicPaymentDetails: fd.get('publicPaymentDetails') || '',
                showPublicPaymentDetails: fd.get('showPublicPaymentDetails') === 'on',
              };

              saveBtn.disabled = true;
              try {
                if (isEdit) {
                  await api.patch(`/api/speakers/${encodeURIComponent(s.id)}`, payload);
                  showToast(`Updated ${payload.displayName}`, 'success');
                } else {
                  await api.post('/api/speakers', payload);
                  showToast(`Created ${payload.displayName}`, 'success');
                }
                close();
                await syncSpeakerCache();
                loadTab();
              } catch (err) {
                showToast(err.message, 'error');
                saveBtn.disabled = false;
              }
            });
          },
        });
      };

      body.innerHTML = `
        <div class="card mb-2" style="padding:1.1rem 1.25rem">
          <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
            <div>
              <h3 style="margin:0 0 0.2rem">Speaker Roster &amp; Uploads (${speakers.length})</h3>
              <p class="text-sm text-subtle" style="margin:0">Upload new speaker profiles with portraits, edit public details, or update private Admin-only contact and pricing notes.</p>
            </div>
            <button type="button" class="btn btn-primary" id="add-speaker-btn">${icons.upload} Upload / Add Speaker</button>
          </div>
        </div>
        <div class="card">
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Speaker</th><th>City</th><th>Fee Range</th><th>Verification</th><th>Status</th><th>Public</th><th>Actions</th></tr></thead>
              <tbody>
                ${speakers
                  .map(
                    (s) => `
                  <tr>
                    <td>
                      <div class="flex-gap">
                        ${speakerAvatarHtml(s, 'speaker-avatar-sm')}
                        <div>
                          <strong>${escapeHtml(s.name)}</strong>
                          <div class="text-subtle" style="font-size:0.75rem">${escapeHtml(s.headline)}</div>
                        </div>
                      </div>
                    </td>
                    <td>${escapeHtml(s.city || '—')}</td>
                    <td class="text-sm">${escapeHtml(s.feeRange)}</td>
                    <td>${statusBadge(s.verificationStatus)}</td>
                    <td>${statusBadge(s.speakerStatus)}</td>
                    <td>${s.isPublic ? '<span class="badge badge-success">Public</span>' : '<span class="badge badge-neutral">Hidden</span>'}</td>
                    <td>
                      <div class="flex-gap">
                        <button type="button" class="btn btn-primary btn-sm" data-edit-sp="${escapeHtml(s.id)}">${icons.edit} Edit</button>
                        ${!s.verified ? `<button type="button" class="btn btn-success btn-sm" data-verify="${escapeHtml(s.id)}">Verify</button>` : ''}
                        <button type="button" class="btn btn-secondary btn-sm" data-toggle-pub="${escapeHtml(s.id)}" data-pub="${s.isPublic ? '0' : '1'}">${s.isPublic ? 'Unpublish' : 'Publish'}</button>
                        <button type="button" class="btn btn-danger btn-sm" data-del-sp="${escapeHtml(s.id)}" data-name="${escapeHtml(s.name)}">Delete</button>
                      </div>
                    </td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      body.querySelectorAll('[data-edit-sp]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = speakers.find((x) => x.id === btn.dataset.editSp);
          if (target) openSpeakerEditorModal(target);
        });
      });

      body.querySelectorAll('[data-verify]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.patch(`/api/speakers/${encodeURIComponent(btn.dataset.verify)}`, { verificationStatus: 'VERIFIED' });
          await syncSpeakerCache();
          showToast('Speaker verified!', 'success');
          loadTab();
        });
      });

      body.querySelectorAll('[data-toggle-pub]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.patch(`/api/speakers/${encodeURIComponent(btn.dataset.togglePub)}`, { isPublic: btn.dataset.pub === '1' });
          await syncSpeakerCache();
          showToast('Visibility updated', 'success');
          loadTab();
        });
      });

      body.querySelectorAll('[data-del-sp]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm(`Remove "${btn.dataset.name}" from the roster? Historical bookings remain preserved.`)) return;
          try {
            await api.delete(`/api/speakers/${encodeURIComponent(btn.dataset.delSp)}`);
            await syncSpeakerCache();
            showToast('Speaker removed from public roster', 'info');
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      document.getElementById('add-speaker-btn').addEventListener('click', () => openSpeakerEditorModal(null));
    }

    if (activeTab === 'categories') {
      const catsRes = await api.get('/api/speakers/categories');
      const categories = catsRes.categories || [];
      body.innerHTML = `
        <div class="card mb-2">
          <h3 style="margin:0 0 0.75rem">Create Custom Category</h3>
          <form id="new-cat-form" class="flex-gap">
            <input name="name" class="input" required placeholder="Category name (e.g., Quantum Computing)" style="flex:1;min-width:200px" />
            <input name="description" class="input" placeholder="Short description" style="flex:1;min-width:200px" />
            <button type="submit" class="btn btn-primary btn-sm">+ Add Category</button>
          </form>
        </div>
        <div class="card table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Code</th><th>Active Speakers</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${categories.map((c) => `<tr><td><strong>${escapeHtml(c.name)}</strong><div class="text-subtle" style="font-size:0.75rem">${escapeHtml(c.description || '')}</div></td><td><code>${escapeHtml(c.code)}</code></td><td>${c.speakerCount}</td><td>${c.isActive ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-neutral">Hidden</span>'}</td><td><button type="button" class="btn btn-secondary btn-sm" data-cat-toggle="${escapeHtml(c.id)}" data-active="${c.isActive ? '0' : '1'}">${c.isActive ? 'Hide' : 'Enable'}</button></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
      document.getElementById('new-cat-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        try {
          await api.post('/api/speakers/categories', { name: fd.get('name'), description: fd.get('description') });
          showToast('Category created', 'success');
          loadTab();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      body.querySelectorAll('[data-cat-toggle]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.patch(`/api/speakers/categories/${encodeURIComponent(btn.dataset.catToggle)}`, { isActive: btn.dataset.active === '1' });
          loadTab();
        });
      });
    }

    if (activeTab === 'availability') {
      const [availRes, spRes, adminAvailRes] = await Promise.all([
        api.get('/api/availability'),
        api.get('/api/speakers?all=true'),
        api.get('/api/admin-availability'),
      ]);
      const slots = availRes.availability || [];
      const speakers = spRes.speakers || [];
      const adminSlots = adminAvailRes.availability || [];
      body.innerHTML = `
        <div class="card mb-2" style="border-color:color-mix(in srgb,var(--accent) 30%,transparent)">
          <div class="flex-between mb-1">
            <h3 style="margin:0">Admin Availability Calendar (${escapeHtml(user.fullName)})</h3>
            <span class="badge badge-accent">Visible to Speakers &amp; Organizers</span>
          </div>
          <p class="text-subtle text-sm" style="margin:0 0 0.75rem">Publish when you are available for booking review calls and speaker onboarding. Slots marked <strong>Available</strong> show publicly (private notes stay hidden).</p>
          <form id="new-admin-av-form" class="flex-gap mb-2" style="flex-wrap:wrap">
            <input name="date" type="date" class="input" required style="max-width:160px" />
            <input name="startTime" type="time" class="input" value="10:00" style="max-width:120px" />
            <input name="endTime" type="time" class="input" value="18:00" style="max-width:120px" />
            <select name="status" class="select" style="max-width:150px"><option value="AVAILABLE">Available</option><option value="BUSY">Busy</option><option value="UNAVAILABLE">Unavailable</option></select>
            <input name="publicNote" class="input" placeholder="Public note (e.g. Call reviews)" style="flex:1;min-width:170px" />
            <input name="note" class="input" placeholder="Private Admin note" style="flex:1;min-width:150px" />
            <button type="submit" class="btn btn-primary btn-sm">Add Admin Slot</button>
          </form>
          ${
            adminSlots.length
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Time</th><th>Status</th><th>Public Note</th><th>Private Note</th><th>Action</th></tr></thead><tbody>${adminSlots
                  .map((sl) => `<tr><td><strong>${escapeHtml(formatDate(sl.date))}</strong></td><td class="text-sm">${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}</td><td>${statusBadge(sl.status)}</td><td class="text-sm">${escapeHtml(sl.publicNote || '—')}</td><td class="text-sm text-muted">${escapeHtml(sl.note || '—')}</td><td><button type="button" class="btn btn-danger btn-sm" data-del-admin-av="${escapeHtml(sl.id)}">Remove</button></td></tr>`)
                  .join('')}</tbody></table></div>`
              : '<p class="text-subtle text-sm" style="margin:0">No Admin availability windows set yet.</p>'
          }
        </div>

        <div class="card mb-2">
          <h3 style="margin:0 0 0.75rem">Add Speaker Availability Window</h3>
          <form id="new-av-form" class="flex-gap" style="flex-wrap:wrap">
            <select name="speakerId" class="select" style="flex:1;min-width:180px">${speakers.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('')}</select>
            <input name="date" type="date" class="input" required style="max-width:160px" />
            <input name="startTime" type="time" class="input" value="09:30" style="max-width:120px" />
            <input name="endTime" type="time" class="input" value="17:00" style="max-width:120px" />
            <select name="status" class="select" style="max-width:150px"><option value="AVAILABLE">Available</option><option value="TENTATIVE">Tentative</option><option value="UNAVAILABLE">Unavailable</option><option value="CONFIRMED">Confirmed</option></select>
            <button type="submit" class="btn btn-primary btn-sm">Add Slot</button>
          </form>
        </div>
        <div class="card table-wrap">
          <h3 style="margin:0 0 0.75rem">Speaker Availability Windows</h3>
          <table class="data-table">
            <thead><tr><th>Speaker</th><th>Date</th><th>Time</th><th>Status</th><th>Note</th><th>Action</th></tr></thead>
            <tbody>
              ${slots.map((sl) => `<tr><td><strong>${escapeHtml(sl.speakerName)}</strong></td><td>${escapeHtml(formatDate(sl.date))}</td><td class="text-sm">${escapeHtml(sl.startTime)}–${escapeHtml(sl.endTime)}</td><td>${statusBadge(sl.status || 'AVAILABLE')}</td><td class="text-sm text-muted">${escapeHtml(sl.note || '')}</td><td><button type="button" class="btn btn-danger btn-sm" data-del-av="${escapeHtml(sl.id)}">Remove</button></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
      document.getElementById('new-admin-av-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        try {
          await api.post('/api/admin-availability', {
            date: fd.get('date'),
            startTime: fd.get('startTime'),
            endTime: fd.get('endTime'),
            status: fd.get('status'),
            publicNote: fd.get('publicNote'),
            note: fd.get('note'),
          });
          showToast('Admin availability saved!', 'success');
          loadTab();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      body.querySelectorAll('[data-del-admin-av]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.delete(`/api/admin-availability/${encodeURIComponent(btn.dataset.delAdminAv)}`);
          showToast('Admin slot removed', 'info');
          loadTab();
        });
      });
      document.getElementById('new-av-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        try {
          await api.post('/api/availability', { speakerId: fd.get('speakerId'), date: fd.get('date'), startTime: fd.get('startTime'), endTime: fd.get('endTime'), status: fd.get('status') });
          showToast('Availability window added', 'success');
          loadTab();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      body.querySelectorAll('[data-del-av]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.delete(`/api/availability/${encodeURIComponent(btn.dataset.delAv)}`);
          loadTab();
        });
      });
    }

    if (activeTab === 'users') {
      const res = await api.get('/api/admin/users');
      const users = res.users || [];
      body.innerHTML = `
        <div class="card mb-2" style="padding:0.85rem 1.1rem;background:var(--accent-soft);border-color:var(--accent)">
          <p class="text-sm" style="margin:0"><strong>Account Safety Policy:</strong> Accounts are permanently saved in PostgreSQL. Admins can only <strong>Activate</strong> or <strong>Deactivate</strong> accounts — only the account owner can permanently delete their own ID.</p>
        </div>
        <div class="card table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Verified</th><th>MFA</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${users.map((u) => `<tr><td><strong>${escapeHtml(u.fullName)}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(u.companyName || '')}</div></td><td>${escapeHtml(u.email)}</td><td>${(u.roles || []).map((r) => `<span class="badge badge-neutral">${escapeHtml(roleLabel(r))}</span>`).join(' ')}</td><td>${u.isEmailVerified ? 'Yes' : 'No'}</td><td>${u.mfaEnabled ? '<span class="badge badge-success">On</span>' : 'Off'}</td><td>${statusBadge(u.userStatus)}</td><td>${u.id === user.id ? '—' : u.userStatus === 'DELETED' ? '<span class="text-subtle text-sm">Deleted by Owner</span>' : `<button type="button" class="btn btn-secondary btn-sm" data-usr-toggle="${escapeHtml(u.id)}" data-next="${u.userStatus === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'}">${u.userStatus === 'ACTIVE' ? 'Deactivate' : 'Activate'}</button>`}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
      body.querySelectorAll('[data-usr-toggle]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api.patch(`/api/admin/users/${encodeURIComponent(btn.dataset.usrToggle)}`, { userStatus: btn.dataset.next });
            showToast(btn.dataset.next === 'ACTIVE' ? 'Account activated' : 'Account deactivated', 'success');
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    }

    if (activeTab === 'content') {
      const res = await api.get('/api/content?all=true');
      const items = res.content || [];
      body.innerHTML = `
        <div class="card mb-2">
          <h3 style="margin:0 0 0.75rem">Add FAQ or Announcement</h3>
          <form id="new-cms-form">
            <div class="form-row">
              <div class="field"><label>Section</label><select name="section" class="select"><option value="faq">FAQ</option><option value="announcement">Announcement</option><option value="highlight">Highlight</option></select></div>
              <div class="field"><label>Title / Question *</label><input name="title" class="input" required /></div>
            </div>
            <div class="field"><label>Body / Answer *</label><textarea name="body" class="textarea" required></textarea></div>
            <button type="submit" class="btn btn-primary btn-sm">Publish Item</button>
          </form>
        </div>
        <div class="card table-wrap">
          <table class="data-table">
            <thead><tr><th>Section</th><th>Title / Question</th><th>Body / Answer</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${items
                .map(
                  (it) => `
                <tr>
                  <td><span class="badge badge-neutral">${escapeHtml(it.section)}</span></td>
                  <td><strong>${escapeHtml(it.title)}</strong></td>
                  <td class="text-sm text-muted">${escapeHtml(it.body)}</td>
                  <td>${it.isActive !== false ? '<span class="badge badge-success">Visible</span>' : '<span class="badge badge-neutral">Hidden</span>'}</td>
                  <td>
                    <div class="flex-gap">
                      <button type="button" class="btn btn-primary btn-sm" data-edit-cms="${escapeHtml(it.id)}">${icons.edit} Edit</button>
                      <button type="button" class="btn btn-danger btn-sm" data-del-cms="${escapeHtml(it.id)}">Delete</button>
                    </div>
                  </td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;
      document.getElementById('new-cms-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        try {
          await api.post('/api/admin/content', { section: fd.get('section'), title: fd.get('title'), body: fd.get('body') });
          showToast('Content published!', 'success');
          loadTab();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      body.querySelectorAll('[data-edit-cms]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = items.find((x) => x.id === btn.dataset.editCms);
          if (!item) return;
          openModal({
            title: `Edit ${item.section.toUpperCase()} Item`,
            bodyHtml: `
              <form id="edit-cms-form">
                <div class="field">
                  <label>Section</label>
                  <select name="section" class="select">
                    <option value="faq" ${item.section === 'faq' ? 'selected' : ''}>FAQ</option>
                    <option value="announcement" ${item.section === 'announcement' ? 'selected' : ''}>Announcement</option>
                    <option value="highlight" ${item.section === 'highlight' ? 'selected' : ''}>Highlight</option>
                  </select>
                </div>
                <div class="field"><label>Title / Question *</label><input name="title" class="input" required minlength="3" value="${escapeHtml(item.title)}" /></div>
                <div class="field"><label>Body / Answer *</label><textarea name="body" class="textarea" rows="4" required minlength="5">${escapeHtml(item.body)}</textarea></div>
                <label class="checkbox-line mb-2"><input type="checkbox" name="isActive" ${item.isActive !== false ? 'checked' : ''} /><span>Visible on public website</span></label>
                <button type="submit" class="btn btn-primary" style="width:100%">Save Changes</button>
              </form>
            `,
            onMount: (_root, close) => {
              document.getElementById('edit-cms-form').addEventListener('submit', async (ev) => {
                ev.preventDefault();
                const fd = new FormData(ev.currentTarget);
                try {
                  await api.patch(`/api/admin/content/${encodeURIComponent(item.id)}`, {
                    section: fd.get('section'),
                    title: fd.get('title'),
                    body: fd.get('body'),
                    isActive: fd.get('isActive') === 'on',
                  });
                  close();
                  showToast('FAQ / content updated!', 'success');
                  loadTab();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              });
            },
          });
        });
      });
      body.querySelectorAll('[data-del-cms]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Delete this item permanently?')) return;
          await api.delete(`/api/admin/content/${encodeURIComponent(btn.dataset.delCms)}`);
          showToast('Item deleted', 'info');
          loadTab();
        });
      });
    }

    if (activeTab === 'security') {
      const [res, encRes] = await Promise.all([
        api.get('/api/admin/security-events'),
        api.get('/api/admin/encryption-status'),
      ]);
      const events = res.events || [];
      const enc = encRes.encryption || {};
      const sb = encRes.supabase || {};
      const registry = enc.registry || [];
      const counts = enc.countsByField || [];

      body.innerHTML = `
        <div class="alert alert-info mb-2">
          <strong>Security Center</strong> — Live monitoring of failed logins, brute-force lockouts, rate-limit hits, invalid Razorpay HMAC signatures, OTP abuse, reversible field-level encryption metadata, and Supabase integration. Restricted strictly to Admin.
        </div>

        <div class="grid-2 mb-2" style="align-items:start">
          <div class="card">
            <div class="flex-between mb-1">
              <h3 style="margin:0">Data Encryption &amp; Method Registry</h3>
              <span class="badge badge-success">${escapeHtml(enc.algorithm || 'AES-256-GCM')} Active</span>
            </div>
            <p class="text-sm text-muted" style="margin:0 0 0.75rem">
              Sensitive PII, MFA secrets, private speaker contacts/pricing, venue addresses, and payment UTRs are encrypted with <strong>${escapeHtml(enc.algorithm || 'AES-256-GCM')}</strong> (decryptable in future using <code>${escapeHtml(enc.keyStorage || 'ENV:DATA_ENCRYPTION_KEY')}</code>; raw key is <strong>never</strong> stored in the DB).
            </p>
            <div class="kv-grid mb-2">
              <div class="kv-item"><span>Active Key ID</span><strong>${escapeHtml(enc.keyId || 'k1')} (${escapeHtml(enc.envelopeVersion || 'v1')})</strong></div>
              <div class="kv-item"><span>Encrypted Fields</span><strong>${escapeHtml(enc.totalEncryptedFields ?? 0)}</strong></div>
              <div class="kv-item"><span>Decryptable?</span><strong>${enc.isDecryptable ? 'Yes (Authenticated)' : 'No'}</strong></div>
              <div class="kv-item"><span>Key in Database?</span><strong>${enc.keyInDatabase ? 'Yes' : 'No (Safe)'}</strong></div>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Key / Method ID</th><th>Algorithm</th><th>Decryptable</th><th>Storage</th></tr></thead>
                <tbody>
                  ${registry.map((r) => `<tr><td><code>${escapeHtml(r.keyId)}</code></td><td><strong>${escapeHtml(r.algorithm)}</strong> (${escapeHtml(r.mode)})</td><td>${r.isDecryptable ? '<span class="badge badge-success">Decryptable</span>' : '<span class="badge badge-neutral">One-Way Hash</span>'}</td><td class="text-sm text-subtle">${escapeHtml(r.keyStorage)}</td></tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="flex-between mb-1">
              <h3 style="margin:0">Supabase Integration</h3>
              <span class="badge ${sb.configured ? 'badge-success' : 'badge-warning'}">${sb.configured ? 'Configured' : 'Pending'}</span>
            </div>
            <div class="kv-grid mb-2">
              <div class="kv-item"><span>Project Ref</span><strong>${escapeHtml(sb.projectRef || '—')}</strong></div>
              <div class="kv-item"><span>Postgres URI</span><strong>${sb.postgresConfigured ? 'Configured in .env' : 'Not set'}</strong></div>
            </div>
            <h4 style="margin:0 0 0.45rem;font-size:0.9rem">Encrypted Records by Column</h4>
            ${
              counts.length
                ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Table.Column</th><th>Method</th><th>Rows</th></tr></thead><tbody>${counts.map((c) => `<tr><td><code>${escapeHtml(c.tableName)}.${escapeHtml(c.columnName)}</code></td><td class="text-sm">${escapeHtml(c.algorithm)} (${escapeHtml(c.keyId)})</td><td><strong>${c.encryptedCount}</strong></td></tr>`).join('')}</tbody></table></div>`
                : '<p class="text-subtle text-sm" style="margin:0">No encrypted column records yet.</p>'
            }
          </div>
        </div>

        <div class="card table-wrap">
          <h3 style="margin:0 0 0.75rem">Security Events</h3>
          <table class="data-table">
            <thead><tr><th>Severity</th><th>Event</th><th>Email / User</th><th>IP</th><th>Path</th><th>When</th></tr></thead>
            <tbody>
              ${events.length ? events.map((e) => `<tr><td><span class="badge ${e.severity === 'HIGH' || e.severity === 'CRITICAL' ? 'badge-danger' : e.severity === 'MEDIUM' ? 'badge-warning' : 'badge-neutral'}">${escapeHtml(e.severity)}</span></td><td><strong>${escapeHtml(e.eventType)}</strong></td><td class="text-sm">${escapeHtml(e.email || e.userId || '—')}</td><td class="text-sm"><code>${escapeHtml(e.ipAddress || '—')}</code></td><td class="text-sm text-subtle">${escapeHtml(e.path || '—')}</td><td class="text-sm text-subtle">${escapeHtml(formatTimeAgo(e.createdAt))}</td></tr>`).join('') : '<tr><td colspan="6" class="text-subtle">No security events recorded yet.</td></tr>'}
            </tbody>
          </table>
        </div>
      `;
    }

    if (activeTab === 'payments') {
      const [res, emailStatusRes, penaltiesRes] = await Promise.all([
        api.get('/api/payments'),
        api.get('/api/admin/email-status'),
        api.get('/api/admin/speaker-penalties'),
      ]);
      const payments = res.payments || [];
      const refunds = res.refunds || [];
      const transactions = res.transactions || [];
      const penalties = penaltiesRes.penalties || [];
      const mail = emailStatusRes.email || { configured: false, mode: 'sandbox' };
      const providerLabel = mail.mode === 'brevo_smtp' ? 'Brevo SMTP' : mail.mode === 'gmail_smtp' ? 'Gmail SMTP' : 'SMTP';

      body.innerHTML = `
        ${
          !mail.configured
            ? `<div class="alert alert-warning text-sm mb-2">
                <strong>SMTP Email Not Configured Yet:</strong> Payment links are created and saved, and will be emailed directly to the customer’s registered email address once you configure <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_USER</code>, and <code>SMTP_PASS</code> in your local <code>.env</code> file (keep <code>.env</code> private — never commit or share the key).
              </div>`
            : `<div class="alert alert-success text-sm mb-2">
                <strong>${escapeHtml(providerLabel)} Connected:</strong> Issuing or resending a payment link automatically emails the customer’s registered address with QR details via <code>${escapeHtml(mail.host)}:${escapeHtml(mail.port)}</code> (${escapeHtml(mail.userMasked || '')}).
              </div>`
        }
        <div class="card mb-2">
          <div class="flex-between mb-2" style="flex-wrap:wrap;gap:0.5rem">
            <h3 style="margin:0">Payment Requests</h3>
            <div class="flex-gap">
              <span class="badge ${mail.configured ? 'badge-success' : 'badge-warning'}">${mail.configured ? `${escapeHtml(providerLabel)} Ready` : 'SMTP Setup Pending'}</span>
              <span class="badge ${res.razorpayLive ? 'badge-success' : 'badge-warning'}">${res.razorpayLive ? 'Razorpay Live' : 'UPI QR + Sandbox'}</span>
            </div>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Invoice</th><th>Booking</th><th>Customer</th><th>Order / UTR</th><th>Amount</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${payments
                  .map(
                    (p) => `
                  <tr>
                    <td>${
                      p.hasInvoice
                        ? `<a href="/invoices/${escapeHtml(p.invoiceNumber)}" class="btn-link" data-link>${escapeHtml(p.invoiceNumber)}</a>`
                        : `<span>${escapeHtml(p.invoiceNumber)}</span> <span class="text-subtle" style="font-size:0.72rem">(pending)</span>`
                    }</td>
                    <td><strong>${escapeHtml(p.bookingReference)}</strong><div class="text-subtle" style="font-size:0.75rem">${escapeHtml(p.eventName)}</div></td>
                    <td>${escapeHtml(p.customerName)}<div class="text-subtle" style="font-size:0.74rem">${escapeHtml(p.customerEmail || '')}</div></td>
                    <td class="text-sm text-subtle">
                      <div>${escapeHtml(p.razorpayOrderId || '—')}</div>
                      ${p.utrReference ? `<div style="margin-top:0.2rem"><span class="badge badge-warning">UTR: ${escapeHtml(p.utrReference)}</span></div>` : ''}
                    </td>
                    <td><strong>${formatCurrency(p.amount, p.currency)}</strong></td>
                    <td>${statusBadge(p.status)} ${p.isSandbox ? '<span class="badge badge-neutral">Sandbox</span>' : ''}</td>
                    <td>
                      <div class="flex-gap" style="flex-wrap:wrap">
                        ${
                          p.status !== 'CAPTURED' && p.status !== 'REFUNDED'
                            ? `<button type="button" class="btn btn-success btn-sm" data-verify-manual="${escapeHtml(p.id)}" data-utr="${escapeHtml(p.utrReference || '')}" data-ref="${escapeHtml(p.bookingReference)}" data-booking-id="${escapeHtml(p.bookingRequestId)}" data-customer="${escapeHtml(p.customerName || '')}">Verify Receipt</button>
                               <button type="button" class="btn btn-secondary btn-sm" data-resend-pay="${escapeHtml(p.id)}" data-to="${escapeHtml(p.customerEmail || '')}">Resend Link</button>`
                            : '<span class="text-subtle text-sm">—</span>'
                        }
                      </div>
                    </td>
                  </tr>
                `
                  )
                  .join('') || '<tr><td colspan="7" class="text-subtle">No payment requests yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <h3 style="margin:0 0 0.85rem">Refunds (Default 10% Deduction — Customizable)</h3>
          ${
            refunds.length
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Booking</th><th>Customer</th><th>Gross Paid</th><th>Deduction Fee</th><th>Net Refund</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead><tbody>${refunds
                  .map((r) => {
                    const gross = Number(r.grossAmount ?? r.paidAmount ?? r.amount ?? 0);
                    const defaultDed = r.status === 'PROCESSED' ? Number(r.cancellationFee || 0) : Number(r.cancellationFee ?? Math.round(gross * 0.10 * 100) / 100);
                    const canRefundNow = ['REQUESTED', 'APPROVED'].includes(r.status);
                    return `<tr>
                      <td><strong>${escapeHtml(r.bookingReference)}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(r.eventName || '')}</div></td>
                      <td>${escapeHtml(r.customerName || '—')}<div class="text-subtle" style="font-size:0.74rem">${escapeHtml(r.customerEmail || '')}</div></td>
                      <td>${formatCurrency(gross, r.currency)}</td>
                      <td style="color:var(--danger)">${defaultDed ? `− ${formatCurrency(defaultDed, r.currency)}` : '₹0'}</td>
                      <td><strong>${formatCurrency(r.amount, r.currency)}</strong>${r.providerRefundId ? `<div class="text-subtle" style="font-size:0.72rem"><code>${escapeHtml(r.providerRefundId)}</code></div>` : ''}</td>
                      <td class="text-sm">${escapeHtml(r.reason)}</td>
                      <td>${statusBadge(r.status)}</td>
                      <td>${canRefundNow ? `<button type="button" class="btn btn-danger btn-sm" data-proc-refund="${escapeHtml(r.id)}" data-ref="${escapeHtml(r.bookingReference)}" data-customer="${escapeHtml(r.customerName || '')}" data-gross="${escapeHtml(String(gross))}" data-ded="${escapeHtml(String(defaultDed))}" data-rzp-pay="${escapeHtml(r.razorpayPaymentId || '')}" data-reason="${escapeHtml(r.reason || '')}">Refund via Razorpay</button>` : '—'}</td>
                    </tr>`;
                  })
                  .join('')}</tbody></table></div>`
              : '<p class="text-subtle text-sm" style="margin:0">No refunds recorded.</p>'
          }
        </div>
        <div class="card mt-2">
          <h3 style="margin:0 0 0.85rem">Speaker Cancellation Penalties (10% Fine After Approval)</h3>
          ${
            penalties.length
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Speaker</th><th>Booking</th><th>Agreed Charge</th><th>10% Fine</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead><tbody>${penalties
                  .map(
                    (p) => `<tr><td><strong>${escapeHtml(p.speakerName)}</strong></td><td>${escapeHtml(p.bookingReference)}</td><td>${formatCurrency(p.baseCharge)}</td><td style="color:var(--danger)"><strong>${formatCurrency(p.penaltyAmount)}</strong></td><td class="text-sm">${escapeHtml(p.reason)}</td><td>${statusBadge(p.status)}</td><td>${p.status === 'PENDING' ? `<div class="flex-gap"><button type="button" class="btn btn-success btn-sm" data-pen-id="${escapeHtml(p.id)}" data-pen-status="PAID">Mark Paid</button><button type="button" class="btn btn-secondary btn-sm" data-pen-id="${escapeHtml(p.id)}" data-pen-status="WAIVED">Waive</button></div>` : '—'}</td></tr>`
                  )
                  .join('')}</tbody></table></div>`
              : '<p class="text-subtle text-sm" style="margin:0">No speaker cancellation fines recorded.</p>'
          }
        </div>
        <div class="card mt-2">
          <h3 style="margin:0 0 0.85rem">Verified Payment Transactions Ledger</h3>
          ${
            transactions.length
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Txn ID</th><th>Customer</th><th>Booking</th><th>Event</th><th>Amount</th><th>Status</th><th>Verified</th></tr></thead><tbody>${transactions.map((t) => {
                  const badgeHtml = t.verified
                    ? (t.event === 'refund.processed'
                      ? '<span class="badge badge-info">Refund Verified</span>'
                      : t.provider === 'razorpay'
                        ? '<span class="badge badge-success">Razorpay API</span>'
                        : '<span class="badge badge-success">HMAC OK</span>')
                    : '<span class="badge badge-warning">Pending UTR</span>';
                  return `<tr><td><code>${escapeHtml(t.providerTxnId || '—')}</code></td><td><strong>${escapeHtml(t.customerName || '—')}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(t.customerEmail || '')}</div></td><td>${escapeHtml(t.bookingReference)}</td><td>${escapeHtml(t.event)}</td><td>${formatCurrency(t.amount, t.currency)}</td><td>${statusBadge(t.status)}</td><td>${badgeHtml}</td></tr>`;
                }).join('')}</tbody></table></div>`
              : '<p class="text-subtle text-sm" style="margin:0">No transactions yet.</p>'
          }
        </div>
      `;

      body.querySelectorAll('[data-pen-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.patch(`/api/admin/speaker-penalties/${encodeURIComponent(btn.dataset.penId)}`, {
            status: btn.dataset.penStatus,
          });
          showToast(`Penalty marked ${btn.dataset.penStatus}`, 'success');
          loadTab();
        });
      });

      body.querySelectorAll('[data-verify-manual]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ref = btn.dataset.ref;
          const bookingId = btn.dataset.bookingId;
          const originalLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = 'Checking Razorpay…';
          try {
            const out = await api.post(`/api/payments/${encodeURIComponent(btn.dataset.verifyManual)}/admin-verify-manual`, {});
            const rp = out.razorpayPayment || {};
            showToast(`UTR matched on Razorpay for ${ref}! Payment verified.`, 'success');
            openModal({
              title: `Razorpay Receipt Verified — ${ref}`,
              wide: true,
              bodyHtml: `
                <div class="alert alert-success mb-2">
                  <strong>&#10003; Verified Directly Against Razorpay Account!</strong> Customer UTR <code>${escapeHtml(out.customerUtr || '')}</code> matched a captured payment on Razorpay.
                </div>
                <div class="kv-grid mb-2">
                  <div class="kv-item"><span>Customer</span><strong>${escapeHtml(out.customerName || btn.dataset.customer || '—')}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(out.customerEmail || '')}</div></div>
                  <div class="kv-item"><span>Booking / Invoice</span><strong>${escapeHtml(out.bookingReference || ref)}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(out.invoiceNumber || '')}</div></div>
                  <div class="kv-item"><span>Razorpay Payment ID</span><code>${escapeHtml(rp.id || out.paymentRequest?.razorpay_payment_id || '—')}</code></div>
                  <div class="kv-item"><span>Order ID</span><code>${escapeHtml(rp.orderId || out.paymentRequest?.razorpay_order_id || '—')}</code></div>
                  <div class="kv-item"><span>Customer UTR</span><code>${escapeHtml(out.customerUtr || '—')}</code></div>
                  <div class="kv-item"><span>Razorpay RRN / UPI Txn</span><code>${escapeHtml(rp.rrn || rp.upiTransactionId || rp.bankTransactionId || out.customerUtr || '—')}</code></div>
                  <div class="kv-item"><span>Amount Captured</span><strong style="color:var(--success)">${formatCurrency(rp.amountRupees ?? out.paymentRequest?.amount, rp.currency || 'INR')}</strong></div>
                  <div class="kv-item"><span>Status</span><strong>${escapeHtml(String(rp.status || 'captured').toUpperCase())}</strong></div>
                  <div class="kv-item"><span>Method</span><strong>${escapeHtml(String(rp.method || 'upi').toUpperCase())}</strong>${rp.vpa ? `<div class="text-subtle" style="font-size:0.74rem">${escapeHtml(rp.vpa)}</div>` : ''}${rp.bank ? `<div class="text-subtle" style="font-size:0.74rem">${escapeHtml(rp.bank)}</div>` : ''}${rp.cardLast4 ? `<div class="text-subtle" style="font-size:0.74rem">${escapeHtml(rp.cardNetwork || 'Card')} •••• ${escapeHtml(rp.cardLast4)}</div>` : ''}</div>
                  <div class="kv-item"><span>Razorpay Fee / Tax</span><span>${rp.feeRupees !== null && rp.feeRupees !== undefined ? `${formatCurrency(rp.feeRupees)} (Tax: ${formatCurrency(rp.taxRupees || 0)})` : '—'}</span></div>
                  <div class="kv-item"><span>Paid At</span><span>${rp.createdAt ? escapeHtml(formatDate(rp.createdAt)) : 'Verified now'}</span></div>
                </div>
                <div class="flex-between" style="gap:0.75rem;flex-wrap:wrap">
                  <button type="button" class="btn btn-secondary" id="vr-close-btn">Close</button>
                  ${bookingId ? `<button type="button" class="btn btn-primary" id="vr-confirm-booking-btn">Confirm Booking &amp; Issue Invoice</button>` : ''}
                </div>
              `,
              onMount: (root, close) => {
                root.querySelector('#vr-close-btn')?.addEventListener('click', () => { close(); loadTab(); });
                root.querySelector('#vr-confirm-booking-btn')?.addEventListener('click', async (ev) => {
                  ev.currentTarget.disabled = true;
                  try {
                    await api.post(`/api/bookings/${encodeURIComponent(bookingId)}/confirm`, {});
                    showToast(`Booking ${ref} confirmed & invoice issued!`, 'success');
                    close();
                    loadTab();
                  } catch (err) {
                    showToast(err.message, 'error');
                    ev.currentTarget.disabled = false;
                  }
                });
              },
            });
            loadTab();
          } catch (err) {
            const d = err.data || {};
            const orderPays = Array.isArray(d.orderPayments) ? d.orderPayments : [];
            openModal({
              title: `Verification Failed — ${ref}`,
              wide: orderPays.length > 0,
              bodyHtml: `
                <div class="alert alert-danger mb-2">
                  <strong>Payment NOT Captured!</strong><br />
                  ${escapeHtml(err.message || 'Details did not match your Razorpay account.')}
                </div>
                ${d.customerUtr ? `<div class="text-sm mb-2">Customer submitted UTR: <code>${escapeHtml(d.customerUtr)}</code></div>` : ''}
                ${
                  orderPays.length
                    ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Razorpay ID</th><th>Status</th><th>Amount</th><th>Method</th><th>RRN / Txn ID</th></tr></thead><tbody>${orderPays.map((op) => `<tr><td><code>${escapeHtml(op.id || '—')}</code></td><td>${statusBadge(String(op.status || '').toUpperCase())}</td><td>${formatCurrency(op.amountRupees, op.currency)}</td><td>${escapeHtml(op.method || '—')}</td><td><code>${escapeHtml(op.rrn || op.upiTransactionId || op.bankTransactionId || 'none')}</code></td></tr>`).join('')}</tbody></table></div>`
                    : ''
                }
                <div class="flex-between mt-2">
                  <span class="text-subtle text-sm">Status remains unchanged until a matching captured payment is found.</span>
                  <button type="button" class="btn btn-secondary btn-sm" id="vr-fail-close">Close</button>
                </div>
              `,
              onMount: (root, close) => {
                root.querySelector('#vr-fail-close')?.addEventListener('click', close);
              },
            });
            btn.disabled = false;
            btn.textContent = originalLabel;
          }
        });
      });

      body.querySelectorAll('[data-proc-refund]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const refundId = btn.dataset.procRefund;
          const ref = btn.dataset.ref;
          const customerName = btn.dataset.customer;
          const gross = Number(btn.dataset.gross || 0);
          const defaultTenPct = Math.round(gross * 0.10 * 100) / 100;
          const initialDed = Number.isFinite(Number(btn.dataset.ded)) && Number(btn.dataset.ded) >= 0 ? Number(btn.dataset.ded) : defaultTenPct;
          const rzpPayId = btn.dataset.rzpPay || '';
          const origReason = btn.dataset.reason || '';

          openModal({
            title: `Refund via Razorpay — ${ref}`,
            bodyHtml: `
              <form id="rzp-refund-modal-form">
                <div class="kv-grid mb-2">
                  <div class="kv-item"><span>Customer</span><strong>${escapeHtml(customerName || '—')}</strong></div>
                  <div class="kv-item"><span>Gross Paid</span><strong>${formatCurrency(gross)}</strong></div>
                  <div class="kv-item"><span>Razorpay Payment ID</span><code>${escapeHtml(rzpPayId || 'Not linked')}</code></div>
                  <div class="kv-item"><span>Default 10% Fee</span><strong>${formatCurrency(defaultTenPct)}</strong></div>
                </div>
                ${
                  !rzpPayId.startsWith('pay_')
                    ? `<div class="alert alert-warning text-sm mb-2">No live Razorpay payment ID (<code>pay_...</code>) is linked yet. Live Razorpay refunds require a verified Razorpay payment ID.</div>`
                    : ''
                }
                <div class="field">
                  <label for="rf-ded-input">Deduction Amount (INR) — Customizable (default 10%)</label>
                  <input id="rf-ded-input" name="deductionAmount" type="number" min="0" max="${escapeHtml(String(gross))}" step="any" class="input" required value="${escapeHtml(String(initialDed))}" />
                  <div class="chip-row mt-1">
                    <button type="button" class="chip" data-rf-pct="0">0% (₹0)</button>
                    <button type="button" class="chip active" data-rf-pct="10">10% Default (${escapeHtml(formatCurrency(defaultTenPct))})</button>
                    <button type="button" class="chip" data-rf-pct="15">15%</button>
                    <button type="button" class="chip" data-rf-pct="20">20%</button>
                  </div>
                </div>
                <div class="card mb-2" style="padding:0.85rem;background:var(--accent-soft);border-color:transparent">
                  <div class="flex-between">
                    <span class="text-sm" style="font-weight:600">Net Refund to Customer</span>
                    <strong id="rf-net-preview" style="font-size:1.2rem;color:var(--accent)">${formatCurrency(Math.max(0, gross - initialDed))}</strong>
                  </div>
                </div>
                <div class="field">
                  <label for="rf-reason-input">Refund Reason / Note *</label>
                  <input id="rf-reason-input" name="reason" class="input" required minlength="4" value="${escapeHtml(origReason)}" />
                </div>
                <button type="submit" class="btn btn-danger" style="width:100%" id="rf-submit-btn">Refund ${formatCurrency(Math.max(0, gross - initialDed))} via Razorpay</button>
              </form>
            `,
            onMount: (root, close) => {
              const dedInput = root.querySelector('#rf-ded-input');
              const netPreview = root.querySelector('#rf-net-preview');
              const submitBtn = root.querySelector('#rf-submit-btn');

              const updatePreview = () => {
                const ded = Number(dedInput.value);
                const validDed = Number.isFinite(ded) ? Math.min(gross, Math.max(0, ded)) : 0;
                const net = Math.max(0, Math.round((gross - validDed) * 100) / 100);
                netPreview.textContent = formatCurrency(net);
                submitBtn.textContent = net > 0 ? `Refund ${formatCurrency(net)} via Razorpay` : 'Close with Full Deduction (₹0 Refund)';
              };

              dedInput.addEventListener('input', () => {
                root.querySelectorAll('[data-rf-pct]').forEach((c) => c.classList.remove('active'));
                updatePreview();
              });
              root.querySelectorAll('[data-rf-pct]').forEach((chip) => {
                chip.addEventListener('click', () => {
                  const pct = Number(chip.dataset.rfPct);
                  dedInput.value = String(Math.round(gross * (pct / 100) * 100) / 100);
                  root.querySelectorAll('[data-rf-pct]').forEach((c) => c.classList.toggle('active', c === chip));
                  updatePreview();
                });
              });

              root.querySelector('#rzp-refund-modal-form').addEventListener('submit', async (ev) => {
                ev.preventDefault();
                submitBtn.disabled = true;
                submitBtn.textContent = 'Processing Razorpay Refund…';
                const fd = new FormData(ev.currentTarget);
                try {
                  const out = await api.post(`/api/payments/refunds/${encodeURIComponent(refundId)}/process`, {
                    deductionAmount: Number(fd.get('deductionAmount')),
                    reason: String(fd.get('reason') || '').trim(),
                  });
                  close();
                  showToast(`Refund processed (${out.refund?.provider_refund_id || 'OK'}) — Net ${formatCurrency(out.breakdown?.netAmount)}!`, 'success');
                  loadTab();
                } catch (err) {
                  showToast(err.message, 'error');
                  submitBtn.disabled = false;
                  updatePreview();
                }
              });
            },
          });
        });
      });

      body.querySelectorAll('[data-resend-pay]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const out = await api.post(`/api/payments/${encodeURIComponent(btn.dataset.resendPay)}/resend-email`, {});
            const es = out.emailStatus || {};
            if (es.sent) {
              showToast(`Payment link emailed to ${es.to}!`, 'success');
            } else if (es.error) {
              showToast(`Email failed: ${es.error}`, 'error');
            } else {
              showToast(es.reason || 'SMTP not configured yet (.env)', 'info');
            }
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            btn.disabled = false;
          }
        });
      });
    }

    if (activeTab === 'support') {
      const [ticketsRes, testRes] = await Promise.all([api.get('/api/tickets'), api.get('/api/testimonials')]);
      const tickets = ticketsRes.tickets || [];
      const testimonials = testRes.testimonials || [];

      body.innerHTML = `
        <div class="card mb-2">
          <h3 style="margin:0 0 0.85rem">Support Tickets (${tickets.length})</h3>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Subject</th><th>Customer</th><th>Priority</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                ${tickets
                  .map(
                    (t) => `
                  <tr>
                    <td><strong>${escapeHtml(t.subject)}</strong><div class="text-subtle text-sm">${escapeHtml(t.description)}</div></td>
                    <td>${escapeHtml(t.customerName || '—')}</td>
                    <td><span class="badge badge-neutral">${escapeHtml(t.priority)}</span></td>
                    <td>${statusBadge(t.status)}</td>
                    <td>
                      ${t.status !== 'RESOLVED' ? `<button type="button" class="btn btn-success btn-sm" data-resolve="${escapeHtml(t.id)}">Resolve</button>` : '—'}
                    </td>
                  </tr>
                `
                  )
                  .join('') || '<tr><td colspan="5" class="text-subtle">No support tickets.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <h3 style="margin:0 0 0.85rem">Testimonials (${testimonials.length})</h3>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Customer</th><th>Rating</th><th>Quote</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                ${testimonials
                  .map(
                    (t) => `
                  <tr>
                    <td><strong>${escapeHtml(t.customerName)}</strong><div class="text-subtle" style="font-size:0.75rem">${escapeHtml(t.speakerName || '')}</div></td>
                    <td style="color:var(--accent)">${'★'.repeat(t.rating)}</td>
                    <td class="text-sm">${escapeHtml(t.body)}</td>
                    <td>${t.isPublished ? '<span class="badge badge-success">Published</span>' : '<span class="badge badge-warning">Pending</span>'}</td>
                    <td><button type="button" class="btn btn-secondary btn-sm" data-toggle-test="${escapeHtml(t.id)}" data-pub="${t.isPublished ? '0' : '1'}">${t.isPublished ? 'Unpublish' : 'Publish'}</button></td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      body.querySelectorAll('[data-resolve]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.patch(`/api/tickets/${encodeURIComponent(btn.dataset.resolve)}`, { status: 'RESOLVED' });
          showToast('Ticket resolved', 'success');
          loadTab();
        });
      });
      body.querySelectorAll('[data-toggle-test]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.patch(`/api/testimonials/${encodeURIComponent(btn.dataset.toggleTest)}`, { isPublished: btn.dataset.pub === '1' });
          showToast('Testimonial visibility updated', 'success');
          loadTab();
        });
      });
    }

    if (activeTab === 'audit') {
      const [logsRes, settingsRes] = await Promise.all([api.get('/api/dashboard/audit-logs'), api.get('/api/admin/settings')]);
      const logs = logsRes.logs || [];
      const settings = settingsRes.settings || [];

      body.innerHTML = `
        <div class="card mb-2">
          <h3 style="margin:0 0 0.85rem">Platform Settings</h3>
          <div class="grid-2">
            ${settings
              .map(
                (s) => `
              <form class="card" style="padding:0.9rem;background:var(--bg-subtle)" data-setting-form="${escapeHtml(s.key)}">
                <div class="flex-between mb-1">
                  <strong>${escapeHtml(s.key)}</strong>
                </div>
                <div class="text-subtle text-sm mb-1">${escapeHtml(s.description || '')}</div>
                <div class="flex-gap">
                  <input class="input" name="val" value="${escapeHtml(typeof s.value === 'string' ? s.value : JSON.stringify(s.value))}" style="flex:1" />
                  <button type="submit" class="btn btn-primary btn-sm">Save</button>
                </div>
              </form>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="card">
          <h3 style="margin:0 0 0.85rem">Immutable Admin Audit Log</h3>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Action</th><th>Resource</th><th>Actor</th><th>Details</th><th>When</th></tr></thead>
              <tbody>
                ${logs
                  .map(
                    (l) => `
                  <tr>
                    <td><span class="badge badge-neutral">${escapeHtml(l.action)}</span></td>
                    <td class="text-sm">${escapeHtml(l.resource)}</td>
                    <td class="text-sm">${escapeHtml(l.actorName)}</td>
                    <td class="text-sm text-muted"><code>${escapeHtml(JSON.stringify(l.after || {}))}</code></td>
                    <td class="text-sm text-subtle">${escapeHtml(formatTimeAgo(l.createdAt))}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      body.querySelectorAll('[data-setting-form]').forEach((f) => {
        f.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const key = f.dataset.settingForm;
          let value = f.val.value;
          if (/^\d+(\.\d+)?$/.test(value)) value = Number(value);
          await api.put('/api/admin/settings', { key, value });
          showToast(`Saved ${key}`, 'success');
        });
      });
    }
  };

  async function openBookingManager(bookingId, speakers) {
    const res = await api.get(`/api/bookings/${encodeURIComponent(bookingId)}`);
    const b = res.booking;

    openModal({
      title: `Manage ${b.reference} — ${b.eventName}`,
      bodyHtml: `
        <div class="modal-section">
          <div class="flex-between">
            <div class="flex-gap">${statusBadge(b.status)} ${b.allocationStatus ? `<span class="badge badge-neutral">Allocation: ${escapeHtml(b.allocationStatus)}</span>` : ''}</div>
            <strong style="font-size:1.1rem">${formatCurrency(b.finalAmount || b.budgetAmount)}</strong>
          </div>
          <div class="kv-grid mt-2">
            <div class="kv-item"><span>Customer</span><strong>${escapeHtml(b.customer?.fullName || b.contactName || '—')}</strong></div>
            <div class="kv-item"><span>Event Date</span><strong>${escapeHtml(formatDate(b.eventDate))}</strong></div>
            <div class="kv-item"><span>City</span><strong>${escapeHtml(b.venueCity || 'TBD')}</strong></div>
            <div class="kv-item"><span>Preferred</span><strong>${escapeHtml(b.preferredSpeaker?.displayName || 'Any')}</strong></div>
          </div>
          ${b.notes ? `<p class="text-sm text-muted mt-2" style="margin-bottom:0"><strong>Brief:</strong> ${escapeHtml(b.notes)}</p>` : ''}
        </div>

        ${
          b.status === 'PAYMENT_VERIFIED'
            ? `
          <div class="modal-section">
            <div class="alert alert-success">Payment is verified! Ready for official confirmation & invoice generation.</div>
            <button type="button" class="btn btn-success" style="width:100%" id="mgr-confirm-btn">Confirm Booking & Issue Invoice</button>
          </div>
        `
            : ''
        }

        ${
          ['SPEAKER_IDENTIFIED', 'UNDER_REVIEW', 'SPEAKER_AVAILABILITY_CHECKING'].includes(b.status) && !b.paymentRequest
            ? `
          <div class="modal-section">
            <h4 style="margin:0 0 0.6rem">Issue Payment Request</h4>
            <div class="flex-gap">
              <input id="mgr-pay-amt" type="number" min="0" step="any" class="input" style="max-width:200px" value="${escapeHtml(b.finalAmount ?? b.agreedAmount ?? b.budgetAmount ?? 100000)}" />
              <button type="button" class="btn btn-primary btn-sm" id="mgr-issue-pay">Send Payment Link &amp; Email Customer</button>
            </div>
          </div>
        `
            : ''
        }

        ${
          !b.paymentRequest && !['BOOKING_CONFIRMED', 'BOOKING_COMPLETED', 'REJECTED', 'REFUNDED', 'PAYMENT_VERIFIED'].includes(b.status)
            ? `
          <div class="modal-section">
            <h4 style="margin:0 0 0.6rem">Allocate Speaker & Pricing</h4>
            <form id="mgr-alloc-form">
              <div class="form-row">
                <div class="field">
                  <label>Speaker</label>
                  <select name="speakerId" class="select">
                    ${speakers.map((s) => `<option value="${escapeHtml(s.id)}" ${(b.selectedSpeakerId || b.preferredSpeakerId) === s.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>Agreed Speaker Fee (INR)</label>
                  <input name="agreedAmount" type="number" min="0" step="any" class="input" required value="${escapeHtml(b.agreedAmount ?? b.budgetAmount ?? 200000)}" />
                </div>
              </div>
              <div class="form-row">
                <div class="field">
                  <label>Discount (INR)</label>
                  <input name="discountAmount" type="number" min="0" step="any" class="input" value="${escapeHtml(b.discountAmount ?? 0)}" />
                </div>
                <div class="field">
                  <label>Session Terms</label>
                  <input name="sessionTerms" class="input" placeholder="60-min keynote + Q&A" value="${escapeHtml(b.allocation?.sessionTerms || '')}" />
                </div>
              </div>
              <button type="submit" class="btn btn-secondary btn-sm">Allocate Speaker (Moves to SPEAKER_IDENTIFIED)</button>
            </form>
          </div>
        `
            : ''
        }

        ${
          ['PAYMENT_VERIFIED', 'BOOKING_CONFIRMED', 'BOOKING_COMPLETED', 'REFUND_REQUESTED'].includes(b.status) && b.paymentRequest
            ? `
          <div class="modal-section">
            <h4 style="margin:0 0 0.4rem">Issue Refund via Razorpay (Default 10% Deduction — Customizable)</h4>
            <p class="text-subtle text-sm" style="margin:0 0 0.6rem">Gross paid: ${formatCurrency(b.paymentRequest.amount)} • Default 10% fee: ${formatCurrency(Math.round(Number(b.paymentRequest.amount) * 0.10 * 100) / 100)} • Net refund: <strong id="mgr-rf-net">${formatCurrency(Math.round(Number(b.paymentRequest.amount) * 0.90 * 100) / 100)}</strong></p>
            <form id="mgr-refund-form" class="flex-gap" style="flex-wrap:wrap">
              <div style="display:flex;flex-direction:column;gap:0.2rem">
                <span class="text-subtle" style="font-size:0.72rem">Deduction Fee (INR)</span>
                <input id="mgr-rf-ded" name="deductionAmount" type="number" class="input" style="max-width:155px" min="0" max="${escapeHtml(String(b.paymentRequest.amount))}" step="any" required value="${escapeHtml(String(Math.round(Number(b.paymentRequest.amount) * 0.10 * 100) / 100))}" />
              </div>
              <div style="display:flex;flex-direction:column;gap:0.2rem;flex:1;min-width:180px">
                <span class="text-subtle" style="font-size:0.72rem">Reason</span>
                <input name="reason" class="input" required placeholder="Refund reason (min 4 chars)" />
              </div>
              <button type="submit" class="btn btn-danger btn-sm" style="align-self:flex-end">Refund via Razorpay</button>
            </form>
          </div>
        `
            : ''
        }

        <div class="modal-section">
          <h4 style="margin:0 0 0.6rem">Update Status</h4>
          <form id="mgr-status-form" class="flex-gap">
            <select name="status" class="select" style="flex:1;min-width:200px">
              ${ALL_STATUSES.map((s) => `<option value="${s}" ${b.status === s ? 'selected' : ''}>${s.replace(/_/g, ' ')}</option>`).join('')}
            </select>
            <input name="reason" class="input" style="flex:1;min-width:180px" placeholder="Curator note / reason" />
            <button type="submit" class="btn btn-secondary btn-sm">Update</button>
          </form>
        </div>

        <div class="modal-section">
          <h4 style="margin:0 0 0.5rem">Status History</h4>
          ${(b.statusHistory || [])
            .map(
              (h) => `<div style="padding:0.4rem 0;border-bottom:1px solid var(--border);font-size:0.82rem"><strong>${escapeHtml(h.toStatus)}</strong> — ${escapeHtml(h.reason || '')} <span class="text-subtle">(${escapeHtml(formatTimeAgo(h.createdAt))})</span></div>`
            )
            .join('')}
        </div>
      `,
      onMount: (_root, close) => {
        document.getElementById('mgr-confirm-btn')?.addEventListener('click', async () => {
          try {
            await api.post(`/api/bookings/${encodeURIComponent(b.id)}/confirm`, {});
            close();
            showToast('Booking confirmed & invoice issued!', 'success');
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });

        document.getElementById('mgr-issue-pay')?.addEventListener('click', async () => {
          const btn = document.getElementById('mgr-issue-pay');
          btn.disabled = true;
          try {
            const out = await api.post('/api/payments/request', {
              bookingRequestId: b.id,
              amount: Number(document.getElementById('mgr-pay-amt').value),
            });
            close();
            const es = out.emailStatus || {};
            if (es.sent) {
              showToast(`Payment link issued & emailed to ${es.to}!`, 'success');
            } else if (es.error) {
              showToast(`Payment link created, but email failed: ${es.error}`, 'error');
            } else {
              showToast(`Payment link issued (add SMTP_USER & SMTP_PASS in .env to email ${es.to || 'customer'}).`, 'info');
            }
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        });

        document.getElementById('mgr-alloc-form')?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.currentTarget);
          try {
            await api.post(`/api/bookings/${encodeURIComponent(b.id)}/allocate`, {
              speakerId: fd.get('speakerId'),
              agreedAmount: Number(fd.get('agreedAmount')),
              discountAmount: Number(fd.get('discountAmount') || 0),
              sessionTerms: fd.get('sessionTerms'),
            });
            close();
            showToast('Speaker allocated!', 'success');
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });

        const mgrRfDed = document.getElementById('mgr-rf-ded');
        const mgrRfNet = document.getElementById('mgr-rf-net');
        if (mgrRfDed && mgrRfNet && b.paymentRequest) {
          mgrRfDed.addEventListener('input', () => {
            const g = Number(b.paymentRequest.amount || 0);
            const d = Math.min(g, Math.max(0, Number(mgrRfDed.value) || 0));
            mgrRfNet.textContent = formatCurrency(Math.max(0, Math.round((g - d) * 100) / 100));
          });
        }
        document.getElementById('mgr-refund-form')?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.currentTarget);
          try {
            const out = await api.post('/api/payments/refunds', {
              bookingRequestId: b.id,
              deductionAmount: Number(fd.get('deductionAmount')),
              reason: fd.get('reason'),
            });
            close();
            showToast(`Refund processed (${out.refund?.provider_refund_id || 'OK'}) and invoice voided`, 'success');
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });

        document.getElementById('mgr-status-form')?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.currentTarget);
          try {
            const out = await api.patch(`/api/bookings/${encodeURIComponent(b.id)}/status`, {
              status: fd.get('status'),
              reason: fd.get('reason'),
            });
            close();
            if (out.emailStatus?.sent) {
              showToast(`Status updated & payment details emailed to ${out.emailStatus.to}!`, 'success');
            } else {
              showToast('Status updated!', 'success');
            }
            loadTab();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  }

  await loadTab();
}
