import { api } from '../api.js';
import { renderIndianStateOptions } from '../india.js';
import {
  escapeHtml,
  fileToDataUrl,
  formatCurrency,
  formatDate,
  openModal,
  roleLabel,
  showToast,
  statusBadge,
} from '../ui.js';

export async function renderDashboard(container, { user, query, navigate, onAuthChange }) {
  const isSuper = Boolean(user?.roles?.includes('SUPER_ADMIN'));
  const isSub = Boolean(user?.roles?.includes('SUB_ADMIN'));
  if (!user || (!isSuper && !isSub)) {
    showToast('Administrator access required.', 'error');
    navigate(user ? '/' : '/auth/login?next=/dashboard');
    return;
  }

  const perms = new Set(isSuper ? ['speakers', 'customers', 'quotations', 'bookings', 'payments', 'refunds', 'emails', 'reports'] : (user.permissions || []));
  const can = (p) => isSuper || perms.has(p);

  // Exact 13 operational sidebar items only (filtered by role/permissions)
  const navItems = [
    { key: 'dashboard', label: 'Dashboard', show: true },
    { key: 'speakers', label: 'Speakers', show: can('speakers') },
    { key: 'customers', label: 'Customers', show: can('customers') },
    { key: 'quotation-requests', label: 'Quotation Requests', show: can('quotations') },
    { key: 'quotations', label: 'Quotations', show: can('quotations') },
    { key: 'bookings', label: 'Bookings', show: can('bookings') },
    { key: 'payments', label: 'Payments', show: can('payments') },
    { key: 'refunds', label: 'Refunds', show: can('refunds') },
    { key: 'emails', label: 'Email Notifications', show: can('emails') },
    { key: 'sub-admins', label: 'Sub-Admin Management', show: isSuper },
    { key: 'activity-logs', label: 'Activity Logs', show: can('reports') },
    { key: 'settings', label: 'Settings', show: isSuper },
  ].filter((x) => x.show);

  const reqTab = query?.get('tab') || 'dashboard';
  let activeTab = navItems.some((x) => x.key === reqTab) ? reqTab : 'dashboard';
  let mobileMenuOpen = false;

  const paintShell = async () => {
    container.innerHTML = `
      <div class="container">
        <button type="button" class="btn btn-secondary btn-sm admin-mobile-toggle" id="adm-mob-btn" aria-label="Toggle admin menu">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
          <span>Admin Menu</span>
        </button>
        <div class="admin-shell">
          <aside class="admin-sidebar ${mobileMenuOpen ? 'open' : ''}" id="adm-sidebar">
            <div class="admin-sidebar-head">
              <strong>${escapeHtml(user.fullName)}</strong>
              <span>${escapeHtml(roleLabel(isSuper ? 'SUPER_ADMIN' : 'SUB_ADMIN'))}</span>
            </div>
            ${navItems.map((it) => `
              <button type="button" class="admin-nav-btn ${activeTab === it.key ? 'active' : ''}" data-adm-tab="${it.key}">
                <span>${escapeHtml(it.label)}</span>
              </button>
            `).join('')}
            <button type="button" class="admin-nav-btn danger" id="adm-logout">Logout</button>
          </aside>
          <section class="admin-main" id="adm-main">
            <div class="card page-loading">Loading ${escapeHtml(navItems.find((x) => x.key === activeTab)?.label || 'section')}…</div>
          </section>
        </div>
      </div>
    `;

    document.getElementById('adm-mob-btn')?.addEventListener('click', () => {
      mobileMenuOpen = !mobileMenuOpen;
      document.getElementById('adm-sidebar')?.classList.toggle('open', mobileMenuOpen);
    });
    document.getElementById('adm-sidebar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-adm-tab]');
      if (!btn) return;
      activeTab = btn.dataset.admTab;
      mobileMenuOpen = false;
      window.history.replaceState({}, '', `/dashboard?tab=${encodeURIComponent(activeTab)}`);
      paintShell();
    });
    document.getElementById('adm-logout').addEventListener('click', async () => {
      try { await api.post('/api/auth/logout', {}); } catch { /* ignore */ }
      api.setAuthToken(null);
      if (onAuthChange) await onAuthChange(null);
      showToast('Signed out', 'info');
      navigate('/');
    });

    const main = document.getElementById('adm-main');

    try {
      if (activeTab === 'dashboard') await renderOverview(main);
      else if (activeTab === 'speakers') await renderSpeakersTab(main);
      else if (activeTab === 'customers') await renderCustomersTab(main);
      else if (activeTab === 'quotation-requests') await renderQuotationRequestsTab(main);
      else if (activeTab === 'quotations') await renderQuotationsTab(main);
      else if (activeTab === 'bookings') await renderBookingsTab(main);
      else if (activeTab === 'payments') await renderPaymentsTab(main);
      else if (activeTab === 'refunds') await renderRefundsTab(main);
      else if (activeTab === 'emails') await renderEmailsTab(main);
      else if (activeTab === 'sub-admins') await renderSubAdminsTab(main);
      else if (activeTab === 'activity-logs') await renderActivityTab(main);
      else if (activeTab === 'settings') await renderSettingsTab(main);
    } catch (err) {
      main.innerHTML = `<div class="card empty-state"><p style="color:var(--danger)">${escapeHtml(err.message || 'Unable to load module.')}</p></div>`;
    }
  };

  // ── 1. Dashboard Overview (9 Real DB KPI Cards — zero AI/charts!)
  async function renderOverview(el) {
    const [stats, act] = await Promise.all([
      api.get('/api/dashboard/stats'),
      api.get('/api/dashboard/activity').catch(() => ({ activity: [] })),
    ]);

    const cards = [
      ['Total Speakers', stats.totalSpeakers ?? 0, false],
      ['Active Speakers', stats.activeSpeakers ?? 0, false],
      ['New Quotation Requests', stats.newQuotationRequests ?? 0, true],
      ['Pending Quotations', stats.pendingQuotations ?? 0, false],
      ['Accepted Quotations', stats.acceptedQuotations ?? 0, true],
      ['Active Bookings', stats.activeBookings ?? 0, false],
      ['Pending Payment Verifications', stats.pendingPaymentVerifications ?? 0, true],
      ['Confirmed Payments', stats.confirmedPayments ?? 0, false],
      ['Pending Refund Requests', stats.pendingRefundRequests ?? 0, true],
    ];

    el.innerHTML = `
      <div class="page-header" style="padding-top:0">
        <div>
          <h1>Operational <span>Dashboard</span></h1>
          <p>Live counts calculated directly from the database. Manual verification required for all quotations, payments, and refunds.</p>
        </div>
      </div>
      <div class="kpi-strip">
        ${cards.map(([label, val, hl]) => `
          <div class="kpi-card ${hl ? 'highlight' : ''}">
            <span>${escapeHtml(label)}</span>
            <strong>${escapeHtml(String(val))}</strong>
          </div>`).join('')}
      </div>
      <div class="card">
        <h3 style="margin:0 0 0.75rem">Recent Workflow Activity</h3>
        ${(act.activity || []).length
          ? `<div style="display:flex;flex-direction:column;gap:0.45rem">
              ${act.activity.slice(0, 12).map((a) => `
                <div class="flex-between text-sm" style="padding:0.5rem 0;border-bottom:1px solid var(--border);flex-wrap:wrap;gap:0.4rem">
                  <span><strong>${escapeHtml(a.bookingReference)}</strong> — ${escapeHtml(a.toStatus.replace(/_/g, ' '))} <span class="text-subtle">(${escapeHtml(a.reason || '')})</span></span>
                  <span class="text-subtle" style="font-size:0.74rem">${escapeHtml(a.actorName || a.actorRole || '')} • ${escapeHtml(formatDate(a.createdAt))}</span>
                </div>`).join('')}
            </div>`
          : `<p class="text-subtle text-sm" style="margin:0">No booking workflow events logged yet.</p>`}
      </div>
    `;
  }

  // ── 2. Speakers Management
  async function renderSpeakersTab(el) {
    const [spRes, catRes] = await Promise.all([
      api.get('/api/speakers?all=true'),
      api.get('/api/speakers/categories'),
    ]);
    const speakers = spRes.speakers || [];
    const cats = catRes.categories || [];

    el.innerHTML = `
      <div class="flex-between mb-2" style="flex-wrap:wrap;gap:0.75rem">
        <div><h2 style="margin:0">Speakers (${speakers.length})</h2><p class="text-sm text-muted" style="margin:0">Only Published speakers appear publicly. Private notes and contacts are never exposed.</p></div>
        <button type="button" class="btn btn-primary btn-sm" id="sp-add-btn">+ Add Speaker</button>
      </div>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Speaker</th><th>Location</th><th>Status</th><th>Featured</th><th>Actions</th></tr></thead>
          <tbody>
            ${speakers.map((s) => `
              <tr>
                <td>
                  <strong>${escapeHtml(s.name)}</strong>
                  <div class="text-subtle text-sm">${escapeHtml(s.headline)}</div>
                </td>
                <td>${escapeHtml([s.city, s.state].filter(Boolean).join(', ') || 'India')}</td>
                <td>${statusBadge(s.speakerStatus === 'ACTIVE' && s.isPublic ? 'ACTIVE' : s.speakerStatus)}</td>
                <td>${s.isFeatured ? '<span class="badge badge-success">Featured</span>' : '—'}</td>
                <td>
                  <div class="admin-table-actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-sp-edit="${escapeHtml(s.id)}">Edit</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-sp-pub="${escapeHtml(s.id)}" data-pub="${s.isPublic ? '0' : '1'}">${s.isPublic ? 'Unpublish' : 'Publish'}</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-sp-arch="${escapeHtml(s.id)}" style="color:var(--danger)">Archive</button>
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;

    const openSpeakerModal = (sp = null) => {
      openModal({
        title: sp ? `Edit Speaker — ${sp.name}` : 'Add New Speaker',
        wide: true,
        bodyHtml: `
          <form id="sp-form">
            <div class="form-row">
              <div class="field"><label>Full Name *</label><input id="sf-name" class="input" required value="${escapeHtml(sp?.name || '')}" /></div>
              <div class="field"><label>Professional Designation / Headline *</label><input id="sf-head" class="input" required value="${escapeHtml(sp?.headline || '')}" /></div>
            </div>
            <div class="field"><label>Short Biography *</label><textarea id="sf-sbio" class="textarea" rows="2" required>${escapeHtml(sp?.shortBio || '')}</textarea></div>
            <div class="field"><label>Detailed Biography</label><textarea id="sf-lbio" class="textarea" rows="3">${escapeHtml(sp?.longBio || '')}</textarea></div>
            <div class="form-row">
              <div class="field"><label>City</label><input id="sf-city" class="input" value="${escapeHtml(sp?.city || '')}" /></div>
              <div class="field"><label>State / UT</label><select id="sf-state" class="select">${renderIndianStateOptions(sp?.state || '', { placeholder: 'Select State' })}</select></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Years of Experience</label><input id="sf-exp" type="number" min="0" class="input" value="${escapeHtml(sp?.yearsOfExperience ?? 10)}" /></div>
              <div class="field"><label>Languages (comma-separated)</label><input id="sf-lang" class="input" value="${escapeHtml((sp?.languages || ['English', 'Hindi']).join(', '))}" /></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Areas of Expertise (comma-separated)</label><input id="sf-expert" class="input" value="${escapeHtml((sp?.expertise || []).join(', '))}" /></div>
              <div class="field"><label>Industries Served (comma-separated)</label><input id="sf-ind" class="input" value="${escapeHtml((sp?.industries || []).join(', '))}" /></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Speaking Topics (one per line)</label><textarea id="sf-topics" class="textarea" rows="2">${escapeHtml((sp?.presentationTopics || []).join('\n'))}</textarea></div>
              <div class="field"><label>Awards &amp; Recognitions (one per line)</label><textarea id="sf-awards" class="textarea" rows="2">${escapeHtml((sp?.awards || []).join('\n'))}</textarea></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Preferred Formats (comma-separated)</label><input id="sf-fmt" class="input" value="${escapeHtml((sp?.preferredFormats || ['Keynote', 'Workshop', 'Fireside']).join(', '))}" /></div>
              <div class="field"><label>Event Modes (comma-separated)</label><input id="sf-modes" class="input" value="${escapeHtml((sp?.eventModes || ['offline', 'online']).join(', '))}" /></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Visibility Status</label>
                <select id="sf-status" class="select">
                  <option value="DRAFT" ${sp?.speakerStatus === 'DRAFT' ? 'selected' : ''}>Draft</option>
                  <option value="PENDING_REVIEW" ${sp?.speakerStatus === 'PENDING_REVIEW' ? 'selected' : ''}>Pending Approval</option>
                  <option value="ACTIVE" ${sp?.speakerStatus === 'ACTIVE' ? 'selected' : ''}>Published</option>
                  <option value="UNPUBLISHED" ${sp?.speakerStatus === 'UNPUBLISHED' ? 'selected' : ''}>Unpublished</option>
                  <option value="ARCHIVED" ${sp?.speakerStatus === 'ARCHIVED' ? 'selected' : ''}>Archived</option>
                </select>
              </div>
              <div class="field"><label>Availability Indicator</label><input id="sf-avail" class="input" value="${escapeHtml(sp?.availabilityLabel || 'Available on Request')}" /></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Categories</label>
                <select id="sf-cats" class="select" multiple style="min-height:80px">
                  ${cats.map((c) => `<option value="${escapeHtml(c.code)}" ${(sp?.categories || []).includes(c.code) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label>Profile Photo (upload PNG/JPEG/WebP)</label>
                <input id="sf-photo-file" type="file" accept="image/png,image/jpeg,image/webp" class="input" />
                <input id="sf-photo-url" class="input mt-1" placeholder="Or photo URL" value="${escapeHtml(sp?.photoUrl || '')}" />
              </div>
            </div>
            <div class="form-row">
              <div class="field"><label>Admin-Only Contact Email (encrypted)</label><input id="sf-aemail" type="email" class="input" value="${escapeHtml(sp?.adminContactEmail || '')}" /></div>
              <div class="field"><label>Admin-Only Pricing Notes (encrypted)</label><input id="sf-anotes" class="input" value="${escapeHtml(sp?.adminPricingNotes || '')}" /></div>
            </div>
            <label class="checkbox-line mb-2"><input type="checkbox" id="sf-feat" ${sp?.isFeatured ? 'checked' : ''} /><span>Feature on homepage</span></label>
            <button type="submit" class="btn btn-primary" id="sf-save">${sp ? 'Save Changes' : 'Create Speaker'}</button>
          </form>
        `,
        onMount: (_r, close) => {
          document.getElementById('sp-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('sf-save');
            btn.disabled = true;
            try {
              let photoUrl = document.getElementById('sf-photo-url').value.trim() || null;
              const photoFile = document.getElementById('sf-photo-file').files[0];
              if (photoFile) {
                const dataUrl = await fileToDataUrl(photoFile);
                const up = await api.post('/api/admin/upload', { dataUrl });
                photoUrl = up.url;
              }
              const statusVal = document.getElementById('sf-status').value;
              const payload = {
                displayName: document.getElementById('sf-name').value.trim(),
                headline: document.getElementById('sf-head').value.trim(),
                shortBio: document.getElementById('sf-sbio').value.trim(),
                longBio: document.getElementById('sf-lbio').value.trim(),
                city: document.getElementById('sf-city').value.trim(),
                state: document.getElementById('sf-state').value,
                yearsOfExperience: Number(document.getElementById('sf-exp').value) || 0,
                languages: document.getElementById('sf-lang').value,
                expertiseAreas: document.getElementById('sf-expert').value,
                industries: document.getElementById('sf-ind').value,
                presentationTopics: document.getElementById('sf-topics').value,
                awards: document.getElementById('sf-awards').value,
                preferredFormats: document.getElementById('sf-fmt').value,
                eventModes: document.getElementById('sf-modes').value,
                speakerStatus: statusVal,
                isPublic: statusVal === 'ACTIVE',
                isFeatured: document.getElementById('sf-feat').checked,
                availabilityLabel: document.getElementById('sf-avail').value.trim() || 'Available on Request',
                categories: [...document.getElementById('sf-cats').selectedOptions].map((o) => o.value),
                photoUrl,
                adminContactEmail: document.getElementById('sf-aemail').value.trim() || null,
                adminPricingNotes: document.getElementById('sf-anotes').value.trim() || null,
              };
              if (sp) await api.patch(`/api/speakers/${encodeURIComponent(sp.id)}`, payload);
              else await api.post('/api/speakers', payload);
              showToast(sp ? 'Speaker updated.' : 'Speaker added.', 'success');
              close();
              await renderSpeakersTab(el);
            } catch (err) {
              showToast(err.message, 'error');
              btn.disabled = false;
            }
          });
        },
      });
    };

    document.getElementById('sp-add-btn').addEventListener('click', () => openSpeakerModal(null));
    el.querySelectorAll('[data-sp-edit]').forEach((b) => {
      b.addEventListener('click', () => openSpeakerModal(speakers.find((x) => x.id === b.dataset.spEdit)));
    });
    el.querySelectorAll('[data-sp-pub]').forEach((b) => {
      b.addEventListener('click', async () => {
        const pub = b.dataset.pub === '1';
        await api.patch(`/api/speakers/${encodeURIComponent(b.dataset.spPub)}`, { speakerStatus: pub ? 'ACTIVE' : 'UNPUBLISHED', isPublic: pub });
        showToast(pub ? 'Speaker published.' : 'Speaker unpublished.', 'success');
        await renderSpeakersTab(el);
      });
    });
    el.querySelectorAll('[data-sp-arch]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api.patch(`/api/speakers/${encodeURIComponent(b.dataset.spArch)}`, { speakerStatus: 'ARCHIVED', isPublic: false });
        showToast('Speaker archived.', 'info');
        await renderSpeakersTab(el);
      });
    });
  }

  // ── 3. Customers Management (never deletes accounts — activate/deactivate only!)
  async function renderCustomersTab(el) {
    const res = await api.get('/api/admin/users');
    const users = res.users || [];
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Customers &amp; Registered Accounts (${users.length})</h2>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${users.map((u) => {
              const protectedAcc = u.roles.includes('SUPER_ADMIN') || u.id === user.id || u.userStatus === 'DELETED';
              return `
                <tr>
                  <td><strong>${escapeHtml(u.fullName)}</strong><div class="text-subtle text-sm">${escapeHtml(u.companyName || '')}</div></td>
                  <td>${escapeHtml(u.email)}</td>
                  <td>${u.roles.map((r) => `<span class="badge badge-neutral">${escapeHtml(roleLabel(r))}</span>`).join(' ')}</td>
                  <td>${statusBadge(u.userStatus)}</td>
                  <td>
                    ${protectedAcc ? '<span class="text-subtle text-sm">Protected</span>' : `
                      <button type="button" class="btn btn-secondary btn-sm" data-u-toggle="${escapeHtml(u.id)}" data-next="${u.userStatus === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'}">
                        ${u.userStatus === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                      </button>`}
                  </td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('[data-u-toggle]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api.patch(`/api/admin/users/${encodeURIComponent(b.dataset.uToggle)}`, { userStatus: b.dataset.next });
          showToast(`Account set to ${b.dataset.next}.`, 'success');
          await renderCustomersTab(el);
        } catch (err) { showToast(err.message, 'error'); }
      });
    });
  }

  // ── 4. Quotation Requests
  async function renderQuotationRequestsTab(el) {
    const res = await api.get('/api/quotation-requests');
    const reqs = res.requests || [];
    let subAdmins = [];
    if (isSuper) {
      try { subAdmins = (await api.get('/api/admin/sub-admins')).subAdmins || []; } catch { subAdmins = []; }
    }
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Quotation Requests (${reqs.length})</h2>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Request ID</th><th>Customer</th><th>Speaker</th><th>Event</th><th>Status</th><th>Assigned To</th><th>Actions</th></tr></thead>
          <tbody>
            ${reqs.length ? reqs.map((r) => `
              <tr>
                <td><strong>${escapeHtml(r.reference)}</strong><div class="text-subtle text-sm">${escapeHtml(formatDate(r.createdAt))}</div></td>
                <td>${escapeHtml(r.customerName)}<div class="text-subtle text-sm">${escapeHtml(r.email)}</div></td>
                <td>${escapeHtml(r.speakerName)}</td>
                <td>${escapeHtml(r.eventName)}<div class="text-subtle text-sm">${escapeHtml(formatDate(r.eventDate))} • ${escapeHtml(r.eventLocation)}</div></td>
                <td>${statusBadge(r.status)}</td>
                <td>
                  ${isSuper ? `
                    <select class="select" style="min-width:140px;font-size:0.8rem" data-assign-req="${escapeHtml(r.id)}">
                      <option value="">Unassigned</option>
                      ${subAdmins.map((sa) => `<option value="${escapeHtml(sa.id)}" ${r.assignedAdminId === sa.id ? 'selected' : ''}>${escapeHtml(sa.fullName)}</option>`).join('')}
                    </select>` : escapeHtml(r.assignedAdminName || '—')}
                </td>
                <td>
                  <div class="admin-table-actions">
                    ${r.linkedQuotation
                      ? `<a href="/quotations/${encodeURIComponent(r.linkedQuotation.id)}" class="btn btn-secondary btn-sm" data-link>${escapeHtml(r.linkedQuotation.quotationNumber)}</a>`
                      : `<button type="button" class="btn btn-primary btn-sm" data-create-qt="${escapeHtml(r.id)}">Create Quotation</button>`}
                  </div>
                </td>
              </tr>`).join('') : `<tr><td colspan="7" class="text-center text-subtle">No quotation requests yet.</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('[data-assign-req]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        await api.patch(`/api/quotation-requests/${encodeURIComponent(sel.dataset.assignReq)}`, { assignedAdminId: sel.value || null });
        showToast('Assignment updated.', 'success');
      });
    });
    el.querySelectorAll('[data-create-qt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = reqs.find((x) => x.id === btn.dataset.createQt);
        openQuotationFormModal(r, null, () => renderQuotationRequestsTab(el));
      });
    });
  }

  function openQuotationFormModal(reqRow, existingQt, onDone) {
    openModal({
      title: existingQt ? `Edit Draft ${existingQt.quotationNumber}` : `Create Quotation${reqRow ? ` for ${reqRow.reference}` : ''}`,
      wide: true,
      bodyHtml: `
        <form id="qt-form">
          <div class="form-row">
            <div class="field"><label>Event Name *</label><input id="qf-event" class="input" required value="${escapeHtml(existingQt?.eventName || reqRow?.eventName || '')}" /></div>
            <div class="field"><label>Event Date</label><input id="qf-date" type="date" class="input" value="${escapeHtml(existingQt?.eventDate || reqRow?.eventDate || '')}" /></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Speaker Fee (INR) *</label><input id="qf-fee" type="number" min="0" step="any" class="input" required value="${escapeHtml(existingQt?.speakerFee ?? 100000)}" /></div>
            <div class="field"><label>Travel Charges (INR)</label><input id="qf-travel" type="number" min="0" step="any" class="input" value="${escapeHtml(existingQt?.travelCharges ?? 0)}" /></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Accommodation Charges (INR)</label><input id="qf-acc" type="number" min="0" step="any" class="input" value="${escapeHtml(existingQt?.accommodationCharges ?? 0)}" /></div>
            <div class="field"><label>Other Charges (INR)</label><input id="qf-other" type="number" min="0" step="any" class="input" value="${escapeHtml(existingQt?.otherCharges ?? 0)}" /></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Tax / GST (%)</label><input id="qf-tax" type="number" min="0" max="100" step="any" class="input" value="${escapeHtml(existingQt?.taxPercent ?? 18)}" /></div>
            <div class="field"><label>Valid Until</label><input id="qf-val" type="date" class="input" value="${escapeHtml(existingQt?.validityDate || new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10))}" /></div>
          </div>
          <div class="field"><label>Terms &amp; Conditions</label><textarea id="qf-terms" class="textarea" rows="3">${escapeHtml(existingQt?.terms || 'Payment coordinated manually via Customer Care after acceptance. Final confirmation issued upon manual payment verification.')}</textarea></div>
          <div class="field"><label>Additional Instructions</label><textarea id="qf-instr" class="textarea" rows="2">${escapeHtml(existingQt?.additionalInstructions || '')}</textarea></div>
          <div class="alert alert-info text-sm mb-2" id="qf-preview">Final Amount: Calculating…</div>
          <button type="submit" class="btn btn-primary" id="qf-submit">${existingQt ? 'Update Draft' : 'Save Draft Quotation'}</button>
        </form>
      `,
      onMount: (_r, close) => {
        const round2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
        const calc = () => {
          const fee = Number(document.getElementById('qf-fee').value || 0);
          const travel = Number(document.getElementById('qf-travel').value || 0);
          const acc = Number(document.getElementById('qf-acc').value || 0);
          const other = Number(document.getElementById('qf-other').value || 0);
          const taxPct = Number(document.getElementById('qf-tax').value || 0);
          const sub = round2(fee + travel + acc + other);
          const tx = round2(sub * (taxPct / 100));
          const total = round2(sub + tx);
          document.getElementById('qf-preview').innerHTML = `Subtotal: <strong>${formatCurrency(sub)}</strong> • Tax (${taxPct}%): <strong>${formatCurrency(tx)}</strong> • Final Amount: <strong>${formatCurrency(total)}</strong> (private until sent)`;
        };
        ['qf-fee', 'qf-travel', 'qf-acc', 'qf-other', 'qf-tax'].forEach((id) => document.getElementById(id).addEventListener('input', calc));
        calc();

        document.getElementById('qt-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = document.getElementById('qf-submit');
          btn.disabled = true;
          try {
            const payload = {
              quotationRequestId: reqRow?.id || undefined,
              eventName: document.getElementById('qf-event').value.trim(),
              eventDate: document.getElementById('qf-date').value,
              speakerFee: Number(document.getElementById('qf-fee').value || 0),
              travelCharges: Number(document.getElementById('qf-travel').value || 0),
              accommodationCharges: Number(document.getElementById('qf-acc').value || 0),
              otherCharges: Number(document.getElementById('qf-other').value || 0),
              taxPercent: Number(document.getElementById('qf-tax').value || 0),
              validityDate: document.getElementById('qf-val').value,
              terms: document.getElementById('qf-terms').value.trim(),
              additionalInstructions: document.getElementById('qf-instr').value.trim(),
            };
            if (existingQt) await api.patch(`/api/quotations/${encodeURIComponent(existingQt.id)}`, payload);
            else await api.post('/api/quotations', payload);
            showToast(existingQt ? 'Draft updated.' : 'Draft quotation created.', 'success');
            close();
            if (onDone) await onDone();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        });
      },
    });
  }

  // ── 5. Quotations
  async function renderQuotationsTab(el) {
    const res = await api.get('/api/quotations');
    const qts = res.quotations || [];
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Quotations (${qts.length})</h2>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Quotation #</th><th>Customer</th><th>Speaker / Event</th><th>Total</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${qts.length ? qts.map((q) => `
              <tr>
                <td><strong>${escapeHtml(q.quotationNumber)}</strong><div class="text-subtle text-sm">Valid ${escapeHtml(formatDate(q.validityDate))}</div></td>
                <td>${escapeHtml(q.customerName)}<div class="text-subtle text-sm">${escapeHtml(q.customerEmail)}</div></td>
                <td><strong>${escapeHtml(q.speakerName)}</strong><div class="text-subtle text-sm">${escapeHtml(q.eventName)}</div></td>
                <td><strong>${formatCurrency(q.finalAmount, q.currency)}</strong></td>
                <td>${statusBadge(q.status)}</td>
                <td>
                  <div class="admin-table-actions">
                    <a href="/quotations/${encodeURIComponent(q.id)}" class="btn btn-ghost btn-sm" data-link>Preview</a>
                    <a href="/api/quotations/${encodeURIComponent(q.id)}/pdf" class="btn btn-ghost btn-sm" target="_blank" rel="noopener">PDF</a>
                    ${q.status === 'Draft' ? `<button type="button" class="btn btn-secondary btn-sm" data-qt-edit="${escapeHtml(q.id)}">Edit</button>` : ''}
                    ${['Draft', 'Sent', 'Viewed'].includes(q.status) ? `<button type="button" class="btn btn-primary btn-sm" data-qt-send="${escapeHtml(q.id)}">${q.status === 'Draft' ? 'Send' : 'Resend'}</button>` : ''}
                    ${!['Cancelled', 'Accepted', 'Rejected'].includes(q.status) ? `<button type="button" class="btn btn-danger btn-sm" data-qt-cancel="${escapeHtml(q.id)}">Cancel</button>` : ''}
                  </div>
                </td>
              </tr>`).join('') : `<tr><td colspan="6" class="text-center text-subtle">No quotations drafted yet. Open Quotation Requests to create one.</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('[data-qt-edit]').forEach((b) => {
      b.addEventListener('click', () => openQuotationFormModal(null, qts.find((x) => x.id === b.dataset.qtEdit), () => renderQuotationsTab(el)));
    });
    el.querySelectorAll('[data-qt-send]').forEach((b) => {
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          await api.post(`/api/quotations/${encodeURIComponent(b.dataset.qtSend)}/send`, {});
          showToast('Quotation emailed to customer.', 'success');
          await renderQuotationsTab(el);
        } catch (err) { showToast(err.message, 'error'); b.disabled = false; }
      });
    });
    el.querySelectorAll('[data-qt-cancel]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api.post(`/api/quotations/${encodeURIComponent(b.dataset.qtCancel)}/cancel`, { reason: 'Cancelled by administrator.' });
        showToast('Quotation cancelled.', 'info');
        await renderQuotationsTab(el);
      });
    });
  }

  // ── 6. Bookings
  async function renderBookingsTab(el) {
    const res = await api.get('/api/bookings?limit=100');
    const bookings = res.bookings || [];
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Bookings (${bookings.length})</h2>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Booking</th><th>Customer</th><th>Speaker</th><th>Amount</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${bookings.length ? bookings.map((b) => `
              <tr>
                <td><strong>${escapeHtml(b.reference)}</strong><div class="text-subtle text-sm">${escapeHtml(b.eventName)} • ${escapeHtml(formatDate(b.eventDate))}</div></td>
                <td>${escapeHtml(b.customer?.fullName || b.contactName || '')}</td>
                <td>${escapeHtml(b.selectedSpeaker?.displayName || b.preferredSpeaker?.displayName || 'TBD')}</td>
                <td>${b.finalAmount ? formatCurrency(b.finalAmount, b.currency) : '—'}</td>
                <td>${statusBadge(b.status)}</td>
                <td>
                  <div class="admin-table-actions">
                    ${b.status === 'PAYMENT_VERIFIED' ? `<button type="button" class="btn btn-primary btn-sm" data-bk-confirm="${escapeHtml(b.id)}">Confirm</button>` : ''}
                    ${b.status === 'BOOKING_CONFIRMED' ? `<button type="button" class="btn btn-secondary btn-sm" data-bk-status="${escapeHtml(b.id)}" data-st="BOOKING_COMPLETED">Complete</button>` : ''}
                    ${!['BOOKING_CANCELLED', 'REFUNDED', 'REJECTED'].includes(b.status) ? `<button type="button" class="btn btn-danger btn-sm" data-bk-status="${escapeHtml(b.id)}" data-st="BOOKING_CANCELLED">Cancel</button>` : ''}
                  </div>
                </td>
              </tr>`).join('') : `<tr><td colspan="6" class="text-center text-subtle">No bookings found.</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('[data-bk-confirm]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api.post(`/api/bookings/${encodeURIComponent(b.dataset.bkConfirm)}/confirm`, {});
          showToast('Booking confirmed & confirmation email logged.', 'success');
          await renderBookingsTab(el);
        } catch (err) { showToast(err.message, 'error'); }
      });
    });
    el.querySelectorAll('[data-bk-status]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api.patch(`/api/bookings/${encodeURIComponent(b.dataset.bkStatus)}/status`, { status: b.dataset.st });
          showToast(`Booking updated to ${b.dataset.st}.`, 'success');
          await renderBookingsTab(el);
        } catch (err) { showToast(err.message, 'error'); }
      });
    });
  }

  // ── 7. Manual Payment Verification
  async function renderPaymentsTab(el) {
    const res = await api.get('/api/payments');
    const payments = res.payments || [];
    const instrs = res.instructionRequests || [];
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Manual Payment Verification (${payments.length})</h2>
      <div class="card table-wrap mb-2">
        <table class="data-table">
          <thead><tr><th>Invoice / Booking</th><th>Customer</th><th>Expected / Received</th><th>Reference &amp; Proof</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${payments.length ? payments.map((p) => `
              <tr>
                <td><strong>${escapeHtml(p.invoiceNumber || p.bookingReference)}</strong><div class="text-subtle text-sm">${escapeHtml(p.bookingReference)} • ${escapeHtml(p.eventName)}</div></td>
                <td>${escapeHtml(p.customerName)}<div class="text-subtle text-sm">${escapeHtml(p.customerEmail)}</div></td>
                <td><strong>${formatCurrency(p.amount, p.currency)}</strong><div class="text-subtle text-sm">Recv: ${p.amountReceived !== null ? formatCurrency(p.amountReceived, p.currency) : '—'}</div></td>
                <td>
                  <div>${p.transactionReference ? `<code>${escapeHtml(p.transactionReference)}</code>` : '<span class="text-subtle text-sm">No ref yet</span>'}</div>
                  <div class="flex-gap mt-1" style="flex-wrap:wrap">
                    ${(p.attachments || []).map((a) => `<a href="/api/payments/attachments/${encodeURIComponent(a.id)}" target="_blank" rel="noopener" class="proof-pill">📎 ${escapeHtml(a.fileName)}</a>`).join('')}
                  </div>
                </td>
                <td>${statusBadge(p.status)}${p.verifiedByName ? `<div class="text-subtle" style="font-size:0.72rem">By ${escapeHtml(p.verifiedByName)}</div>` : ''}</td>
                <td><button type="button" class="btn btn-primary btn-sm" data-verify-pay="${escapeHtml(p.id)}">Update / Verify</button></td>
              </tr>`).join('') : `<tr><td colspan="6" class="text-center text-subtle">No payment records yet.</td></tr>`}
          </tbody>
        </table>
      </div>
      ${instrs.length ? `
        <div class="card table-wrap">
          <h3 style="margin:0 0 0.6rem">Payment Instruction Requests Sent</h3>
          <table class="data-table">
            <thead><tr><th>Booking</th><th>Customer</th><th>Quotation</th><th>Amount</th><th>Sent</th></tr></thead>
            <tbody>${instrs.map((i) => `<tr><td>${escapeHtml(i.bookingReference)}</td><td>${escapeHtml(i.customerName)}</td><td>${escapeHtml(i.quotationNumber || '—')}</td><td>${formatCurrency(i.amountPayable)}</td><td>${escapeHtml(formatDate(i.sentAt || i.createdAt))}</td></tr>`).join('')}</tbody>
          </table>
        </div>` : ''}
    `;

    el.querySelectorAll('[data-verify-pay]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = payments.find((x) => x.id === b.dataset.verifyPay);
        openModal({
          title: `Manual Payment Verification — ${p.invoiceNumber || p.bookingReference}`,
          bodyHtml: `
            <form id="vp-form">
              <div class="form-row">
                <div class="field"><label>Verification Status *</label>
                  <select id="vp-status" class="select">
                    <option value="PENDING" ${p.status === 'PENDING' ? 'selected' : ''}>Pending</option>
                    <option value="UNDER_VERIFICATION" ${p.status === 'UNDER_VERIFICATION' ? 'selected' : ''}>Under Verification</option>
                    <option value="CAPTURED" ${p.status === 'CAPTURED' ? 'selected' : ''}>Successfully Paid (Verified)</option>
                    <option value="PARTIALLY_PAID" ${p.status === 'PARTIALLY_PAID' ? 'selected' : ''}>Partially Paid</option>
                    <option value="FAILED" ${p.status === 'FAILED' ? 'selected' : ''}>Failed</option>
                    <option value="DISPUTED" ${p.status === 'DISPUTED' ? 'selected' : ''}>Disputed</option>
                    <option value="PROOF_REQUESTED" ${p.status === 'PROOF_REQUESTED' ? 'selected' : ''}>Request Additional Proof</option>
                  </select>
                </div>
                <div class="field"><label>Amount Received (INR)</label><input id="vp-amt" type="number" min="0" step="any" class="input" value="${escapeHtml(p.amountReceived ?? p.amount)}" /></div>
              </div>
              <div class="form-row">
                <div class="field"><label>Method</label><input id="vp-method" class="input" value="${escapeHtml(p.method || 'NEFT_RTGS_IMPS')}" /></div>
                <div class="field"><label>Transaction Reference</label><input id="vp-ref" class="input" value="${escapeHtml(p.transactionReference || '')}" /></div>
              </div>
              <div class="field"><label>Payment Date</label><input id="vp-date" type="date" class="input" value="${escapeHtml(p.paymentDate || new Date().toISOString().slice(0, 10))}" /></div>
              <div class="field"><label>Admin Verification Remarks</label><textarea id="vp-rem" class="textarea" rows="2">${escapeHtml(p.adminRemarks || '')}</textarea></div>
              <label class="checkbox-line mb-2"><input type="checkbox" id="vp-conf" checked /><span>Also mark linked booking as Confirmed when setting Successfully Paid</span></label>
              <button type="submit" class="btn btn-primary" id="vp-save">Save Verification Status</button>
            </form>
            ${(p.verificationHistory || []).length ? `<div class="mt-2"><strong class="text-sm">Immutable Verification History</strong>${p.verificationHistory.map((h) => `<div class="text-sm text-subtle" style="padding:0.35rem 0;border-bottom:1px solid var(--border)"><strong>${escapeHtml(h.toStatus)}</strong> • ${escapeHtml(h.remarks || '')} (${escapeHtml(h.actorName || '')}, ${escapeHtml(formatDate(h.createdAt))})</div>`).join('')}</div>` : ''}
          `,
          onMount: (_r, close) => {
            document.getElementById('vp-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              try {
                await api.post(`/api/payments/${encodeURIComponent(p.id)}/verify-status`, {
                  status: document.getElementById('vp-status').value,
                  amountReceived: Number(document.getElementById('vp-amt').value || 0),
                  paymentMethod: document.getElementById('vp-method').value.trim(),
                  transactionReference: document.getElementById('vp-ref').value.trim(),
                  paymentDate: document.getElementById('vp-date').value,
                  remarks: document.getElementById('vp-rem').value.trim(),
                  confirmBooking: document.getElementById('vp-conf').checked,
                });
                showToast('Payment status updated & logged.', 'success');
                close();
                await renderPaymentsTab(el);
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      });
    });
  }

  // ── 8. Refund Management
  async function renderRefundsTab(el) {
    const res = await api.get('/api/refunds');
    const refunds = res.refunds || [];
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Refund Management (${refunds.length})</h2>
      <p class="text-sm text-muted">Original payment records are never deleted or overwritten when a refund is completed.</p>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Booking / Customer</th><th>Original / Requested</th><th>Approved / Ref</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${refunds.length ? refunds.map((r) => `
              <tr>
                <td><strong>${escapeHtml(r.bookingReference)}</strong><div class="text-subtle text-sm">${escapeHtml(r.customerName)}</div></td>
                <td>${formatCurrency(r.paidAmount)}<div class="text-subtle text-sm">Req: ${formatCurrency(r.requestedAmount)}</div></td>
                <td>${r.approvedAmount !== null ? formatCurrency(r.approvedAmount) : '—'}<div class="text-subtle text-sm">${escapeHtml(r.refundTxnRef || '')}</div></td>
                <td>${escapeHtml(r.reason)}</td>
                <td>${statusBadge(r.status)}</td>
                <td><button type="button" class="btn btn-primary btn-sm" data-rf-manage="${escapeHtml(r.id)}">Manage</button></td>
              </tr>`).join('') : `<tr><td colspan="6" class="text-center text-subtle">No refund requests.</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('[data-rf-manage]').forEach((b) => {
      b.addEventListener('click', () => {
        const r = refunds.find((x) => x.id === b.dataset.rfManage);
        openModal({
          title: `Manage Refund — ${r.bookingReference}`,
          bodyHtml: `
            <form id="rfm-form">
              <div class="form-row">
                <div class="field"><label>Status</label>
                  <select id="rfm-status" class="select">
                    ${['REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'PROCESSING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED'].map((st) => `<option value="${st}" ${r.status === st ? 'selected' : ''}>${st.replace(/_/g, ' ')}</option>`).join('')}
                  </select>
                </div>
                <div class="field"><label>Approved Refund Amount (INR)</label><input id="rfm-amt" type="number" min="0" step="any" class="input" value="${escapeHtml(r.approvedAmount ?? r.requestedAmount)}" /></div>
              </div>
              <div class="field"><label>Manual Refund Transaction Reference</label><input id="rfm-ref" class="input" value="${escapeHtml(r.refundTxnRef || '')}" placeholder="Bank UTR / reference once transferred" /></div>
              <div class="field"><label>Internal Notes / Rejection Reason</label><textarea id="rfm-notes" class="textarea" rows="3">${escapeHtml(r.adminNotes || '')}</textarea></div>
              <button type="submit" class="btn btn-primary">Save Refund Update</button>
            </form>
            ${(r.statusHistory || []).length ? `<div class="mt-2"><strong class="text-sm">Status History</strong>${r.statusHistory.map((h) => `<div class="text-sm text-subtle" style="padding:0.3rem 0;border-bottom:1px solid var(--border)"><strong>${escapeHtml(h.toStatus)}</strong> • ${escapeHtml(h.remarks || '')}</div>`).join('')}</div>` : ''}
          `,
          onMount: (_r, close) => {
            document.getElementById('rfm-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              try {
                await api.patch(`/api/refunds/${encodeURIComponent(r.id)}`, {
                  status: document.getElementById('rfm-status').value,
                  approvedAmount: Number(document.getElementById('rfm-amt').value || 0),
                  refundTxnRef: document.getElementById('rfm-ref').value.trim(),
                  adminNotes: document.getElementById('rfm-notes').value.trim(),
                });
                showToast('Refund updated & customer notified.', 'success');
                close();
                await renderRefundsTab(el);
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      });
    });
  }

  // ── 9. Email Notifications & 17 Template Editor
  async function renderEmailsTab(el) {
    const [logsRes, tplRes] = await Promise.all([
      api.get('/api/admin/emails'),
      api.get('/api/admin/email-templates'),
    ]);
    const logs = logsRes.emails || [];
    const tpls = tplRes.templates || [];
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Email Delivery Logs (${logs.length})</h2>
      <div class="card table-wrap mb-2">
        <table class="data-table">
          <thead><tr><th>Template</th><th>Recipient</th><th>Subject</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${logs.length ? logs.map((l) => `
              <tr>
                <td><code>${escapeHtml(l.templateKey)}</code></td>
                <td>${escapeHtml(l.recipientEmail)}</td>
                <td>${escapeHtml(l.subject)}</td>
                <td>${statusBadge(l.status)}</td>
                <td><button type="button" class="btn btn-secondary btn-sm" data-retry-em="${escapeHtml(l.id)}">Retry</button></td>
              </tr>`).join('') : `<tr><td colspan="5" class="text-center text-subtle">No email logs yet.</td></tr>`}
          </tbody>
        </table>
      </div>
      <h3 style="margin:1.25rem 0 0.6rem">Editable Email Templates (${tpls.length})</h3>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Key</th><th>Subject</th><th>Action</th></tr></thead>
          <tbody>
            ${tpls.map((t) => `
              <tr>
                <td><strong>${escapeHtml(t.name)}</strong></td>
                <td><code>${escapeHtml(t.templateKey)}</code></td>
                <td class="text-sm">${escapeHtml(t.subject)}</td>
                <td><button type="button" class="btn btn-ghost btn-sm" data-edit-tpl="${escapeHtml(t.templateKey)}">Edit</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('[data-retry-em]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api.post(`/api/admin/emails/${encodeURIComponent(b.dataset.retryEm)}/retry`, {});
        showToast('Email retry attempted.', 'info');
        await renderEmailsTab(el);
      });
    });
    el.querySelectorAll('[data-edit-tpl]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = tpls.find((x) => x.templateKey === b.dataset.editTpl);
        openModal({
          title: `Edit Template — ${t.name}`,
          wide: true,
          bodyHtml: `
            <form id="tpl-form">
              <div class="field"><label>Subject</label><input id="tp-sub" class="input" required value="${escapeHtml(t.subject)}" /></div>
              <div class="field"><label>Body Text (keep {{variables}} intact)</label><textarea id="tp-body" class="textarea" rows="8" required>${escapeHtml(t.bodyText)}</textarea></div>
              <button type="submit" class="btn btn-primary">Save Template</button>
            </form>
          `,
          onMount: (_r, close) => {
            document.getElementById('tpl-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              await api.put(`/api/admin/email-templates/${encodeURIComponent(t.templateKey)}`, {
                subject: document.getElementById('tp-sub').value,
                bodyText: document.getElementById('tp-body').value,
              });
              showToast('Template saved.', 'success');
              close();
              await renderEmailsTab(el);
            });
          },
        });
      });
    });
  }

  // ── 10. Sub-Admin Management (Super Admin ONLY!)
  async function renderSubAdminsTab(el) {
    const res = await api.get('/api/admin/sub-admins');
    const subs = res.subAdmins || [];
    const defs = res.permissionDefinitions || [];
    el.innerHTML = `
      <div class="flex-between mb-2" style="flex-wrap:wrap;gap:0.75rem">
        <div>
          <h2 style="margin:0">Sub-Admin Management (${subs.length})</h2>
          <p class="text-sm text-muted" style="margin:0">Configure individual credentials and granular module permissions. Sub-admins cannot promote themselves or alter the Super Admin account.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="sa-add-btn">+ Add Sub-Admin</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:0.9rem">
        ${subs.map((sa) => `
          <div class="card">
            <div class="flex-between" style="flex-wrap:wrap;gap:0.75rem">
              <div>
                <strong>${escapeHtml(sa.fullName)}</strong> ${statusBadge(sa.userStatus)}
                <div class="text-sm text-muted">${escapeHtml(sa.email)} • ${escapeHtml(sa.jobTitle || '')}</div>
                <div class="chip-row mt-1">
                  ${(sa.permissions || []).map((k) => `<span class="badge badge-accent">${escapeHtml(k)}</span>`).join('') || '<span class="text-subtle text-sm">No modules granted</span>'}
                </div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-sa-edit="${escapeHtml(sa.id)}">Edit Name, Login &amp; Permissions</button>
            </div>
          </div>`).join('')}
      </div>
    `;

    const openSubModal = (sa = null) => {
      openModal({
        title: sa ? `Edit Sub-Admin — ${sa.fullName}` : 'Create Sub-Admin Account',
        wide: true,
        bodyHtml: `
          <form id="sa-form">
            <div class="form-row">
              <div class="field"><label>Full Name *</label><input id="sam-name" class="input" required value="${escapeHtml(sa?.fullName || '')}" /></div>
              <div class="field"><label>Email Login *</label><input id="sam-email" type="email" class="input" required value="${escapeHtml(sa?.email || '')}" /></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Role / Title</label><input id="sam-title" class="input" value="${escapeHtml(sa?.jobTitle || 'Sub-Admin Coordinator')}" /></div>
              <div class="field"><label>${sa ? 'New Password (leave blank to keep current)' : 'Initial Password (min 8 chars) *'}</label><input id="sam-pw" type="password" class="input" ${sa ? '' : 'required minlength="8"'} /></div>
            </div>
            ${sa ? `<div class="field"><label>Account Status</label><select id="sam-status" class="select"><option value="ACTIVE" ${sa.userStatus === 'ACTIVE' ? 'selected' : ''}>Active</option><option value="INACTIVE" ${sa.userStatus !== 'ACTIVE' ? 'selected' : ''}>Deactivated</option></select></div>` : ''}
            <div class="field">
              <label>Assigned Module Permissions</label>
              <div class="perm-grid">
                ${defs.map((p) => `
                  <label class="checkbox-card" style="padding:0.6rem">
                    <input type="checkbox" class="sam-perm" value="${escapeHtml(p.key)}" ${(sa?.permissions || []).includes(p.key) ? 'checked' : ''} />
                    <span><strong style="display:block;font-size:0.84rem">${escapeHtml(p.name)}</strong><span class="text-subtle" style="font-size:0.74rem">${escapeHtml(p.description)}</span></span>
                  </label>`).join('')}
              </div>
            </div>
            <button type="submit" class="btn btn-primary">${sa ? 'Save Changes' : 'Create Sub-Admin'}</button>
          </form>
        `,
        onMount: (_r, close) => {
          document.getElementById('sa-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              const selectedPerms = [...document.querySelectorAll('.sam-perm:checked')].map((x) => x.value);
              const payload = {
                fullName: document.getElementById('sam-name').value.trim(),
                email: document.getElementById('sam-email').value.trim(),
                jobTitle: document.getElementById('sam-title').value.trim(),
                permissions: selectedPerms,
              };
              const pw = document.getElementById('sam-pw').value;
              if (pw) payload.password = pw;
              if (sa) {
                payload.userStatus = document.getElementById('sam-status').value;
                await api.patch(`/api/admin/sub-admins/${encodeURIComponent(sa.id)}`, payload);
              } else {
                await api.post('/api/admin/sub-admins', payload);
              }
              showToast('Sub-admin saved.', 'success');
              close();
              await renderSubAdminsTab(el);
            } catch (err) { showToast(err.message, 'error'); }
          });
        },
      });
    };

    document.getElementById('sa-add-btn').addEventListener('click', () => openSubModal(null));
    el.querySelectorAll('[data-sa-edit]').forEach((b) => {
      b.addEventListener('click', () => openSubModal(subs.find((x) => x.id === b.dataset.saEdit)));
    });
  }

  // ── 11. Activity Logs & CSV Operational Reports
  async function renderActivityTab(el) {
    const res = await api.get('/api/dashboard/audit-logs');
    const logs = res.logs || [];
    el.innerHTML = `
      <div class="flex-between mb-2" style="flex-wrap:wrap;gap:0.75rem">
        <h2 style="margin:0">Activity Logs &amp; CSV Reports</h2>
        <div class="flex-gap" style="flex-wrap:wrap">
          ${['speakers', 'quotation-requests', 'quotations', 'bookings', 'payments', 'refunds'].map((t) => `<a href="/api/admin/reports/export?type=${t}" class="btn btn-secondary btn-sm">Export ${t} CSV</a>`).join('')}
        </div>
      </div>
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Resource</th><th>Details</th></tr></thead>
          <tbody>
            ${logs.map((l) => `
              <tr>
                <td class="text-sm">${escapeHtml(formatDate(l.createdAt))}</td>
                <td><strong>${escapeHtml(l.actorName)}</strong><div class="text-subtle" style="font-size:0.74rem">${escapeHtml(l.actorRole || '')}</div></td>
                <td><code>${escapeHtml(l.action)}</code></td>
                <td class="text-sm">${escapeHtml(l.resource)} <span class="text-subtle">${escapeHtml((l.resourceId || '').slice(0, 12))}</span></td>
                <td class="text-subtle" style="font-size:0.76rem;max-width:260px;overflow:hidden;text-overflow:ellipsis">${escapeHtml(l.after ? JSON.stringify(l.after).slice(0, 120) : '')}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // ── 12. Settings (Customer-Care Details & Payment Instructions — Super Admin ONLY!)
  async function renderSettingsTab(el) {
    const res = await api.get('/api/admin/settings');
    const map = {};
    (res.settings || []).forEach((s) => { map[s.key] = s.value; });
    el.innerHTML = `
      <h2 style="margin:0 0 0.75rem">Platform &amp; Customer-Care Settings</h2>
      <form id="set-form" class="card" style="max-width:740px">
        <div class="form-row">
          <div class="field"><label>Organization Name</label><input id="st-org" class="input" value="${escapeHtml(map.organization_name || 'Speaker Booker')}" /></div>
          <div class="field"><label>Office City</label><input id="st-city" class="input" value="${escapeHtml(map.office_city || 'New Delhi, India')}" /></div>
        </div>
        <div class="form-row">
          <div class="field"><label>Customer-Care Email</label><input id="st-email" type="email" class="input" value="${escapeHtml(map.customer_care_email || 'support@speakerbooker.in')}" /></div>
          <div class="field"><label>Customer-Care Phone</label><input id="st-phone" class="input" value="${escapeHtml(map.customer_care_phone || '+91 98200 10001')}" /></div>
        </div>
        <div class="form-row">
          <div class="field"><label>Support Hours</label><input id="st-hours" class="input" value="${escapeHtml(map.support_hours || 'Mon–Sat, 9:30 AM – 6:30 PM IST')}" /></div>
          <div class="field"><label>Default GST / Tax (%)</label><input id="st-tax" type="number" min="0" max="100" step="any" class="input" value="${escapeHtml(map.default_tax_percent ?? 18)}" /></div>
        </div>
        <div class="field"><label>Accepted Manual Payment Methods</label><input id="st-methods" class="input" value="${escapeHtml(map.accepted_payment_methods || '')}" /></div>
        <div class="field"><label>Payment Instructions (emailed after quotation acceptance)</label><textarea id="st-instr" class="textarea" rows="4">${escapeHtml(map.payment_instructions || '')}</textarea></div>
        <button type="submit" class="btn btn-primary">Save Settings</button>
      </form>
    `;
    document.getElementById('set-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.put('/api/admin/settings', {
          settings: {
            organization_name: document.getElementById('st-org').value.trim(),
            office_city: document.getElementById('st-city').value.trim(),
            customer_care_email: document.getElementById('st-email').value.trim(),
            customer_care_phone: document.getElementById('st-phone').value.trim(),
            support_hours: document.getElementById('st-hours').value.trim(),
            default_tax_percent: Number(document.getElementById('st-tax').value || 0),
            accepted_payment_methods: document.getElementById('st-methods').value.trim(),
            payment_instructions: document.getElementById('st-instr').value.trim(),
          },
        });
        showToast('Settings updated.', 'success');
      } catch (err) { showToast(err.message, 'error'); }
    });
  }

  await paintShell();
}
