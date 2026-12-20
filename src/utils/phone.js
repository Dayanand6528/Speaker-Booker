// India-only contact number validator (+91, exact 10 digits starting with 6-9, zero alphabets allowed).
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

export const COUNTRIES = [INDIA];

export function findCountry() {
  return INDIA;
}

/**
 * Validates and normalizes an Indian mobile number strictly into E.164 format (+91XXXXXXXXXX).
 * Rejects all alphabets, non-Indian country codes, and invalid lengths.
 */
export function validateAndNormalizePhone(rawInput, countryIso = 'IN') {
  const raw = String(rawInput ?? '').trim();
  if (!raw) return { valid: true, e164: null, country: INDIA };

  if (countryIso && String(countryIso).trim().toUpperCase() !== 'IN') {
    return { valid: false, error: 'Only Indian (+91) contact numbers are accepted.' };
  }

  // Strictly forbid alphabets anywhere in contact number
  if (/[a-zA-Z]/.test(raw)) {
    return { valid: false, error: 'Alphabets are not allowed in contact numbers. Enter a 10-digit Indian mobile number.' };
  }

  // Permit only digits, spaces, hyphens, parentheses, and an optional leading '+'
  if (!/^\+?[\d\s().-]+$/.test(raw)) {
    return { valid: false, error: 'Only digits are allowed in contact numbers.' };
  }

  const compact = raw.replace(/[\s().-]/g, '');
  if (compact.startsWith('+') && !compact.startsWith('+91')) {
    return { valid: false, error: 'Only Indian (+91) contact numbers are accepted.' };
  }

  let digits = compact.replace(/^\+/, '');
  if (digits.startsWith('91') && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1);
  }

  if (!/^\d{10}$/.test(digits)) {
    return { valid: false, error: 'Indian contact number must be exactly 10 digits (digits only).' };
  }

  if (!INDIA.mobileRe.test(digits)) {
    return { valid: false, error: 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.' };
  }

  return { valid: true, e164: `+91${digits}`, country: INDIA };
}
