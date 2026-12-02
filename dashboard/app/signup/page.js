'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import AuthShell from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import ModeSwitch from '@/components/bilopay/auth/ModeSwitch';
import TextField from '@/components/bilopay/auth/TextField';
import PasswordField from '@/components/bilopay/auth/PasswordField';
import { FormAlert, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { emailError, NETWORK_MESSAGE, RATE_LIMIT_MESSAGE } from '@/components/bilopay/auth/validation';
import { ArrowRightIcon, CheckIcon, MailIcon, UserIcon } from '@/components/bilopay/Icons';

const MIN_PASSWORD = 8;
const VALIDATORS = {
  name:     (v) => (v.trim() ? null : 'Enter your full name.'),
  email:    emailError,
  password: (v) => (v.length >= MIN_PASSWORD ? null : `Use at least ${MIN_PASSWORD} characters.`),
};
const FIELDS = ['name', 'email', 'password'];

export default function SignupPage() {
  const router = useRouter();
  const [values, setValues]       = useState({ name: '', email: '', password: '' });
  const [errors, setErrors]       = useState({});
  const [dirty, setDirty]         = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [error, setError]         = useState(null);
  const [loading, setLoading]     = useState(false);
  const [confirmTo, setConfirmTo] = useState(null);       // email confirmation sent
  const nameRef     = useRef(null);
  const emailRef    = useRef(null);
  const passwordRef = useRef(null);
  const focusField  = (f) => ({ name: nameRef, email: emailRef, password: passwordRef })[f].current?.focus();

  const onChange = (field) => (e) => {
    const value = e.target.value;
    setValues((v) => ({ ...v, [field]: value }));
    setDirty((d) => ({ ...d, [field]: true }));
    if (errors[field]) setErrors((er) => ({ ...er, [field]: null }));
    if (error) setError(null);
  };

  const onBlur = (field) => () => {
    if (!dirty[field] && !submitted) return;
    setErrors((er) => ({ ...er, [field]: VALIDATORS[field](values[field]) }));
  };

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    setSubmitted(true);
    const next = Object.fromEntries(FIELDS.map((f) => [f, VALIDATORS[f](values[f])]));
    setErrors(next);
    const firstInvalid = FIELDS.find((f) => next[f]);
    if (firstInvalid) { focusField(firstInvalid); return; }

    const name  = values.name.trim();
    const email = values.email.trim();
    setError(null);
    setLoading(true);
    try {
      // The business row is created by the database when the account is (see
      // supabase/migrations: on_auth_user_created), named after display_name.
      const { data, error: authError } = await supabase().auth.signUp({
        email,
        password: values.password,
        options: { data: { display_name: name }, emailRedirectTo: `${window.location.origin}/onboarding` },
      });
      if (authError) throw authError;
      // With email confirmation on, an existing address comes back as a user with no identities.
      if (data.user && !data.user.identities?.length) throw Object.assign(new Error('exists'), { code: 'user_already_exists' });
      if (!data.session) { setConfirmTo(email); setLoading(false); return; } // must confirm the email first
      router.push('/onboarding');                          // keep the spinner until the redirect lands
    } catch (err) {
      setLoading(false);
      // Field-specific problems go inline on the field; the rest in the alert box.
      if (err.code === 'email_address_invalid' || err.code === 'validation_failed') { setErrors((er) => ({ ...er, email: emailError('x') })); focusField('email'); return; }
      if (err.code === 'weak_password') { setErrors((er) => ({ ...er, password: 'Choose a stronger password: mix letters, numbers and symbols.' })); focusField('password'); return; }
      setError(friendlyError(err));
    }
  }

  if (confirmTo) {
    return (
      <AuthShell card
        image={{ src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' }}>
        <AuthCard>
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-success-bg text-success-fg">
            <CheckIcon className="w-7 h-7" />
          </span>
          <h1 className="mt-5 font-display font-extrabold text-[clamp(30px,7vw,36px)] leading-[1.05] tracking-[-0.02em] text-ink">Confirm your email</h1>
          <p role="status" className="mt-3 text-base text-muted">
            We’ve sent a link to <strong className="text-ink break-words">{confirmTo}</strong>. Open it to finish creating your account
            and set up your business. It can take a few minutes, so check your spam folder too.
          </p>
          <Link href="/login"
            className="mt-8 w-full h-[58px] rounded-[18px] bg-forest text-lime font-bold text-[17px] inline-flex items-center justify-center gap-2.5 transition-colors hover:bg-forest-2">
            Back to sign in <ArrowRightIcon className="w-5 h-5" />
          </Link>
        </AuthCard>
      </AuthShell>
    );
  }

  return (
    <AuthShell card
      image={{ src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' }}>
      <AuthCard>
        <ModeSwitch active="signup" />
        <AuthHeading eyebrow="New merchant" title="Create your account">
          Set up BiloPay and start collecting M-Pesa payments.
        </AuthHeading>

        <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-5">
          <TextField id="name" name="name" label="Full name" icon={UserIcon} inputRef={nameRef}
            type="text" autoComplete="name" autoCapitalize="words" placeholder="Jane Doe"
            value={values.name} onChange={onChange('name')} onBlur={onBlur('name')} error={errors.name} />

          <TextField id="email" name="email" label="Email" icon={MailIcon} inputRef={emailRef}
            type="email" autoComplete="email" inputMode="email" placeholder="you@example.com"
            value={values.email} onChange={onChange('email')} onBlur={onBlur('email')} error={errors.email} />

          <PasswordField id="password" name="password" label="Password" inputRef={passwordRef}
            autoComplete="new-password" placeholder={`Min. ${MIN_PASSWORD} characters`}
            hint={errors.password ? undefined : `At least ${MIN_PASSWORD} characters`}
            value={values.password} onChange={onChange('password')} onBlur={onBlur('password')} error={errors.password} />

          <FormAlert>{error}</FormAlert>

          <SubmitButton loading={loading} loadingLabel="Creating account…">Create account</SubmitButton>
        </form>
      </AuthCard>
    </AuthShell>
  );
}

function friendlyError(err) {
  if (err?.code === 'user_already_exists' || err?.code === 'email_exists') {
    return <>An account with this email already exists. <Link href="/login" className="font-bold underline underline-offset-2">Sign in instead</Link>.</>;
  }
  if (err?.status === 429 || err?.code === 'over_request_rate_limit' || err?.code === 'over_email_send_rate_limit') return RATE_LIMIT_MESSAGE;
  if (err?.name === 'AuthRetryableFetchError' || err instanceof TypeError) return NETWORK_MESSAGE;
  return 'Something went wrong. Try again.';
}
