'use client';

import { useState } from 'react';
import { Button, Field, inputCls } from './ui';

export function Login({ defaultEmail, onSignIn }) {
  const [email, setEmail] = useState(defaultEmail);
  const [password, setPassword] = useState('demo1234');
  return (
    <main className="flex min-h-screen flex-col">
      <header className="flex h-16 items-center bg-primary px-6 text-xl font-medium text-white shadow">School</header>
      <div className="flex flex-1 items-start justify-center px-4 pt-16">
        <form
          className="w-full max-w-sm rounded bg-white p-8 shadow"
          onSubmit={(e) => { e.preventDefault(); onSignIn(email); }}
        >
          <h2 className="text-xl font-medium">Dance Center Kenya</h2>
          <p className="mb-6 mt-1 text-sm text-slate-500">Sign in to the Students&apos; Portal</p>
          <div className="space-y-4">
            <Field label="Email">
              <input className={inputCls} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="Password">
              <input className={inputCls} type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          </div>
          <button type="submit" className="mt-6 w-full rounded bg-primary py-2.5 text-sm font-medium tracking-wide text-white hover:bg-primary-dark">
            SIGN IN
          </button>
          <p className="mt-4 text-center text-xs text-slate-400">Demo portal — any password works.</p>
        </form>
      </div>
    </main>
  );
}

// Home page notice, verbatim from the DCK portal.
export function Home({ onProfile }) {
  return (
    <div className="px-4 py-4 text-[15px] leading-relaxed text-slate-900">
      <div className="flex justify-end">
        <Button onClick={onProfile}>Go to my profile</Button>
      </div>
      <div className="mt-4 space-y-4">
        <p>Welcome to Dance Center Kenya&apos;s Students&apos; Portal</p>
        <p>DCK September 2026 TERM</p>
        <p>TERM DATES:</p>
        <p>August 31st – December 7th, 2026</p>
        <p>Half Term Break: 12th – 18th Oct 2026</p>

        <p className="pt-4">GYMNASTICS INFO:</p>
        <p>Gymnastics competitions have recently undergone structural changes that require all participating clubs to offer all four artistic gymnastics events; beam, bars, floor, and vault. This is a pivotal step in our club&apos;s journey toward expanding competitive opportunities for our gymnasts.</p>
        <p>This will provide our gymnasts with the chance to compete at higher levels. This will allow us to train gymnasts across all four events, ensuring they are prepared for artistic gymnastics competitions.</p>
        <p>Competitive training sessions take place at Lavington Studio, where we provide the necessary equipment and structured coaching. Our regular recreational gymnastics program will continue as usual at all three locations.</p>
        <p>Students who are in LEVEL 2,3,4, and 5 will be able to take part.</p>
        <p>Please note: Participation in ballet classes may be considered as contributing toward the 6-hour weekly training requirement, as these classes complement artistic development and performance.<br />All Competitive Gymnasts will meet the requirements for capped fees. Please see below for more details on these fees</p>
        <p>Fees: All competitive gymnasts qualify for capped fees. The competitive gymnastics fee is KES 135,000, with a discounted rate of KES 120,000 if payment is made on or before 24th August 2026. Further details on these fees are provided below.</p>
        <p>COMPANY &amp; NUTCRACKER AUDITIONS INFO:<br />Company and Nutcracker auditions will be held on 29th August and 30th August 2026 respectively.</p>

        <p className="pt-4">PAYMENT DETAILS AND DISCOUNTS:</p>
        <p>Lipa Na M-Pesa:<br />Paybil No.: 4122761<br />Account No.: STUDENT&apos;S FULL NAME</p>
        <p>Direct Transfer:<br />Bank: I&amp;M Bank Limited<br />Account Name: The Dance Center Limited<br />Account No: 00801048881210<br />Bank Code: 57<br />Branch Code: 008<br />Swift Code: IMBLKENAXXX<br />Transaction Ref: STUDENT&apos;S FULL NAME</p>
        <p>Discounts</p>
        <p>Fees are capped at KES 81,000 (This is meant for students who take more than 6 hours of class a week)<br />Early Bird Promotion for Students on Capped Fees!! Sign up now and pay for your Capped Fees on or before 24th August and pay only: 76,000!!<br />Sibling Discount: 10% off of the second highest bill and 20% off of the third highest bill.</p>
        <p>Payment Information</p>
        <p>Payments are due at the beginning of term. Payments made after half term will suffer a 10% penalty, and payments made after the end of term will suffer a 20% penalty.<br />Registration fee: New students pay a one-off registration fee of KES 2,500, which allows them to attend trial classes for one week. During this trial period, they are welcome to try as many classes as they like within their appropriate level or age group. Should they choose to join after the trial week, the term fee will be charged<br />Dance Center Kenya retains the right to exclude students for non-payment of fees.<br />Students will only be accepted into the next term if all payments arising from the previous term have been cleared in full.<br />Class and Exam Fees are non-refundable.<br />Kindly see the full registration and payment policy, available with our admin team.</p>

        <p className="pt-4">DCK ADMIN CONTACT DETAILS:</p>
        <p>KAREN-HARDY STUDIO Tel: +254 (0)705 725369<br />Location: 2nd Floor Hardy Post Mall<br />Email: hardy@dancecentre.co.ke</p>
        <p>NEW MUTHAIGA STUDIO Tel: +254 (0)713 930549<br />Location: New Muthaiga Shopping Mall<br />Email: rosslyn@dancecentre.co.ke</p>
        <p className="pb-8">LAVINGTON STUDIO Tel: +254 (0)796 370937<br />Location: 4th Floor Lavington Mall<br />Email: lavington@dancecentre.co.ke</p>
      </div>
    </div>
  );
}

export function FamilyInfo({ family, onSave }) {
  const [form, setForm] = useState(family);
  const [saved, setSaved] = useState(false);
  const set = (k) => (e) => { setSaved(false); setForm((f) => ({ ...f, [k]: e.target.value })); };
  return (
    <form
      className="mx-auto max-w-3xl p-4"
      onSubmit={(e) => { e.preventDefault(); onSave(form); setSaved(true); }}
    >
      <div className="rounded bg-white p-6 shadow-sm">
        <h3 className="mb-4 text-base font-medium">Primary contact</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name"><input className={inputCls} required value={form.parentName} onChange={set('parentName')} /></Field>
          <Field label="Email"><input className={inputCls} type="email" required value={form.email} onChange={set('email')} /></Field>
          <Field label="Phone (M-Pesa)"><input className={inputCls} required value={form.phone} onChange={set('phone')} placeholder="2547XXXXXXXX" /></Field>
          <Field label="Address"><input className={inputCls} value={form.address} onChange={set('address')} /></Field>
        </div>
        <h3 className="mb-4 mt-8 text-base font-medium">Secondary contact</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name"><input className={inputCls} value={form.altName} onChange={set('altName')} /></Field>
          <Field label="Phone"><input className={inputCls} value={form.altPhone} onChange={set('altPhone')} /></Field>
        </div>
        <div className="mt-6 flex items-center justify-end gap-3">
          {saved && <span className="text-sm text-green-700">Saved</span>}
          <button type="submit" className="rounded bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-dark">Save</button>
        </div>
      </div>
    </form>
  );
}
