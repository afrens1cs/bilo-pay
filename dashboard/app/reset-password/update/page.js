'use client';
// Opened from the password reset email (Supabase signs the user in from the
// link). Also how accounts moved over from Firebase set their first password.
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import AuthShell from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import PasswordField from '@/components/bilopay/auth/PasswordField';
import { FormAlert, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { NETWORK_MESSAGE } from '@/components/bilopay/auth/validation';

const PHOTO = { src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' };
const MIN_PASSWORD = 8;

export default function UpdatePasswordPage() {
  const router = useRouter();
  const [state, setState]       = useState('checking');   // checking | ready | invalid
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState(null);
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);
  const passwordRef = useRef(null);

  useEffect(() => {
    // An expired or reused link comes back with #error=...; otherwise the client
    // reads the session from the link while it starts up.
    const linkError = /[#&?]error(_code)?=/.test(window.location.hash + window.location.search);
    let alive = true;
    supabase().auth.getSession().then(({ data }) => {
      if (alive) setState(data.session && !linkError ? 'ready' : 'invalid');
    });
    return () => { alive = false; };
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    const problem = password.length >= MIN_PASSWORD ? null : `Use at least ${MIN_PASSWORD} characters.`;
    setFieldError(problem);
    if (problem) { passwordRef.current?.focus(); return; }

    setError('');
    setLoading(true);
    try {
      const { error: authError } = await supabase().auth.updateUser({ password });
      if (authError) throw authError;
      router.replace('/dashboard');                         // keep the spinner until the redirect lands
    } catch (err) {
      setLoading(false);
      if (err.code === 'weak_password') { setFieldError('Choose a stronger password: mix letters, numbers and symbols.'); passwordRef.current?.focus(); }
      else if (err.code === 'same_password') { setFieldError('Choose a password you haven’t used here before.'); passwordRef.current?.focus(); }
      else if (err.name === 'AuthRetryableFetchError' || err instanceof TypeError) setError(NETWORK_MESSAGE);
      else setError('We couldn’t save your new password. Request a new link and try again.');
    }
  }

  return (
    <AuthShell card image={PHOTO}>
      <AuthCard>
        {state === 'checking' && (
          <div className="flex justify-center py-16" role="status" aria-label="Checking your link">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-forest border-t-transparent" />
          </div>
        )}

        {state === 'invalid' && (
          <>
            <AuthHeading eyebrow="Password reset" title="This link has expired">
              Reset links work once and only for a limited time. Request a new one and use the latest email.
            </AuthHeading>
            <Link href="/reset-password"
              className="mt-8 w-full h-[58px] rounded-[18px] bg-forest text-lime font-bold text-[17px] inline-flex items-center justify-center transition-colors hover:bg-forest-2">
              Send a new link
            </Link>
          </>
        )}

        {state === 'ready' && (
          <>
            <AuthHeading eyebrow="Password reset" title="Choose a new password">
              You’ll use it to sign in to BiloPay from now on.
            </AuthHeading>
            <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-5">
              <PasswordField id="password" name="password" label="New password" inputRef={passwordRef}
                autoComplete="new-password" placeholder={`Min. ${MIN_PASSWORD} characters`}
                hint={fieldError ? undefined : `At least ${MIN_PASSWORD} characters`}
                value={password} error={fieldError}
                onChange={(e) => { setPassword(e.target.value); if (fieldError) setFieldError(null); if (error) setError(''); }} />
              <FormAlert>{error}</FormAlert>
              <SubmitButton loading={loading} loadingLabel="Saving…">Save password</SubmitButton>
            </form>
          </>
        )}
      </AuthCard>
    </AuthShell>
  );
}
