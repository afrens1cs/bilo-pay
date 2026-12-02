'use client';
import { Suspense, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import AuthShell from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import TextField from '@/components/bilopay/auth/TextField';
import { FormAlert, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { emailError, NETWORK_MESSAGE, RATE_LIMIT_MESSAGE } from '@/components/bilopay/auth/validation';
import { ArrowRightIcon, CheckIcon, MailIcon } from '@/components/bilopay/Icons';

const PHOTO = { src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' };

export default function ResetPasswordPage() {
  return (
    <AuthShell card image={PHOTO}>
      <AuthCard>
        {/* useSearchParams needs a Suspense boundary on a statically rendered page. */}
        <Suspense fallback={<ResetForm initialEmail="" />}>
          <ResetFromQuery />
        </Suspense>
      </AuthCard>
    </AuthShell>
  );
}

function ResetFromQuery() {
  const email = useSearchParams().get('email') || '';
  return <ResetForm key={email} initialEmail={email} />;
}

function ResetForm({ initialEmail }) {
  const [email, setEmail]     = useState(initialEmail);
  const [fieldError, setFieldError] = useState(null);
  const [dirty, setDirty]     = useState(false);
  const [error, setError]     = useState('');
  const [loading, setLoading] = useState(false);
  const [sentTo, setSentTo]   = useState(null);
  const emailRef = useRef(null);

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    const problem = emailError(email);
    setFieldError(problem);
    if (problem) { emailRef.current?.focus(); return; }

    const address = email.trim();
    setError('');
    setLoading(true);
    try {
      // The link opens /reset-password/update signed in, to choose the new password.
      // (That URL must be in Supabase → Auth → URL Configuration → Redirect URLs.)
      // Supabase answers the same whether or not the account exists.
      const { error: authError } = await supabase().auth.resetPasswordForEmail(address, {
        redirectTo: `${window.location.origin}/reset-password/update`,
      });
      if (authError) throw authError;
      setSentTo(address);
    } catch (err) {
      if (err.code === 'email_address_invalid' || err.code === 'validation_failed') { setFieldError(emailError('x')); emailRef.current?.focus(); }
      else if (err.status === 429 || err.code === 'over_email_send_rate_limit' || err.code === 'over_request_rate_limit') setError(RATE_LIMIT_MESSAGE);
      else if (err.name === 'AuthRetryableFetchError' || err instanceof TypeError) setError(NETWORK_MESSAGE);
      else setError('We couldn’t send the reset email. Try again in a moment.');
    } finally {
      setLoading(false);
    }
  }

  const backLink = (
    <Link href="/login" className="-ml-1 inline-flex min-h-11 items-center gap-1.5 rounded-[10px] px-1 text-sm font-bold text-forest underline-offset-4 hover:underline">
      <ArrowRightIcon className="w-4 h-4 rotate-180" />
      Back to sign in
    </Link>
  );

  if (sentTo) {
    return (
      <div>
        {backLink}
        <span className="mt-6 flex h-14 w-14 items-center justify-center rounded-full bg-success-bg text-success-fg">
          <CheckIcon className="w-7 h-7" />
        </span>
        <h1 className="mt-5 font-display font-extrabold text-[clamp(30px,7vw,36px)] leading-[1.05] tracking-[-0.02em] text-ink">Check your email</h1>
        <p role="status" className="mt-3 text-base text-muted">
          If an account exists for <strong className="text-ink break-words">{sentTo}</strong>, we’ve sent a link to choose a new password.
          It can take a few minutes, so check your spam folder too.
        </p>
        <Link href="/login"
          className="mt-8 w-full h-[58px] rounded-[18px] bg-forest text-lime font-bold text-[17px] inline-flex items-center justify-center gap-2.5 transition-colors hover:bg-forest-2">
          Back to sign in <ArrowRightIcon className="w-5 h-5" />
        </Link>
        <button type="button" onClick={() => { setSentTo(null); setDirty(false); }}
          className="mt-3 w-full min-h-11 rounded-[14px] text-sm font-bold text-forest hover:bg-cream transition-colors">
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <>
      {backLink}
      <AuthHeading eyebrow="Password reset" title="Reset your password">
        Enter the email you use for BiloPay and we’ll send you a link to choose a new password.
      </AuthHeading>

      <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-5">
        <TextField id="email" name="email" label="Email" icon={MailIcon} inputRef={emailRef}
          type="email" autoComplete="email" inputMode="email" placeholder="you@example.com"
          value={email} error={fieldError}
          onChange={(e) => { setEmail(e.target.value); setDirty(true); if (fieldError) setFieldError(null); if (error) setError(''); }}
          onBlur={() => { if (dirty) setFieldError(emailError(email)); }} />

        <FormAlert>{error}</FormAlert>

        <SubmitButton loading={loading} loadingLabel="Sending…">Send reset link</SubmitButton>
      </form>
    </>
  );
}
