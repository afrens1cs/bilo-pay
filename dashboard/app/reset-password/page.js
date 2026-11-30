'use client';
import { Suspense, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import AuthShell from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import TextField from '@/components/bilopay/auth/TextField';
import { FormAlert, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { emailError, NETWORK_MESSAGE, RATE_LIMIT_MESSAGE } from '@/components/bilopay/auth/validation';
import { ArrowRightIcon, CheckIcon, MailIcon } from '@/components/bilopay/Icons';

const PHOTO = { src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' };

// Errors that mean "the continue URL isn't allowed", not "the email failed".
const CONTINUE_URL_ERRORS = ['auth/unauthorized-continue-uri', 'auth/invalid-continue-uri', 'auth/missing-continue-uri'];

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
      try {
        // Offer a "Continue" link back to sign-in after the reset (needs the domain
        // to be authorised in Firebase); fall back to the plain email if it isn't.
        await sendPasswordResetEmail(auth, address, { url: `${window.location.origin}/login` });
      } catch (err) {
        if (!CONTINUE_URL_ERRORS.includes(err.code)) throw err;
        await sendPasswordResetEmail(auth, address);
      }
      setSentTo(address);
    } catch (err) {
      if (err.code === 'auth/user-not-found') setSentTo(address);          // don't reveal whether it exists
      else if (err.code === 'auth/invalid-email') { setFieldError(emailError('x')); emailRef.current?.focus(); }
      else if (err.code === 'auth/too-many-requests') setError(RATE_LIMIT_MESSAGE);
      else if (err.code === 'auth/network-request-failed') setError(NETWORK_MESSAGE);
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
