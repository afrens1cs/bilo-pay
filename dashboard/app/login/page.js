'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase, setRememberMe } from '@/lib/supabase';
import AuthShell from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import ModeSwitch from '@/components/bilopay/auth/ModeSwitch';
import TextField from '@/components/bilopay/auth/TextField';
import PasswordField from '@/components/bilopay/auth/PasswordField';
import { Checkbox, FormAlert, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { emailError, passwordError, NETWORK_MESSAGE, RATE_LIMIT_MESSAGE } from '@/components/bilopay/auth/validation';
import { MailIcon } from '@/components/bilopay/Icons';

const VALIDATORS = { email: emailError, password: passwordError };

export default function LoginPage() {
  const router = useRouter();
  const [values, setValues]       = useState({ email: '', password: '' });
  const [remember, setRemember]   = useState(true);
  const [errors, setErrors]       = useState({});
  const [dirty, setDirty]         = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [error, setError]         = useState('');
  const [loading, setLoading]     = useState(false);
  const emailRef    = useRef(null);
  const passwordRef = useRef(null);

  const onChange = (field) => (e) => {
    const value = e.target.value;
    setValues((v) => ({ ...v, [field]: value }));
    setDirty((d) => ({ ...d, [field]: true }));
    if (errors[field]) setErrors((er) => ({ ...er, [field]: null }));   // clear as soon as they edit
    if (error) setError('');
  };

  // Validate on blur once the field has been touched (or after a submit attempt).
  const onBlur = (field) => () => {
    if (!dirty[field] && !submitted) return;
    setErrors((er) => ({ ...er, [field]: VALIDATORS[field](values[field]) }));
  };

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;                                   // no double submits
    setSubmitted(true);
    const next = { email: emailError(values.email), password: passwordError(values.password) };
    setErrors(next);
    const firstInvalid = ['email', 'password'].find((f) => next[f]);
    if (firstInvalid) { (firstInvalid === 'email' ? emailRef : passwordRef).current?.focus(); return; }

    setError('');
    setLoading(true);
    try {
      // "Keep me signed in": local = survives browser restarts;
      // session = cleared when the tab/window closes. Set before signing in.
      setRememberMe(remember);
      const { error: authError } = await supabase().auth.signInWithPassword({ email: values.email.trim(), password: values.password });
      if (authError) throw authError;
      router.push('/dashboard');                           // keep the spinner until the redirect lands
    } catch (err) {
      setError(friendlyError(err));
      setLoading(false);
    }
  }

  const resetHref = !emailError(values.email)
    ? `/reset-password?email=${encodeURIComponent(values.email.trim())}`
    : '/reset-password';

  return (
    <AuthShell card
      image={{ src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' }}>
      <AuthCard>
        <ModeSwitch active="signin" />
        <AuthHeading eyebrow="Merchant sign in" title="Welcome back">
          Sign in to see your payments and invoices.
        </AuthHeading>

        <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-5">
          <TextField id="email" name="email" label="Email" icon={MailIcon} inputRef={emailRef}
            type="email" autoComplete="email" inputMode="email" placeholder="you@example.com"
            value={values.email} onChange={onChange('email')} onBlur={onBlur('email')} error={errors.email} />

          <PasswordField id="password" name="password" label="Password" inputRef={passwordRef}
            autoComplete="current-password"
            value={values.password} onChange={onChange('password')} onBlur={onBlur('password')} error={errors.password}
            labelAside={
              <Link href={resetHref}
                className="-my-3 inline-flex min-h-11 items-center rounded-[10px] px-1 text-sm font-bold text-forest underline-offset-4 hover:underline">
                Forgot password?
              </Link>
            } />

          <Checkbox id="remember" name="remember" label="Keep me signed in on this device"
            checked={remember} onChange={(e) => setRemember(e.target.checked)} />

          <FormAlert>{error}</FormAlert>

          <SubmitButton loading={loading} loadingLabel="Signing in…">Sign in</SubmitButton>
        </form>
      </AuthCard>
    </AuthShell>
  );
}

// Never reveal whether an account exists: every credential failure gets the same message.
function friendlyError(err) {
  if (err?.status === 429 || err?.code === 'over_request_rate_limit') return RATE_LIMIT_MESSAGE;
  if (err?.code === 'email_not_confirmed') return 'Confirm your email first: open the link we sent you, then sign in.';
  if (err?.name === 'AuthRetryableFetchError' || err instanceof TypeError) return NETWORK_MESSAGE;
  return 'That email or password didn’t match. Try again.';
}
