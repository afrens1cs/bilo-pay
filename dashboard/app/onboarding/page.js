'use client';
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from '@/lib/firebase';
import { saveMpesaSettings } from '@/lib/api';
import AuthShell, { Optional } from '@/components/bilopay/AuthShell';
import AuthCard, { AuthHeading } from '@/components/bilopay/auth/AuthCard';
import TextField from '@/components/bilopay/auth/TextField';
import PasswordField from '@/components/bilopay/auth/PasswordField';
import SelectField from '@/components/bilopay/auth/SelectField';
import { FormAlert, SecondaryButton, SubmitButton } from '@/components/bilopay/auth/FormBits';
import { BuildingIcon, CheckIcon, HashIcon, LinkIcon, MailIcon, MapPinIcon, PhoneIcon } from '@/components/bilopay/Icons';

const PHOTO = { src: '/Bilopay.png', position: '55% center', alt: 'A market vendor with a BiloPay Scan to Pay sign while a customer sees Payment Successful on their phone' };

const STEPS = ['Business identity', 'M-Pesa credentials', 'Done'];

export default function OnboardingPage() {
  const router  = useRouter();
  const [user, setUser]   = useState(null);
  const [step, setStep]   = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const businessNameRef  = useRef(null);
  const shortcodeRef     = useRef(null);
  const accountNumberRef = useRef(null);
  const passkeyRef       = useRef(null);

  const [form, setForm] = useState({
    // Identity
    businessName:  '',
    address:       '',
    phone:         '',
    email:         '',
    kraPin:        '',
    // M-Pesa
    accountType:   'paybill',
    shortcode:     '',
    passkey:       '',
    accountNumber: '',
    storeNumber:   '',
    ghlLocationId: '',
  });

  useEffect(() => {
    return onAuthStateChanged(auth, (u) => {
      if (!u) { router.replace('/login'); return; }
      setUser(u);
      setForm((f) => ({
        ...f,
        businessName: u.displayName || '',
        email: u.email || '',
      }));
    });
  }, [router]);

  function set(field) {
    return (e) => {
      setForm((f) => ({ ...f, [field]: e.target.value }));
      setFieldErrors((fe) => (fe[field] ? { ...fe, [field]: null } : fe));
      setError('');
    };
  }

  // Same required fields as before; errors now show on each field, and focus
  // moves to the first one. Returns true when the step is valid.
  function check(rules) {
    const next = Object.fromEntries(rules.map(([field, ok, msg]) => [field, ok ? null : msg]));
    setFieldErrors(next);
    const first = rules.find(([, ok]) => !ok);
    if (first) ({ businessName: businessNameRef, shortcode: shortcodeRef, accountNumber: accountNumberRef, passkey: passkeyRef })[first[0]].current?.focus();
    return !first;
  }

  function validateStep0() {
    return check([['businessName', form.businessName.trim(), 'Enter your business name.']]);
  }

  async function save() {
    setError('');
    const label = form.accountType === 'till' ? 'Till number' : 'Paybill number';
    const valid = check([
      ['shortcode', form.shortcode.trim(), `Enter your ${label.toLowerCase()}.`],
      ...(form.accountType === 'paybill' ? [['accountNumber', form.accountNumber.trim(), 'Enter the account number customers pay to.']] : []),
      ['passkey', form.passkey.trim(), 'Enter your Daraja passkey.'],
    ]);
    if (!valid) return;

    setSaving(true);
    try {
      // Credentials first, through the backend (passkey encrypted server-side).
      await saveMpesaSettings(user, {
        shortcode:     form.shortcode.trim(),
        passkey:       form.passkey.trim(),
        accountType:   form.accountType,
        accountNumber: form.accountNumber.trim() || null,
        storeNumber:   form.storeNumber.trim() || null,
      });
      await updateDoc(doc(db, 'users', user.uid), {
        name:          form.businessName.trim(),
        address:       form.address.trim() || null,
        phone:         form.phone.trim() || null,
        email:         form.email.trim() || null,
        replyToEmail:  form.email.trim() || null,
        kraPin:        form.kraPin.trim() || null,
        ghlLocationId: form.ghlLocationId.trim() || null,
        isActive:      true,
        updatedAt:     serverTimestamp(),
      });

      setStep(2);
    } catch (err) {
      setError(`Couldn’t save your details: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  const paymentUrl = user
    ? `${process.env.NEXT_PUBLIC_PAYMENT_BASE_URL || ''}/pay?businessId=${user.uid}`
    : '';

  const TITLES = [
    ['Business identity', 'This appears on invoices and receipts.'],
    ['M-Pesa credentials', 'From your Safaricom Daraja portal.'],
    ['You’re all set!', 'Your payment page is live. Share this link with customers:'],
  ];
  const fe = fieldErrors;

  return (
    <AuthShell card image={PHOTO}>
      <AuthCard>
        <Stepper step={step} />
        {step === 2 && (
          <span className="mt-8 flex h-14 w-14 items-center justify-center rounded-full bg-success-bg text-success-fg">
            <CheckIcon className="w-7 h-7" />
          </span>
        )}
        <AuthHeading eyebrow="Merchant setup" title={TITLES[step][0]}>{TITLES[step][1]}</AuthHeading>

        {/* Step 0: Business identity */}
        {step === 0 && (
          <form noValidate className="mt-8 space-y-5"
            onSubmit={(e) => { e.preventDefault(); if (validateStep0()) { setError(''); setStep(1); } }}>
            <TextField id="businessName" name="organization" icon={BuildingIcon} inputRef={businessNameRef}
              label={<>Business name<Req /></>} aria-required="true" autoComplete="organization" placeholder="Acme Ltd"
              value={form.businessName} onChange={set('businessName')} error={fe.businessName} />
            <TextField id="address" name="address" icon={MapPinIcon} label={<>Address<Optional /></>}
              autoComplete="street-address" placeholder="123 Ngong Road, Nairobi"
              value={form.address} onChange={set('address')} />
            <TextField id="phone" name="phone" icon={PhoneIcon} mono label={<>Business phone<Optional /></>}
              type="tel" inputMode="tel" autoComplete="tel" placeholder="+254 700 000 000"
              value={form.phone} onChange={set('phone')} />
            <TextField id="email" name="email" icon={MailIcon} label={<>Reply-to email<Optional /></>}
              type="email" inputMode="email" autoComplete="email" placeholder="billing@yourbusiness.com"
              hint="Customers reply to this address when they reply to invoice emails"
              value={form.email} onChange={set('email')} />
            <TextField id="kraPin" name="kraPin" icon={HashIcon} mono label={<>KRA PIN<Optional /></>}
              autoCapitalize="characters" placeholder="P000000000A"
              value={form.kraPin} onChange={set('kraPin')} />
            <SelectField id="accountType" name="accountType" label="Account type"
              value={form.accountType} onChange={set('accountType')}>
              <option value="paybill">Paybill</option>
              <option value="till">Till (Buy Goods)</option>
            </SelectField>

            <FormAlert>{error}</FormAlert>
            <div className="pt-2"><SubmitButton>Continue</SubmitButton></div>
          </form>
        )}

        {/* Step 1: M-Pesa credentials */}
        {step === 1 && (
          <form noValidate className="mt-8 space-y-5" onSubmit={(e) => { e.preventDefault(); if (!saving) save(); }}>
            <TextField id="shortcode" name="shortcode" icon={HashIcon} mono inputRef={shortcodeRef}
              label={<>{form.accountType === 'till' ? 'Till number' : 'Paybill number'}<Req /></>} aria-required="true"
              inputMode="numeric" autoComplete="off" placeholder="e.g. 303030"
              value={form.shortcode} onChange={set('shortcode')} error={fe.shortcode} />
            {form.accountType === 'till' && (
              <TextField id="storeNumber" name="storeNumber" icon={HashIcon} mono
                label={<>Store number<Optional /></>} autoComplete="off" inputMode="numeric" placeholder="Head office number"
                hint="The store (head office) number your Daraja passkey was issued for. Leave blank if it’s your Till number."
                value={form.storeNumber} onChange={set('storeNumber')} />
            )}
            {form.accountType === 'paybill' && (
              <TextField id="accountNumber" name="accountNumber" icon={HashIcon} mono inputRef={accountNumberRef}
                label={<>Account number<Req /></>} aria-required="true" autoComplete="off" placeholder="e.g. 2047815854"
                hint={fe.accountNumber ? undefined : 'The account customers pay to on your Paybill'}
                value={form.accountNumber} onChange={set('accountNumber')} error={fe.accountNumber} />
            )}
            <PasswordField id="passkey" name="passkey" inputRef={passkeyRef}
              label={<>Passkey<Req /></>} aria-required="true" autoComplete="off" placeholder="From Daraja portal"
              value={form.passkey} onChange={set('passkey')} error={fe.passkey} />
            <TextField id="ghlLocationId" name="ghlLocationId" icon={LinkIcon} mono label={<>GHL Location ID<Optional /></>}
              autoComplete="off" placeholder="GoHighLevel location ID"
              value={form.ghlLocationId} onChange={set('ghlLocationId')} />

            <FormAlert>{error}</FormAlert>
            <div className="flex flex-col-reverse gap-3 pt-2 min-[480px]:flex-row">
              <SecondaryButton onClick={() => { setError(''); setFieldErrors({}); setStep(0); }}>Back</SecondaryButton>
              <SubmitButton loading={saving} loadingLabel="Saving…">Save &amp; finish</SubmitButton>
            </div>
          </form>
        )}

        {/* Step 2: Done */}
        {step === 2 && (
          <div className="mt-8">
            <div className="rounded-[20px] bg-tint border border-rule p-5">
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">Your payment link</p>
              <p className="mt-2 font-mono text-sm text-ink break-all">{paymentUrl}</p>
            </div>
            <p className="mt-3 text-[13px] text-muted">
              Append <code className="font-mono bg-tint border border-rule px-1.5 py-0.5 rounded-md text-ink">?amount=5000&amp;description=Invoice+001</code> for pre-filled amounts
            </p>
            <div className="mt-8">
              <SubmitButton type="button" onClick={() => router.push('/dashboard')}>Go to dashboard</SubmitButton>
            </div>
          </div>
        )}
      </AuthCard>
    </AuthShell>
  );
}

function Req() {
  return <span className="text-failed-fg" aria-hidden="true"> *</span>;
}

function Stepper({ step }) {
  return (
    <div>
      <ol className="flex items-center" aria-label="Setup progress">
        {STEPS.map((label, i) => {
          const done = i < step, current = i === step;
          return (
            <li key={label} className="flex items-center flex-1 last:flex-none" aria-current={current ? 'step' : undefined}>
              <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${
                done ? 'bg-forest text-lime' : current ? 'bg-lime text-forest ring-2 ring-forest' : 'bg-sand text-ink'
              }`}>
                {done ? <CheckIcon className="w-4 h-4" /> : i + 1}
                <span className="sr-only">{` ${label}${done ? ' (done)' : ''}`}</span>
              </span>
              <span aria-hidden="true" className={`ml-2 text-[13px] whitespace-nowrap hidden sm:block ${current ? 'font-bold text-ink' : 'text-muted'}`}>
                {label}
              </span>
              {i < STEPS.length - 1 && <span aria-hidden="true" className={`flex-1 h-[2px] mx-3 rounded-full ${done ? 'bg-forest' : 'bg-sand'}`} />}
            </li>
          );
        })}
      </ol>
      <p className="sm:hidden mt-3 text-xs font-bold uppercase tracking-[0.16em] text-muted">Step {step + 1} of {STEPS.length}</p>
    </div>
  );
}
