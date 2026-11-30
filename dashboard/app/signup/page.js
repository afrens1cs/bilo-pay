'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createUserWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import AuthShell from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import ModeSwitch from '@/components/bilopay/auth/ModeSwitch';
import TextField from '@/components/bilopay/auth/TextField';
import PasswordField from '@/components/bilopay/auth/PasswordField';
import { FormAlert, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { emailError, NETWORK_MESSAGE, RATE_LIMIT_MESSAGE } from '@/components/bilopay/auth/validation';
import { MailIcon, UserIcon } from '@/components/bilopay/Icons';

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
      const { user } = await createUserWithEmailAndPassword(auth, email, values.password);
      await updateProfile(user, { displayName: name });
      await setDoc(doc(db, 'users', user.uid), {
        uid: user.uid,
        displayName: name,
        email,
        businessId: null,
        createdAt: serverTimestamp(),
      });
      router.push('/onboarding');                          // keep the spinner until the redirect lands
    } catch (err) {
      setLoading(false);
      // Field-specific problems go inline on the field; the rest in the alert box.
      if (err.code === 'auth/invalid-email') { setErrors((er) => ({ ...er, email: emailError('x') })); focusField('email'); return; }
      if (err.code === 'auth/weak-password') { setErrors((er) => ({ ...er, password: 'Choose a stronger password: mix letters, numbers and symbols.' })); focusField('password'); return; }
      setError(friendlyError(err.code));
    }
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

function friendlyError(code) {
  if (code === 'auth/email-already-in-use') {
    return <>An account with this email already exists. <Link href="/login" className="font-bold underline underline-offset-2">Sign in instead</Link>.</>;
  }
  if (code === 'auth/network-request-failed') return NETWORK_MESSAGE;
  if (code === 'auth/too-many-requests') return RATE_LIMIT_MESSAGE;
  return 'Something went wrong. Try again.';
}
