'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, Field, Icon, inputCls } from './ui';
import { KES, PAYMENT_DETAILS as PD, SCHOOL } from '../lib/data';
import { computeBill, invoiceLines, studentName } from '../lib/fees';

const BILOHUB = 'M-Pesa (BiloPay)';
const fmtDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

export function Billing({ state, update }) {
  const { family, students, payments, chat } = state;
  const bill = computeBill(students);
  // Online invoices count what was paid (plus any family credit BiloPay applied);
  // manual payments count once an admin confirms them.
  const paid = payments.reduce((s, p) => s + (p.method === BILOHUB ? (p.amountPaid || 0) + (p.creditApplied || 0) : p.confirmed ? p.amount : 0), 0);
  const balance = Math.max(bill.total - paid, 0);

  const [pay, setPay] = useState({ state: 'idle' }); // idle | loading | error (+ note)
  const [manual, setManual] = useState(false);

  usePaymentPolling(payments, update);

  // The unpaid BiloPay invoice (if any) — revised in place when the bill changes.
  const openInvoice = [...payments].reverse().find((p) => p.method === BILOHUB && !p.confirmed && !p.amountPaid);
  // Invoices already part-paid stay as they are: what's left on them is still
  // billed, so a new invoice only covers charges not invoiced yet.
  const partPaid = payments.filter((p) => p.method === BILOHUB && !p.confirmed && p.amountPaid > 0);
  const owedOnPartPaid = partPaid.reduce((s, p) => s + Math.max(p.amount - p.amountPaid - (p.creditApplied || 0), 0), 0);
  const toInvoice = Math.max(balance - owedOnPartPaid, 0);

  async function getInvoice() {
    if (balance <= 0) return;
    // Open the tab synchronously so the browser doesn't treat it as a popup.
    const tab = window.open('', '_blank');
    const go = (url) => { if (tab) tab.location.href = url; else window.location.href = url; };

    // Nothing new to bill → show the invoice that still has a balance.
    if (toInvoice <= 0) { const last = partPaid[partPaid.length - 1]; if (last) go(last.invoiceUrl || last.paymentUrl); else tab?.close(); return; }
    if (openInvoice && openInvoice.amount === toInvoice) { go(openInvoice.invoiceUrl || openInvoice.paymentUrl); return; }

    setPay({ state: 'loading' });
    // Something already paid or billed → this invoice covers only the new charges.
    const lineItems = paid > 0 || partPaid.length
      ? [{ description: `Additional term fees — ${SCHOOL.term}`, amount: toInvoice }]
      : invoiceLines(bill);
    const body = {
      parentName: family.parentName,
      parentEmail: family.email,
      parentPhone: family.phone,
      students: bill.bills.map((b) => studentName(b.student)),
      lineItems,
      totalAmount: toInvoice,
    };
    const send = (extra) => fetch('/api/create-invoice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, ...extra }),
    }).then(async (res) => ({ res, data: await res.json() }));

    try {
      const reference = `DCK-${Date.now()}`;
      let res = null, data = null;
      if (openInvoice) ({ res, data } = await send({ invoiceId: openInvoice.invoiceId }));
      const revised = !!(res?.ok && data?.success);

      // No open invoice, or it was paid / removed meanwhile → issue a new one.
      // Any other failure is reported rather than risking a duplicate invoice.
      if (!openInvoice || res.status === 409 || res.status === 404) {
        ({ res, data } = await send({ reference }));
      }
      if (!res.ok || !data.success || !data.invoiceUrl) {
        tab?.close();
        const msg = data.error
          || (Array.isArray(data.errors) ? data.errors.map((e) => e.msg || e.path).join(', ') : '')
          || `Could not create the invoice (${res.status})`;
        setPay({ state: 'error', message: msg });
        return;
      }

      update((s) => ({
        ...s,
        payments: revised
          ? s.payments.map((p) => (p.invoiceId === data.invoiceId
            ? { ...p, amount: toInvoice, paymentUrl: data.paymentUrl, invoiceUrl: data.invoiceUrl, date: new Date().toISOString(), revisions: (p.revisions || 0) + 1 }
            : p))
          : [...s.payments, {
            id: data.invoiceId,
            date: new Date().toISOString(),
            method: BILOHUB,
            amount: toInvoice,
            reference: data.invoiceNumber,
            internalRef: reference,
            invoiceId: data.invoiceId,
            paymentUrl: data.paymentUrl,
            invoiceUrl: data.invoiceUrl,
            status: 'sent',
            amountPaid: 0,
            confirmed: false,
          }],
      }));
      setPay({
        state: 'idle',
        note: revised
          ? `Invoice ${data.invoiceNumber} updated to ${KES(toInvoice)} — the revised invoice is also in your email.`
          : `Invoice ${data.invoiceNumber} issued — a copy is in your email. Pay from the invoice or the link in the table below.`,
      });
      go(data.invoiceUrl);
    } catch (err) {
      tab?.close();
      setPay({ state: 'error', message: err.message });
    }
  }

  return (
    <div className="grid gap-2 p-2 lg:grid-cols-2">
      {/* Left: statement + chat */}
      <section className="flex min-w-0 flex-col rounded border border-slate-200 bg-white">
        <div className="h-1 bg-primary/30"><div className="h-1 bg-primary" style={{ width: bill.total ? `${Math.min(100, (paid / bill.total) * 100)}%` : '0%' }} /></div>
        <div className="flex justify-between border-b border-slate-200 px-2 py-1 text-sm">
          <span>Total</span><span>{KES(bill.total)}</span>
        </div>

        <div className="min-h-[240px] flex-1 overflow-y-auto">
          {bill.bills.length === 0 && (
            <p className="px-3 py-10 text-center text-sm text-slate-400">No classes yet — enrol a student from the Students tab.</p>
          )}
          {bill.bills.map((b) => (
            <div key={b.student.id} className="border-b border-slate-100 px-3 py-2">
              <div className="flex justify-between text-sm font-medium">
                <span>{studentName(b.student)} <span className="font-normal text-slate-500">· {b.hours.toFixed(1)} hrs/week</span></span>
                <span>{KES(b.total)}</span>
              </div>
              {b.lines.map((l, i) => (
                <div key={i} className="flex justify-between gap-3 py-0.5 pl-3 text-[13px] text-slate-600">
                  <span>{l.description}</span>
                  <span className={l.amount < 0 ? 'text-green-700' : ''}>{l.amount === 0 ? '—' : KES(l.amount).replace('KES -', '−KES ')}</span>
                </div>
              ))}
            </div>
          ))}
          {bill.total > 0 && (
            <div className="space-y-0.5 px-3 py-2 text-sm">
              <div className="flex justify-between"><span>Paid</span><span>{KES(paid)}</span></div>
              <div className="flex justify-between font-medium"><span>Balance</span><span>{KES(balance)}</span></div>
            </div>
          )}
        </div>

        <Chat chat={chat} update={update} />
      </section>

      {/* Right: payments + payment details */}
      <section className="flex min-w-0 flex-col rounded border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <Button onClick={() => setManual(true)}>Add your payment details</Button>
          <Button variant="mpesa" onClick={getInvoice} disabled={balance <= 0 || pay.state === 'loading'}>
            {pay.state === 'loading' ? 'Preparing invoice…' : balance > 0 ? `Get Invoice · ${KES(toInvoice || balance)}` : 'Fully paid'}
          </Button>
        </div>
        {pay.note && (
          <div className="mx-3 mb-2 rounded border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">{pay.note}</div>
        )}
        {openInvoice && openInvoice.amount !== toInvoice && toInvoice > 0 && (
          <div className="mx-3 mb-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Your bill changed since invoice {openInvoice.reference} ({KES(openInvoice.amount)}). Get Invoice will update that invoice to {KES(toInvoice)}.
          </div>
        )}
        {pay.state === 'error' && (
          <div className="mx-3 mb-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            Couldn&apos;t create the invoice: {pay.message}
          </div>
        )}

        <div className="min-h-[220px] flex-1 overflow-x-auto">
          <table className="w-full min-w-[560px] text-center text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-[13px] font-medium">
                {['Date', 'Method', 'Amount (KES)', 'Payment Reference', 'Internal Reference', 'Confirmed'].map((h) => (
                  <th key={h} className="px-2 py-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className="border-b border-slate-100">
                  <td className="px-2 py-2">{fmtDate(p.date)}</td>
                  <td className="px-2 py-2">{p.method}</td>
                  <td className="px-2 py-2">{Number(p.amount).toLocaleString('en-KE')}</td>
                  <td className="px-2 py-2">
                    {p.invoiceUrl
                      ? <a href={p.invoiceUrl} target="_blank" rel="noreferrer" className="text-primary underline" title="View invoice">{p.reference}</a>
                      : p.reference}
                  </td>
                  <td className="px-2 py-2 text-xs text-slate-500">{p.internalRef}</td>
                  <td className="px-2 py-2"><Status p={p} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mx-2 border-t border-slate-200 pt-2 text-center text-[15px]">PAYMENT DETAILS:</div>
        <div className="mx-2 border-t border-slate-200 py-2 text-xs">
          <p className="font-bold">Lipa Na M-Pesa:</p>
          <p className="mt-2">Paybil No.: <b>{PD.paybill}</b></p>
          <p>Account No.: <b>{PD.account}</b></p>
        </div>
        <div className="mx-2 grid gap-x-4 border-t border-slate-200 py-2 pb-4 text-xs sm:grid-cols-2">
          <p className="font-bold sm:col-span-2">Direct Transfer:</p>
          <div className="mt-2 space-y-0.5">
            <p>Bank: <b>{PD.bank}</b></p>
            <p>Account Name: <b>{PD.accountName}</b></p>
            <p>Account No: <b>{PD.accountNo}</b></p>
            <p>Bank Code: <b>{PD.bankCode}</b></p>
          </div>
          <div className="space-y-0.5 sm:mt-2">
            <p>Branch Code: <b>{PD.branchCode}</b></p>
            <p>Swift Code: <b>{PD.swift}</b></p>
            <p>Transaction Ref: <b>{PD.account}</b></p>
          </div>
        </div>
      </section>

      <p className="py-3 text-center text-xs text-slate-700 lg:col-span-2">
        *Please note that this is a preliminary tuition calculation and might not be 100% accurate. Final tuition might differ from this statement.
      </p>

      <ManualPayment
        open={manual}
        defaultAmount={balance}
        onClose={() => setManual(false)}
        onSave={(p) => { update((s) => ({ ...s, payments: [...s.payments, p] })); setManual(false); }}
      />
    </div>
  );
}

function Status({ p }) {
  if (p.confirmed) return <span className="inline-flex items-center gap-1 text-green-700"><Icon name="check" className="h-4 w-4" /> Yes</span>;
  if (p.method === BILOHUB && p.status === 'cancelled') return <span className="text-slate-500">Cancelled</span>;
  const payLink = p.method === BILOHUB && p.paymentUrl
    ? <> · <a href={p.paymentUrl} target="_blank" rel="noreferrer" className="text-primary underline">Pay online</a></>
    : null;
  if (p.method === BILOHUB && p.amountPaid > 0) return <span className="text-amber-700">Partial · {KES(p.amountPaid)}{payLink}</span>;
  if (p.method === BILOHUB) return <span className="text-slate-500">Awaiting payment{payLink}</span>;
  return <span className="text-slate-500">Pending review</span>;
}

// Poll BiloPay for unconfirmed online payments so the table flips to
// "Confirmed" as soon as the M-Pesa callback lands.
function usePaymentPolling(payments, update) {
  const pending = payments.filter((p) => p.method === BILOHUB && !p.confirmed).map((p) => p.invoiceId).join(',');
  const busy = useRef(false);

  useEffect(() => {
    if (!pending) return;
    const ids = pending.split(',');
    async function tick() {
      if (busy.current) return;
      busy.current = true;
      try {
        const results = await Promise.all(ids.map((id) =>
          fetch(`/api/invoice-status?id=${encodeURIComponent(id)}`).then((r) => r.json()).catch(() => null)));
        update((s) => ({
          ...s,
          payments: s.payments.map((p) => {
            const r = results[ids.indexOf(p.invoiceId)];
            if (!r?.success) return p;
            return { ...p, status: r.status, amountPaid: r.amountPaid || 0, creditApplied: r.creditApplied || 0, confirmed: r.status === 'paid' };
          }),
        }));
      } finally {
        busy.current = false;
      }
    }
    tick();
    const t = setInterval(tick, 5000);
    return () => clearInterval(t);
  }, [pending, update]);
}

function Chat({ chat, update }) {
  const [text, setText] = useState('');
  const send = () => {
    const t = text.trim();
    if (!t) return;
    setText('');
    update((s) => ({ ...s, chat: [...s.chat, { from: 'me', text: t, at: Date.now() }] }));
    setTimeout(() => update((s) => ({
      ...s,
      chat: [...s.chat, { from: 'admin', text: 'Thanks for your message — a DCK admin will get back to you shortly.', at: Date.now() }],
    })), 900);
  };
  return (
    <div className="border-t border-slate-200 px-2 pb-2">
      <p className="py-2 text-xs font-medium">Chat with the admins here:</p>
      <div className="h-48 space-y-2 overflow-y-auto rounded-t border border-slate-200 p-2">
        {chat.map((m, i) => (
          <div key={i} className={`flex ${m.from === 'me' ? 'justify-end' : ''}`}>
            <span className={`max-w-[80%] rounded px-2 py-1 text-xs ${m.from === 'me' ? 'bg-primary text-white' : 'bg-slate-100'}`}>{m.text}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 rounded-b border border-t-0 border-slate-200 p-1.5">
        <input
          className="flex-1 rounded border border-slate-300 px-2 py-2 text-sm outline-none focus:border-primary"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          aria-label="Message the admins"
        />
        <button onClick={send} className="p-1 text-slate-500 hover:text-primary" aria-label="Send"><Icon name="send" className="h-5 w-5" /></button>
      </div>
    </div>
  );
}

function ManualPayment({ open, defaultAmount, onClose, onSave }) {
  const [form, setForm] = useState({ method: 'M-Pesa Paybill', amount: '', reference: '' });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const amount = form.amount === '' ? defaultAmount : Number(form.amount);
  const valid = amount > 0 && form.reference.trim();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add your payment details"
      actions={<>
        <Button variant="text" onClick={onClose}>Cancel</Button>
        <Button disabled={!valid} onClick={() => {
          onSave({
            id: `m${Date.now()}`, date: new Date().toISOString(), method: form.method, amount,
            reference: form.reference.trim(), internalRef: '—', confirmed: false,
          });
          setForm({ method: 'M-Pesa Paybill', amount: '', reference: '' });
        }}>Submit</Button>
      </>}
    >
      <p className="mb-4 text-sm text-slate-500">Paid via Paybill or bank transfer? Record it here and an admin will confirm it.</p>
      <div className="space-y-4">
        <Field label="Method">
          <select className={inputCls} value={form.method} onChange={set('method')}>
            <option>M-Pesa Paybill</option><option>Bank Transfer</option>
          </select>
        </Field>
        <Field label="Amount (KES)">
          <input className={inputCls} type="number" min="1" value={form.amount} placeholder={String(defaultAmount)} onChange={set('amount')} />
        </Field>
        <Field label="Payment reference (M-Pesa code / bank ref)">
          <input className={inputCls} value={form.reference} onChange={set('reference')} placeholder="e.g. SJK3H2L9QP" />
        </Field>
      </div>
    </Dialog>
  );
}
