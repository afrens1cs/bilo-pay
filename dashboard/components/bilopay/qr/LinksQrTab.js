'use client';
import { useMemo, useState } from 'react';
import PaymentLinkCard from '../PaymentLinkCard';
import { qrSvg, svgToPng, downloadBlob, printQrSheet } from './qrSvg';

// Links and QR: the business's payment link and a scan-to-pay QR code with
// downloads (SVG / PNG) and a clean print layout.
export default function LinksQrTab({ biz, paymentUrl, showToast }) {
  const [busy, setBusy] = useState(false);
  const svg = useMemo(() => (paymentUrl ? qrSvg(paymentUrl, { size: 320, title: `Scan to pay ${biz?.name || ''}` }) : ''), [paymentUrl, biz?.name]);
  const name = biz?.name || 'Your business';
  const payLabel = biz?.shortcode ? (biz.accountType === 'till' ? `Or pay to Till ${biz.shortcode}` : `Or pay to Paybill ${biz.shortcode}${biz.accountNumber ? `, Account No. ${biz.accountNumber}` : ', Account No.: STUDENT’S FULL NAME'}`) : null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bilopay';

  async function png() {
    setBusy(true);
    try { downloadBlob(await svgToPng(qrSvg(paymentUrl, { size: 1024 }), 1024), `${slug}-scan-to-pay.png`); }
    catch (e) { showToast(e.message, 'error'); }
    finally { setBusy(false); }
  }
  function svgFile() { downloadBlob(new Blob([qrSvg(paymentUrl, { size: 1024 })], { type: 'image/svg+xml' }), `${slug}-scan-to-pay.svg`); }
  function print() {
    try { printQrSheet({ svg: qrSvg(paymentUrl, { size: 600 }), businessName: name, payLabel, url: paymentUrl }); }
    catch (e) { showToast(e.message, 'error'); }
  }

  const btn = 'inline-flex min-h-11 items-center justify-center rounded-[14px] px-4 text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime';
  if (!paymentUrl) return <p role="alert" className="rounded-[20px] bg-failed-bg/60 px-5 py-4 text-sm text-failed-fg">Your payment link isn’t available yet. Finish M-Pesa setup in Settings.</p>;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-6">
        <PaymentLinkCard url={paymentUrl} onCopied={() => showToast('Payment link copied to clipboard')} />
        <section className="rounded-[24px] border border-line bg-card p-7">
          <h2 className="font-display text-2xl font-extrabold text-ink">Where to use it</h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[15px] text-muted">
            <li>Print the QR and put it at your front desk or on receipts.</li>
            <li>Add the PNG to posters, WhatsApp status or your website.</li>
            <li>Every invoice PDF also has its own QR for that invoice.</li>
          </ul>
        </section>
      </div>

      <section aria-labelledby="qr-title" className="rounded-[24px] border border-line bg-card p-7 text-center">
        <h2 id="qr-title" className="font-display text-2xl font-extrabold text-ink">Scan to pay</h2>
        <p className="mt-1 text-[15px] text-muted">Customers scan with their phone camera and pay with M-Pesa.</p>
        <div className="mx-auto mt-5 w-full max-w-[320px] rounded-[20px] border border-line bg-white p-3 [&_svg]:h-auto [&_svg]:w-full"
          dangerouslySetInnerHTML={{ __html: svg }} />
        <p className="mt-3 font-display text-lg font-extrabold text-ink">{name}</p>
        {payLabel && <p className="text-sm text-muted">{payLabel}</p>}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={print} className={`${btn} bg-forest text-lime hover:bg-forest-2`}>Print QR</button>
          <button type="button" onClick={png} disabled={busy} className={`${btn} border border-line text-ink hover:border-forest disabled:opacity-50`}>{busy ? 'Preparing…' : 'Download PNG'}</button>
          <button type="button" onClick={svgFile} className={`${btn} border border-line text-ink hover:border-forest`}>Download SVG</button>
        </div>
      </section>
    </div>
  );
}

// Small Overview card: QR preview + Print.
export function ScanToPayCard({ biz, paymentUrl, onOpen, showToast }) {
  const svg = useMemo(() => (paymentUrl ? qrSvg(paymentUrl, { size: 120, title: 'Scan to pay' }) : ''), [paymentUrl]);
  if (!paymentUrl) return null;
  function print() {
    try {
      const payLabel = biz?.shortcode ? (biz.accountType === 'till' ? `Or pay to Till ${biz.shortcode}` : `Or pay to Paybill ${biz.shortcode}${biz.accountNumber ? `, Account No. ${biz.accountNumber}` : ', Account No.: STUDENT’S FULL NAME'}`) : null;
      printQrSheet({ svg: qrSvg(paymentUrl, { size: 600 }), businessName: biz?.name || 'Your business', payLabel, url: paymentUrl });
    } catch (e) { showToast?.(e.message, 'error'); }
  }
  return (
    <section aria-labelledby="scan-card-title" className="flex min-w-0 flex-[2_1_280px] items-center gap-5 rounded-[24px] border border-line bg-card p-6">
      <div className="h-[104px] w-[104px] shrink-0 [&_svg]:h-full [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
      <div className="min-w-0">
        <h2 id="scan-card-title" className="font-display text-xl font-extrabold text-ink">Scan to pay</h2>
        <p className="mt-0.5 text-sm text-muted">Put it on your counter or posters.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={print} className="inline-flex min-h-11 items-center rounded-[12px] bg-forest px-4 text-sm font-bold text-lime hover:bg-forest-2">Print QR</button>
          <button type="button" onClick={onOpen} className="inline-flex min-h-11 items-center rounded-[12px] px-3 text-sm font-bold text-forest underline">More options</button>
        </div>
      </div>
    </section>
  );
}
