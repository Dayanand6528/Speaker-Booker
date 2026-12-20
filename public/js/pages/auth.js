import { api } from '../api.js';
import { escapeHtml, icons, openModal, showToast } from '../ui.js';
import { isValidEmailClient, mountPhoneInput } from '../phone.js';
import { renderIndianStateOptions } from '../india.js';

function passwordStrengthLabel(pw = '') {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score += 1;
  const labels = ['Too weak', 'Weak', 'Fair', 'Strong', 'Very strong'];
  const colors = ['var(--danger)', 'var(--danger)', 'var(--warning)', 'var(--success)', 'var(--success)'];
  return { score, pct: (score / 4) * 100, label: pw ? labels[score] : '', color: colors[score] };
}

function wirePasswordToggle(btnId, inputId) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  btn.innerHTML = icons.eye;
  btn.addEventListener('click', () => {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    const isPw = inp.type === 'password';
    inp.type = isPw ? 'text' : 'password';
    btn.innerHTML = isPw ? icons.eyeOff : icons.eye;
    btn.setAttribute('aria-label', isPw ? 'Hide password' : 'Show password');
  });
}

function oauthButtonsHtml() {
  return `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.65rem;margin-top:0.85rem">
      <button type="button" class="oauth-btn" data-oauth="google">
        ${icons.google}
        <span>Google</span>
      </button>
      <button type="button" class="oauth-btn" data-oauth="github">
        ${icons.github}
        <span>GitHub</span>
      </button>
    </div>
  `;
}

function wireOAuthButtons(container) {
  container.querySelectorAll('[data-oauth]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const provider = btn.dataset.oauth;
      try {
        const providers = await api.get('/api/auth/providers');
        const isEnabled = provider === 'github'
          ? Boolean(providers.githubOAuth || providers.githubDirectOAuth || providers.supabaseConfigured)
          : Boolean(providers.googleOAuth || providers.supabaseConfigured);
        if (!isEnabled) {
          showToast(`${provider === 'google' ? 'Google' : 'GitHub'} sign-in is not configured yet in .env.`, 'info');
          return;
        }
        window.location.href = `/api/auth/oauth/${provider}`;
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function brandPanelHtml(mode) {
  return `
    <div class="auth-brand-side">
      <div>
        <span class="badge badge-light">${mode === 'login' ? 'Curated Keynote Bureau' : 'Join Speaker Booker'}</span>
        <h2>${mode === 'login' ? 'Sign in to book verified experts.' : 'Sign up for Speaker Booker.'}</h2>
        <p style="font-size:0.9rem;opacity:0.86;margin:0">
          Every booking passes through our Admin curator to verify real speaker availability, session terms, and transparent pricing.
        </p>
      </div>
      <div class="auth-brand-list">
        <div>${icons.check} <strong>Verified speakers</strong> — private contacts protected</div>
        <div>${icons.check} <strong>Admin-reviewed requests</strong> — no blind auto-booking</div>
        <div>${icons.check} <strong>Server-verified payments</strong> &amp; printable GST invoices</div>
        <div>${icons.check} <strong>TOTP MFA &amp; OTP protection</strong> — DPDP Act 2023 ready</div>
      </div>
      <div style="font-size:0.78rem;opacity:0.68">
        Independent bureau — not affiliated with TED or TEDx.
      </div>
    </div>
  `;
}

function safeNextPath(query) {
  const next = query?.get('next') || '';
  if (next.startsWith('/') && !next.startsWith('//')) return next;
  return null;
}

function authTabBarHtml(activeTab) {
  return `
    <div class="segmented mb-2" id="auth-main-tabs" role="tablist" aria-label="Authentication mode" style="width:100%">
      <button type="button" role="tab" aria-selected="${activeTab === 'login'}" data-auth-tab="login" class="${activeTab === 'login' ? 'active' : ''}" style="flex:1">Sign In</button>
      <button type="button" role="tab" aria-selected="${activeTab === 'register'}" data-auth-tab="register" class="${activeTab === 'register' ? 'active' : ''}" style="flex:1">Sign Up</button>
    </div>
  `;
}

export function renderLogin(container, ctx) {
  return renderAuthPage(container, ctx, 'login');
}

export function renderRegister(container, ctx) {
  return renderAuthPage(container, ctx, 'register');
}

async function renderAuthPage(container, ctx, initialTab = 'login') {
  const { query, onAuthChange, navigate } = ctx;
  const nextPath = safeNextPath(query);
  let activeTab = initialTab;
  let accountType = query?.get('mode') === 'speaker' ? 'speaker' : 'customer';
  let uploadedAvatarUrl = '';
  let categories = [];

  const syncUrl = () => {
    const base = activeTab === 'login' ? '/auth/login' : '/auth/register';
    const params = new URLSearchParams();
    if (nextPath) params.set('next', nextPath);
    if (activeTab === 'register' && accountType === 'speaker') params.set('mode', 'speaker');
    const qs = params.toString();
    window.history.replaceState({}, '', qs ? `${base}?${qs}` : base);
  };

  const wireMainTabs = () => {
    container.querySelector('#auth-main-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-auth-tab]');
      if (!btn || btn.dataset.authTab === activeTab) return;
      activeTab = btn.dataset.authTab;
      syncUrl();
      paint();
    });
    container.querySelectorAll('[data-switch-auth]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.switchAuth;
        if (!target || target === activeTab) return;
        activeTab = target;
        syncUrl();
        paint();
      });
    });
  };

  const ensureCategories = async () => {
    if (categories.length) return;
    try {
      const catRes = await api.get('/api/speakers/categories');
      categories = catRes.categories || [];
    } catch {
      categories = [];
    }
  };

  const paintLogin = (autoOpenReset = false) => {
    let mfaStep = false;

    container.innerHTML = `
      <div class="container reveal">
        <div class="auth-split">
          ${brandPanelHtml('login')}
          <div class="auth-form-side">
            ${authTabBarHtml('login')}
            <h1 style="font-family:var(--font-display);margin:0 0 0.25rem;font-size:1.9rem">Welcome back</h1>
            <p class="text-muted text-sm" style="margin:0 0 1.25rem">
              ${nextPath ? 'Please sign in to continue your booking request.' : 'Enter your credentials to access your account.'}
            </p>
            <div id="login-error"></div>
            <form id="login-form">
              <div class="field">
                <label for="login-email">Email Address</label>
                <input id="login-email" type="email" class="input" autocomplete="email" required placeholder="you@organization.com" />
              </div>
              <div class="field">
                <div class="flex-between">
                  <label for="login-password" style="margin:0">Password</label>
                  <button type="button" class="btn-link" id="forgot-pw-btn">Forgot password?</button>
                </div>
                <div class="pw-wrap mt-1">
                  <input id="login-password" type="password" class="input" autocomplete="current-password" required placeholder="Enter your password" />
                  <button type="button" class="pw-eye-btn" id="login-pw-toggle" aria-label="Show password"></button>
                </div>
              </div>
              <div class="field hidden" id="mfa-field">
                <label for="login-mfa">6-Digit Authenticator Code (MFA)</label>
                <input id="login-mfa" type="text" inputmode="numeric" maxlength="6" class="input" placeholder="123456" />
              </div>
              <button type="submit" class="btn btn-primary" style="width:100%" id="login-btn">Sign In</button>
            </form>

            <div style="display:flex;align-items:center;gap:0.75rem;margin-top:1.15rem">
              <hr style="flex:1;border:none;border-top:1px solid var(--border)" />
              <span style="font-size:0.74rem;color:var(--text-subtle);font-weight:600;text-transform:uppercase">Or continue with</span>
              <hr style="flex:1;border:none;border-top:1px solid var(--border)" />
            </div>
            ${oauthButtonsHtml()}

            <div class="flex-between mt-2 text-sm text-muted">
              <button type="button" class="btn-link" id="otp-verify-btn">Verify email via OTP</button>
              <span>New here? <button type="button" class="btn-link" data-switch-auth="register">Sign Up</button></span>
            </div>

            <div class="demo-box">
              <p>Quick-fill local development demo accounts:</p>
              <div class="flex-gap">
                <button type="button" class="btn btn-secondary btn-sm" data-demo="admin@speakerbooker.com|Admin@123">Admin</button>
                <button type="button" class="btn btn-secondary btn-sm" data-demo="customer@techcorp.com|Customer@123">Customer</button>
                <button type="button" class="btn btn-secondary btn-sm" data-demo="ananya@speakerbooker.com|Speaker@123">Speaker</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    wireMainTabs();
    wirePasswordToggle('login-pw-toggle', 'login-password');
    wireOAuthButtons(container);

    const oauthErr = query?.get('oauth_error');
    if (oauthErr) {
      document.getElementById('login-error').innerHTML = `<div class="alert alert-danger">${escapeHtml(oauthErr)}</div>`;
    }

    container.querySelectorAll('[data-demo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [email, pass] = btn.dataset.demo.split('|');
        document.getElementById('login-email').value = email;
        document.getElementById('login-password').value = pass;
      });
    });

    const openForgotPasswordModal = ({ email: preEmail = '', token: preToken = '' } = {}) => {
    openModal({
      title: 'Forgot & Reset Password',
      bodyHtml: `
        <form id="fp-req-form" class="modal-section">
          <p class="text-sm text-muted" style="margin-top:0">Enter your email to receive a single-use password reset link &amp; token via email (valid 30 min).</p>
          <div class="flex-gap">
            <input id="fp-email" type="email" class="input" required placeholder="you@organization.com" value="${escapeHtml(preEmail)}" style="flex:1" />
            <button type="submit" class="btn btn-primary btn-sm" id="fp-req-btn">Send Reset Link</button>
          </div>
          <div id="fp-out" class="mt-1"></div>
        </form>
        <form id="fp-reset-form" class="modal-section">
          <h4 style="margin:0 0 0.5rem">Set a New Password</h4>
          <div class="field"><label>Reset Token</label><input id="fp-token" class="input" required value="${escapeHtml(preToken)}" placeholder="Paste token from email" /></div>
          <div class="field"><label>New Password (min 8 chars, upper, lower &amp; digit)</label><input id="fp-newpw" type="password" minlength="8" class="input" required /></div>
          <button type="submit" class="btn btn-success btn-sm" style="width:100%">Update Password</button>
        </form>
      `,
      onMount: (_root, close) => {
        if (preToken) {
          document.getElementById('fp-newpw')?.focus();
        }
        document.getElementById('fp-req-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const btn = document.getElementById('fp-req-btn');
          const out = document.getElementById('fp-out');
          const email = document.getElementById('fp-email').value.trim();
          btn.disabled = true;
          btn.textContent = 'Sending…';
          try {
            const res = await api.post('/api/auth/forgot-password', { email });
            out.innerHTML = `<div class="alert alert-info text-sm">${escapeHtml(res.message)}${res.sandboxResetToken ? `<br/><strong>Dev token:</strong> <code>${escapeHtml(res.sandboxResetToken)}</code>` : ''}</div>`;
            if (res.sandboxResetToken) document.getElementById('fp-token').value = res.sandboxResetToken;
          } catch (err) {
            out.innerHTML = `<div class="alert alert-danger text-sm">${escapeHtml(err.message)}</div>`;
          } finally {
            btn.disabled = false;
            btn.textContent = 'Send Reset Link';
          }
        });
        document.getElementById('fp-reset-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            await api.post('/api/auth/reset-password', {
              email: document.getElementById('fp-email').value.trim(),
              token: document.getElementById('fp-token').value.trim(),
              newPassword: document.getElementById('fp-newpw').value,
            });
            close();
            showToast('Password updated! You can sign in now.', 'success');
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  };

  document.getElementById('forgot-pw-btn').addEventListener('click', () => openForgotPasswordModal());

    // Auto-open reset modal when arriving from Brevo password reset email link
    if (autoOpenReset && (query?.get('reset') === '1' || query?.get('token'))) {
      const preEmail = query.get('email') || '';
      const preToken = query.get('token') || '';
      if (preEmail) document.getElementById('login-email').value = preEmail;
      openForgotPasswordModal({ email: preEmail, token: preToken });
    }

  document.getElementById('otp-verify-btn').addEventListener('click', () => {
    openModal({
      title: 'Email OTP Verification',
      bodyHtml: `
        <form id="otp-req-form" class="modal-section">
          <div class="flex-gap">
            <input id="otp-email" type="email" class="input" required placeholder="you@organization.com" style="flex:1" />
            <button type="submit" class="btn btn-primary btn-sm">Send OTP</button>
          </div>
          <div id="otp-out" class="mt-1"></div>
        </form>
        <form id="otp-ver-form" class="modal-section">
          <div class="flex-gap">
            <input id="otp-code" type="text" inputmode="numeric" maxlength="6" class="input" required placeholder="6-digit OTP" style="max-width:160px" />
            <button type="submit" class="btn btn-success btn-sm">Verify OTP</button>
          </div>
        </form>
      `,
      onMount: (_root, close) => {
        document.getElementById('otp-req-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            const res = await api.post('/api/auth/otp/request', { email: document.getElementById('otp-email').value.trim() });
            document.getElementById('otp-out').innerHTML = `<div class="alert alert-info text-sm">${escapeHtml(res.message)}${res.sandboxOtpPreview ? `<br/><strong>Dev OTP preview:</strong> <code>${escapeHtml(res.sandboxOtpPreview)}</code>` : ''}</div>`;
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
        document.getElementById('otp-ver-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            await api.post('/api/auth/otp/verify', {
              email: document.getElementById('otp-email').value.trim(),
              code: document.getElementById('otp-code').value.trim(),
            });
            close();
            showToast('Email verified via OTP!', 'success');
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('login-error');
    const btn = document.getElementById('login-btn');
    errEl.innerHTML = '';
    btn.disabled = true;
    btn.textContent = 'Signing in…';

    try {
      const res = await api.post('/api/auth/login', {
        email: document.getElementById('login-email').value.trim(),
        password: document.getElementById('login-password').value,
        ...(mfaStep ? { mfaCode: document.getElementById('login-mfa').value.trim() } : {}),
      });
      if (res.mfaRequired) {
        mfaStep = true;
        document.getElementById('mfa-field').classList.remove('hidden');
        document.getElementById('login-mfa').focus();
        errEl.innerHTML = `<div class="alert alert-info">${escapeHtml(res.message)}</div>`;
        btn.disabled = false;
        btn.textContent = 'Verify & Sign In';
        return;
      }
      if (res.token) api.setAuthToken(res.token);
      await onAuthChange(res.user);
      showToast(`Signed in as ${res.user.fullName}`, 'success');
      navigate(nextPath || (res.user.role === 'SUPER_ADMIN' ? '/dashboard' : '/my-bookings'));
    } catch (err) {
      errEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
      btn.disabled = false;
      btn.textContent = mfaStep ? 'Verify & Sign In' : 'Sign In';
    }
  });
  };

  const paintRegister = async () => {
    await ensureCategories();
    const isSpeaker = accountType === 'speaker';
    container.innerHTML = `
      <div class="container reveal">
        <div class="auth-split">
          ${brandPanelHtml('register')}
          <div class="auth-form-side">
            ${authTabBarHtml('register')}
            <h1 style="font-family:var(--font-display);margin:0 0 0.25rem;font-size:1.9rem">${isSpeaker ? 'Speaker Sign Up' : 'Sign Up'}</h1>
            <p class="text-muted text-sm" style="margin:0 0 0.95rem">
              ${isSpeaker ? 'Apply for a speaker post with your photo. Your profile stays under review until Admin approves it.' : 'Sign up with your profile photo to request and manage speaker bookings.'}
            </p>

            <div class="segmented mb-2" id="reg-mode-toggle" style="width:100%">
              <button type="button" data-mode="customer" class="${!isSpeaker ? 'active' : ''}" style="flex:1">Customer Sign Up</button>
              <button type="button" data-mode="speaker" class="${isSpeaker ? 'active' : ''}" style="flex:1">Speaker Sign Up</button>
            </div>

            ${
              isSpeaker
                ? `<div class="alert alert-warning text-sm mb-2"><strong>Under Review Until Approved:</strong> Speaker applicants cannot sign in or appear publicly until the Admin verifies and approves the application.</div>`
                : ''
            }

            <div id="reg-error"></div>
            <form id="reg-form">
              <input type="text" name="website" class="hidden" tabindex="-1" autocomplete="off" />

              <div class="photo-upload-box mb-2">
                <div id="reg-avatar-preview-wrap">
                  ${
                    uploadedAvatarUrl
                      ? `<img src="${escapeHtml(uploadedAvatarUrl)}" alt="Profile preview" class="photo-preview" style="border-radius:50%" />`
                      : `<div class="photo-preview photo-preview-empty" style="border-radius:50%">Photo</div>`
                  }
                </div>
                <div style="flex:1;min-width:200px">
                  <div class="field" style="margin-bottom:0.25rem">
                    <label for="reg-avatar-file">Profile Picture (PNG, JPEG, WebP — max 2 MB) *</label>
                    <input type="file" id="reg-avatar-file" class="input" accept="image/png,image/jpeg,image/webp" />
                  </div>
                  <div class="text-subtle" id="reg-avatar-status" style="font-size:0.74rem">
                    ${uploadedAvatarUrl ? 'Profile photo uploaded and ready.' : 'Upload a clear headshot required for both Customer and Speaker sign up.'}
                  </div>
                </div>
              </div>

              <div class="form-row">
                <div class="field"><label for="reg-name">Full Name *</label><input id="reg-name" class="input" autocomplete="name" required minlength="2" maxlength="120" placeholder="${isSpeaker ? 'Dr. Priya Sharma' : 'Priya Sharma'}" /></div>
                <div class="field"><label for="reg-phone">Indian Mobile (+91) ${isSpeaker ? '*' : '(optional)'}</label><div id="reg-phone-mount"></div></div>
              </div>
              <div class="field"><label for="reg-company">${isSpeaker ? 'Current Organization / Affiliation' : 'College / Company / Organization'}</label><input id="reg-company" class="input" autocomplete="organization" maxlength="160" placeholder="IIT Bombay / Acme Events" /></div>
              <div class="field">
                <label for="reg-email">${isSpeaker ? 'Email Address *' : 'Work / Institutional Email *'}</label>
                <input id="reg-email" type="email" class="input" autocomplete="email" required maxlength="254" placeholder="priya@acme.com" />
                <div class="field-error hidden" id="reg-email-err"></div>
              </div>

              ${
                isSpeaker
                  ? `
                <div class="form-row">
                  <div class="field">
                    <label for="reg-state">State / UT (India) *</label>
                    <select id="reg-state" class="select" required>
                      ${renderIndianStateOptions('', { placeholder: 'Select Indian State / UT' })}
                    </select>
                  </div>
                  <div class="field"><label for="reg-city">City *</label><input id="reg-city" class="input" required maxlength="100" placeholder="Bengaluru" /></div>
                </div>
                <div class="field"><label for="reg-headline">Speaking Headline *</label><input id="reg-headline" class="input" required minlength="4" maxlength="200" placeholder="AI Researcher & Keynote Speaker" /></div>
                <div class="field"><label for="reg-bio">Short Biography (min 15 chars) *</label><textarea id="reg-bio" class="textarea" rows="3" required minlength="15" maxlength="1500" placeholder="Share your background, talks delivered, and key achievements…"></textarea></div>
                <div class="form-row">
                  <div class="field">
                    <label for="reg-cat">Primary Category</label>
                    <select id="reg-cat" class="select">
                      ${categories.map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.name)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="field"><label for="reg-exp">Years of Experience</label><input id="reg-exp" type="number" min="0" max="70" class="input" value="5" /></div>
                </div>
                <div class="form-row">
                  <div class="field"><label for="reg-expertise">Expertise (comma separated)</label><input id="reg-expertise" class="input" placeholder="AI Strategy, Leadership" /></div>
                  <div class="field"><label for="reg-langs">Languages</label><input id="reg-langs" class="input" value="English, Hindi" /></div>
                </div>
                <div class="form-row">
                  <div class="field"><label for="reg-fee-min">Expected Min Fee (INR)</label><input id="reg-fee-min" type="number" min="0" class="input" placeholder="75000" /></div>
                  <div class="field"><label for="reg-fee-max">Expected Max Fee (INR)</label><input id="reg-fee-max" type="number" min="0" class="input" placeholder="150000" /></div>
                </div>
                <div class="field"><label for="reg-website">Website / LinkedIn / Video Reel URL (optional)</label><input id="reg-website" type="url" class="input" placeholder="https://example.com" /></div>
              `
                  : ''
              }

              <div class="field">
                <label for="reg-password">Password (min 8 chars, upper, lower &amp; number) *</label>
                <div class="pw-wrap">
                  <input id="reg-password" type="password" class="input" autocomplete="new-password" minlength="8" maxlength="128" required placeholder="Use uppercase, numbers & symbols" />
                  <button type="button" class="pw-eye-btn" id="reg-pw-toggle" aria-label="Show password"></button>
                </div>
                <div class="match-bar mt-1"><div id="reg-pw-bar" class="match-bar-fill" style="width:0%"></div></div>
                <div id="reg-pw-label" class="text-subtle" style="font-size:0.75rem;margin-top:0.2rem"></div>
              </div>
              <div class="field">
                <label for="reg-confirm-password">Confirm Password *</label>
                <div class="pw-wrap">
                  <input id="reg-confirm-password" type="password" class="input" autocomplete="new-password" minlength="8" maxlength="128" required placeholder="Re-enter your password" />
                  <button type="button" class="pw-eye-btn" id="reg-cpw-toggle" aria-label="Show confirm password"></button>
                </div>
                <div class="field-error hidden" id="reg-cpw-err"></div>
              </div>
              <label class="checkbox-line mb-2">
                <input type="checkbox" id="reg-terms" required />
                <span>I accept the <a href="/legal/terms" class="btn-link" data-link>Terms &amp; Conditions</a>, <a href="/legal/privacy" class="btn-link" data-link>Privacy Policy</a>${isSpeaker ? ', and <a href="/legal/speaker-agreement" class="btn-link" data-link>Speaker Participation Agreement</a>' : ''} (DPDP Act 2023).</span>
              </label>
              <button type="submit" class="btn btn-primary" style="width:100%" id="reg-btn">${isSpeaker ? 'Sign Up & Submit Speaker Application' : 'Sign Up'}</button>
            </form>

            ${
              !isSpeaker
                ? `
              <div style="display:flex;align-items:center;gap:0.75rem;margin-top:1.1rem">
                <hr style="flex:1;border:none;border-top:1px solid var(--border)" />
                <span style="font-size:0.74rem;color:var(--text-subtle);font-weight:600;text-transform:uppercase">Or sign up with</span>
                <hr style="flex:1;border:none;border-top:1px solid var(--border)" />
              </div>
              ${oauthButtonsHtml()}
            `
                : ''
            }

            <p class="text-sm text-muted mt-2" style="text-align:center">
              Already have an account? <button type="button" class="btn-link" data-switch-auth="login">Sign In</button>
            </p>
          </div>
        </div>
      </div>
    `;

    wireMainTabs();

    document.getElementById('reg-mode-toggle').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mode]');
      if (!btn || btn.dataset.mode === accountType) return;
      accountType = btn.dataset.mode;
      syncUrl();
      paintRegister();
    });

    wirePasswordToggle('reg-pw-toggle', 'reg-password');
    wirePasswordToggle('reg-cpw-toggle', 'reg-confirm-password');
    if (!isSpeaker) wireOAuthButtons(container);

    const avatarInput = document.getElementById('reg-avatar-file');
    const avatarStatus = document.getElementById('reg-avatar-status');
    const avatarWrap = document.getElementById('reg-avatar-preview-wrap');
    avatarInput.addEventListener('change', () => {
      const file = avatarInput.files?.[0];
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) {
        showToast('Profile image exceeds 2 MB limit', 'error');
        avatarInput.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        const submitBtn = document.getElementById('reg-btn');
        submitBtn.disabled = true;
        avatarStatus.textContent = 'Uploading & verifying image…';
        try {
          const uploadRes = await api.post('/api/auth/upload-avatar', { dataUrl: reader.result });
          uploadedAvatarUrl = uploadRes.url;
          avatarWrap.innerHTML = `<img src="${escapeHtml(uploadedAvatarUrl)}" alt="Profile preview" class="photo-preview" style="border-radius:50%" />`;
          avatarStatus.textContent = 'Profile picture uploaded successfully.';
          showToast('Profile photo uploaded!', 'success');
        } catch (err) {
          avatarStatus.textContent = `Upload failed: ${err.message}`;
          showToast(err.message, 'error');
        } finally {
          submitBtn.disabled = false;
        }
      };
      reader.readAsDataURL(file);
    });

    const phoneWidget = mountPhoneInput(document.getElementById('reg-phone-mount'), {
      id: 'reg-phone',
      name: 'phone',
      required: isSpeaker,
    });

    const emailEl = document.getElementById('reg-email');
    const emailErrEl = document.getElementById('reg-email-err');
    const pwEl = document.getElementById('reg-password');
    const cpwEl = document.getElementById('reg-confirm-password');
    const cpwErrEl = document.getElementById('reg-cpw-err');

    emailEl.addEventListener('blur', () => {
      const val = emailEl.value.trim();
      if (val && !isValidEmailClient(val)) {
        emailErrEl.textContent = 'Enter a valid email address (e.g., name@organization.com).';
        emailErrEl.classList.remove('hidden');
      } else {
        emailErrEl.textContent = '';
        emailErrEl.classList.add('hidden');
      }
    });

    pwEl.addEventListener('input', (e) => {
      const info = passwordStrengthLabel(e.target.value);
      const bar = document.getElementById('reg-pw-bar');
      bar.style.width = `${info.pct}%`;
      bar.style.background = info.color;
      document.getElementById('reg-pw-label').textContent = info.label ? `Strength: ${info.label}` : '';
    });

    cpwEl.addEventListener('input', () => {
      if (cpwEl.value && cpwEl.value !== pwEl.value) {
        cpwErrEl.textContent = 'Passwords do not match.';
        cpwErrEl.classList.remove('hidden');
      } else {
        cpwErrEl.textContent = '';
        cpwErrEl.classList.add('hidden');
      }
    });

    document.getElementById('reg-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('reg-error');
      const btn = document.getElementById('reg-btn');
      errEl.innerHTML = '';

      if (!uploadedAvatarUrl) {
        errEl.innerHTML = `<div class="alert alert-danger">Please upload a profile picture before signing up.</div>`;
        avatarInput.focus();
        return;
      }
      const emailVal = emailEl.value.trim();
      if (!isValidEmailClient(emailVal)) {
        emailErrEl.textContent = 'Enter a valid email address (e.g., name@organization.com).';
        emailErrEl.classList.remove('hidden');
        emailEl.focus();
        return;
      }
      const phoneCheck = phoneWidget.validate(isSpeaker);
      if (!phoneCheck.valid) return;
      if (pwEl.value !== cpwEl.value) {
        cpwErrEl.textContent = 'Passwords do not match.';
        cpwErrEl.classList.remove('hidden');
        cpwEl.focus();
        return;
      }

      btn.disabled = true;
      btn.textContent = isSpeaker ? 'Submitting application…' : 'Signing up…';

      const payload = {
        accountType,
        fullName: document.getElementById('reg-name').value.trim(),
        phone: phoneCheck.e164 || undefined,
        phoneCountry: 'IN',
        avatarUrl: uploadedAvatarUrl,
        companyName: document.getElementById('reg-company').value.trim() || undefined,
        email: emailVal,
        password: pwEl.value,
        acceptTerms: document.getElementById('reg-terms').checked,
      };
      if (isSpeaker) {
        payload.state = document.getElementById('reg-state').value;
        payload.city = document.getElementById('reg-city').value.trim();
        payload.headline = document.getElementById('reg-headline').value.trim();
        payload.shortBio = document.getElementById('reg-bio').value.trim();
        const catVal = document.getElementById('reg-cat').value;
        if (catVal) payload.categories = [catVal];
        payload.yearsOfExperience = Number(document.getElementById('reg-exp').value || 0);
        payload.expertiseAreas = document.getElementById('reg-expertise').value;
        payload.languages = document.getElementById('reg-langs').value;
        const fMin = document.getElementById('reg-fee-min').value;
        const fMax = document.getElementById('reg-fee-max').value;
        if (fMin) payload.feeRangeMin = Number(fMin);
        if (fMax) payload.feeRangeMax = Number(fMax);
        const wUrl = document.getElementById('reg-website').value.trim();
        if (wUrl) payload.websiteUrl = wUrl;
      }

      try {
        const res = await api.post('/api/auth/register', payload);
        if (res.pendingApproval) {
          container.innerHTML = `
            <div class="container reveal" style="max-width:620px">
              <div class="card" style="padding:2.5rem;text-align:center">
                <span class="badge badge-warning mb-1">Under Review</span>
                <h1 style="font-family:var(--font-display);margin:0.5rem 0">Speaker Application Under Review</h1>
                <p class="text-muted" style="margin:0 auto 1.5rem;max-width:460px">
                  ${escapeHtml(res.message)}
                </p>
                <div class="flex-gap" style="justify-content:center">
                  <a href="/auth/login" class="btn btn-primary" data-link>Sign In</a>
                  <a href="/" class="btn btn-secondary" data-link>Back to Home</a>
                </div>
              </div>
            </div>
          `;
          showToast('Speaker application is under review by Admin!', 'success');
          return;
        }
        if (res.token) api.setAuthToken(res.token);
        await onAuthChange(res.user);
        showToast('Signed up successfully!', 'success');
        navigate(nextPath || '/my-bookings');
      } catch (err) {
        errEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
        btn.disabled = false;
        btn.textContent = isSpeaker ? 'Sign Up & Submit Speaker Application' : 'Sign Up';
      }
    });
  };

  const paint = (isInitial = false) => {
    if (activeTab === 'login') paintLogin(isInitial);
    else paintRegister();
  };

  paint(true);
}
