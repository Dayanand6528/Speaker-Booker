import { escapeHtml } from './ui.js';

export const INDIA = {
  iso: 'IN',
  name: 'India',
  flag: '🇮🇳',
  dial: '+91',
  min: 10,
  max: 10,
  mobileRe: /^[6-9]\d{9}$/,
  placeholder: '9820012345',
};

export function isValidEmailClient(raw) {
  const email = String(raw ?? '').trim();
  if (email.length < 5 || email.length > 254) return false;
  const atIdx = email.indexOf('@');
  if (atIdx <= 0 || atIdx !== email.lastIndexOf('@')) return false;
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  if (!local || local.length > 64 || !domain || domain.length > 253) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (/\s/.test(local) || /\s/.test(domain)) return false;
  if (/[\x00-\x1f\x7f<>()[\]\\,;:"']/.test(local)) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label.length || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false;
    if (!/^[\p{L}\p{N}-]+$/u.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  return tld.length >= 2 && !/^\d+$/.test(tld);
}

/** Strips any alphabets/symbols and optional +91 / leading 0 to at most 10 digits */
export function sanitizeIndianDigits(raw = '') {
  let cleaned = String(raw ?? '').replace(/\D/g, '');
  if (cleaned.startsWith('91') && cleaned.length > 10) cleaned = cleaned.slice(2);
  else if (cleaned.startsWith('0') && cleaned.length > 10) cleaned = cleaned.slice(1);
  return cleaned.slice(0, 10);
}

export function validatePhoneClient(rawInput) {
  const raw = String(rawInput ?? '').trim();
  if (!raw) return { valid: true, e164: '' };
  if (/[a-zA-Z]/.test(raw)) {
    return { valid: false, error: 'Alphabets are not allowed. Enter a 10-digit Indian mobile number.' };
  }
  if (/^\+/.test(raw) && !raw.replace(/\s+/g, '').startsWith('+91')) {
    return { valid: false, error: 'Only Indian (+91) numbers are accepted.' };
  }
  const digits = sanitizeIndianDigits(raw);
  if (digits.length !== 10) {
    return { valid: false, error: 'Indian mobile number must be exactly 10 digits.' };
  }
  if (!INDIA.mobileRe.test(digits)) {
    return { valid: false, error: 'Enter a valid Indian mobile number starting with 6, 7, 8, or 9.' };
  }
  return { valid: true, e164: `+91${digits}` };
}

/**
 * Mounts an India-only (+91) digits-only 10-digit mobile number input (blocks all alphabets on keydown/input/paste).
 */
export function mountPhoneInput(mountEl, { id = 'phone-input', name = 'phone', initialValue = '', required = false } = {}) {
  const initialDigits = sanitizeIndianDigits(initialValue);

  mountEl.innerHTML = `
    <div class="phone-field-wrap" data-phone-root>
      <span class="country-trigger country-locked" title="India only (+91)" aria-label="Country code India +91">
        <span class="country-flag">🇮🇳</span>
        <span class="country-dial">+91</span>
      </span>
      <input
        id="${escapeHtml(id)}"
        name="${escapeHtml(name)}"
        type="tel"
        inputmode="numeric"
        autocomplete="tel-national"
        maxlength="10"
        pattern="[6-9][0-9]{9}"
        class="input phone-national-input"
        placeholder="9820012345"
        value="${escapeHtml(initialDigits)}"
        ${required ? 'required' : ''}
      />
    </div>
    <div class="field-error hidden" id="${escapeHtml(id)}-err"></div>
  `;

  const input = document.getElementById(id);
  const errEl = document.getElementById(`${id}-err`);

  const showError = (msg) => {
    if (msg) {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    } else {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
  };

  // Actively block alphabets and non-digits on keypress
  input.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowedNav = ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'];
    if (allowedNav.includes(e.key)) return;
    if (!/^\d$/.test(e.key)) {
      e.preventDefault();
      showError('Only digits (0–9) are allowed — no alphabets.');
    }
  });

  // Sanitize pasted text or mobile IME input so alphabets never stay in the field
  input.addEventListener('input', () => {
    const raw = input.value;
    const hasAlpha = /[a-zA-Z]/.test(raw);
    const sanitized = sanitizeIndianDigits(raw);
    if (raw !== sanitized) input.value = sanitized;
    if (hasAlpha) showError('Only digits (0–9) are allowed — no alphabets.');
    else if (sanitized.length === 10 && !INDIA.mobileRe.test(sanitized)) {
      showError('Enter a valid Indian mobile number starting with 6, 7, 8, or 9.');
    } else if (errEl.textContent && (!sanitized || sanitized.length === 10 || !hasAlpha)) {
      showError('');
    }
  });

  const validate = (showEmptyReq = true) => {
    const val = input.value.trim();
    if (!val && required && showEmptyReq) {
      showError('Indian mobile number is required.');
      return { valid: false, error: errEl.textContent, e164: '' };
    }
    const res = validatePhoneClient(val);
    showError(res.valid ? '' : res.error);
    return res;
  };

  input.addEventListener('blur', () => {
    if (input.value.trim()) validate(false);
  });

  return {
    getCountryIso: () => 'IN',
    getValue: () => {
      const res = validatePhoneClient(input.value);
      return res.valid && res.e164 ? res.e164 : sanitizeIndianDigits(input.value);
    },
    validate,
    destroy: () => {},
  };
}
