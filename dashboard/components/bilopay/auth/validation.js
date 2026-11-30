const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function emailError(value) {
  const v = String(value || '').trim();
  if (!v) return 'Enter your email address.';
  if (!EMAIL_RE.test(v)) return 'Enter a valid email address, like you@example.com.';
  return null;
}

export function passwordError(value) {
  return value ? null : 'Enter your password.';
}

export const NETWORK_MESSAGE = 'Couldn’t reach BiloPay. Check your connection and try again.';
export const RATE_LIMIT_MESSAGE = 'Too many attempts. Wait a few minutes, then try again.';
