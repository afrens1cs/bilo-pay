// CSV, Excel and PDF versions of a report (services/reports.buildReport).
// Every file is built from the same report object as the Reports screen.

const PDFDocument = require('pdfkit');
const { csvCell } = require('../lib/csv');
const { buildXlsx } = require('../lib/xlsx');

const REFUND_REASON = { duplicate: 'Duplicate payment', overpaid: 'Overpaid', cancelled_service: 'Service cancelled', customer_request: 'Customer request', other: 'Other' };
const REFUND_STATUS = { pending: 'To send', completed: 'Refunded', cancelled: 'Cancelled' };
const kes = (n) => { const v = Math.round(Number(n) || 0); return `${v < 0 ? '−' : ''}KES ${Math.abs(v).toLocaleString('en-KE')}`; };

function summaryRows(r) {
  const s = r.summary;
  return [
    ['Business', r.business.name],
    ['Period', `${r.range.from} to ${r.range.to}`],
    ['Generated', r.generatedAt.slice(0, 16).replace('T', ' ') + ' UTC'],
    [],
    ['', 'Count', 'Amount (KES)'],
    ['Collected (successful payments)', s.collected.count, s.collected.amount],
    ['  Matched to invoices', s.matched.count, s.matched.amount],
    ['  Not matched to an invoice', s.unmatched.count, s.unmatched.amount],
    ['Pending', s.pending.count, s.pending.amount],
    ['Failed / timed out', s.failed.count, s.failed.amount],
    ...(s.failed.archived?.count ? [['  Of which archived', s.failed.archived.count, s.failed.archived.amount]] : []),
    ['Refunded', s.refunded.count, s.refunded.amount],
    ['Refunds still to send', s.refunded.pendingCount, s.refunded.pendingAmount],
    ['Net collected', '', s.net],
    [],
    ['Invoices issued in period', s.invoiced.count, s.invoiced.amount],
    ['  Still outstanding on those', '', s.invoiced.outstanding],
  ];
}

const PAY_HEAD = ['Date', 'Time', 'Receipt', 'Phone', 'Method', 'Invoice', 'Status', 'Reason', 'Amount (KES)', 'Refunded (KES)'];
const payRow = (p) => [p.date, p.time, p.receipt, p.phone, p.method, p.invoiceNumber, p.statusLabel, p.reason, p.amount, p.refunded || 0];
const REF_HEAD = ['Date', 'Receipt', 'Invoice', 'Reason', 'Note', 'Status', 'Amount (KES)'];
const refRow = (x) => [x.date, x.receipt, x.invoiceNumber, REFUND_REASON[x.reason] || x.reason, x.note, REFUND_STATUS[x.status] || x.status, x.amount];

function toCsv(r) {
  const lines = [
    ...summaryRows(r),
    [],
    ['Payments'], PAY_HEAD, ...r.payments.map(payRow),
    [],
    ['Refunds'], REF_HEAD, ...r.refunds.map(refRow),
  ];
  // BOM so Excel opens UTF-8 (names, "•") correctly; cells are formula-safe.
  return '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function toXlsx(r) {
  return buildXlsx([
    { name: 'Summary', rows: summaryRows(r), widths: [34, 12, 16], headerRows: 0 },
    { name: 'Payments', rows: [PAY_HEAD, ...r.payments.map(payRow)], widths: [12, 7, 14, 11, 20, 16, 11, 30, 14, 14] },
    { name: 'Refunds', rows: [REF_HEAD, ...r.refunds.map(refRow)], widths: [12, 14, 16, 20, 30, 11, 14] },
  ]);
}

// One-page-per-section statement: business details, totals, then payments.
function toPdf(r) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `Statement ${r.range.from} to ${r.range.to}`, Author: 'BiloPay' } });
    const bufs = [];
    doc.on('data', (b) => bufs.push(b));
    doc.on('end', () => resolve(Buffer.concat(bufs)));
    doc.on('error', reject);
    const FOREST = '#0F3D2E', INK = '#14231C', MUTED = '#4A5A52', RULE = '#E3E0D3';
    const W = doc.page.width - 80;

    doc.rect(0, 0, doc.page.width, 92).fill(FOREST);
    doc.fill('#C8F169').font('Helvetica-Bold').fontSize(10).text('PAYMENT STATEMENT', 40, 24, { characterSpacing: 1.5 });
    doc.fill('#FFFFFF').fontSize(20).text(r.business.name, 40, 40, { width: W });
    doc.font('Helvetica').fontSize(10).text(`${r.range.from} to ${r.range.to}`, 40, 66);
    doc.fill(MUTED).fontSize(9);
    const details = [r.business.address, r.business.phone, r.business.email, r.business.kraPin && `KRA PIN ${r.business.kraPin}`,
      r.business.shortcode && `${r.business.accountType === 'till' ? 'Till' : 'Paybill'} ${r.business.shortcode}`].filter(Boolean).join('  ·  ');
    doc.text(details, 40, 106, { width: W });

    let y = 136;
    const s = r.summary;
    const lines = [
      ['Collected (successful payments)', s.collected.count, s.collected.amount, true],
      ['Matched to invoices', s.matched.count, s.matched.amount],
      ['Not matched to an invoice', s.unmatched.count, s.unmatched.amount],
      ['Pending', s.pending.count, s.pending.amount],
      ['Failed / timed out', s.failed.count, s.failed.amount],
      ...(s.failed.archived?.count ? [['Of which archived', s.failed.archived.count, s.failed.archived.amount]] : []),
      ['Refunded', s.refunded.count, -s.refunded.amount],
      ['Net collected', '', s.net, true],
    ];
    doc.fill(INK).font('Helvetica-Bold').fontSize(11).text('Summary', 40, y); y += 20;
    for (const [label, count, amount, bold] of lines) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fill(INK)
        .text(label, 40, y, { width: W - 200 })
        .text(count === '' ? '' : String(count), 40 + W - 200, y, { width: 60, align: 'right' })
        .text(kes(amount), 40 + W - 130, y, { width: 130, align: 'right' });
      y += 18;
      doc.moveTo(40, y - 4).lineTo(40 + W, y - 4).strokeColor(RULE).lineWidth(0.5).stroke();
    }
    doc.font('Helvetica').fontSize(9).fill(MUTED)
      .text(`Invoices issued in this period: ${s.invoiced.count} for ${kes(s.invoiced.amount)} (${kes(s.invoiced.outstanding)} still outstanding). Only successful payments count as collected.`, 40, y + 4, { width: W });
    y += 36;

    const cols = [
      { h: 'Date', w: 84, v: (p) => `${p.date} ${p.time || ''}` },
      { h: 'Receipt', w: 74, v: (p) => p.receipt || '—' },
      { h: 'Phone', w: 50, v: (p) => p.phone || '—' },
      { h: 'Invoice', w: 76, v: (p) => p.invoiceNumber || '—' },
      { h: 'Status', w: 130, v: (p) => (p.reason ? `${p.statusLabel}: ${p.reason}` : p.statusLabel) + (p.refunded ? ` (refunded ${kes(p.refunded)})` : '') },
      { h: 'Amount', w: W - 414, v: (p) => kes(p.amount), right: true },
    ];
    const header = () => {
      doc.font('Helvetica-Bold').fontSize(8).fill(MUTED);
      let x = 40;
      for (const c of cols) { doc.text(c.h.toUpperCase(), x, y, { width: c.w, align: c.right ? 'right' : 'left' }); x += c.w; }
      y += 14;
    };
    doc.fill(INK).font('Helvetica-Bold').fontSize(11).text(`Payments (${r.payments.length})`, 40, y); y += 20;
    header();
    for (const p of r.payments) {
      if (y > doc.page.height - 60) { doc.addPage(); y = 40; header(); }
      doc.font('Helvetica').fontSize(8).fill(INK);
      let x = 40;
      for (const c of cols) { doc.text(String(c.v(p)), x, y, { width: c.w - 4, height: 10, align: c.right ? 'right' : 'left', lineBreak: false, ellipsis: true }); x += c.w; }
      y += 14;
    }
    if (!r.payments.length) { doc.font('Helvetica').fontSize(9).fill(MUTED).text('No payments in this period.', 40, y); y += 14; }

    if (r.refunds.length) {
      y += 16;
      if (y > doc.page.height - 100) { doc.addPage(); y = 40; }
      doc.fill(INK).font('Helvetica-Bold').fontSize(11).text(`Refunds (${r.refunds.length})`, 40, y); y += 20;
      for (const x of r.refunds) {
        if (y > doc.page.height - 60) { doc.addPage(); y = 40; }
        doc.font('Helvetica').fontSize(8).fill(INK)
          .text(`${x.date}  ${x.receipt || '—'}  ${x.invoiceNumber || ''}  ${REFUND_REASON[x.reason] || x.reason}  ·  ${REFUND_STATUS[x.status]}`, 40, y, { width: W - 120, lineBreak: false, ellipsis: true })
          .text(kes(x.amount), 40 + W - 120, y, { width: 120, align: 'right' });
        y += 14;
      }
    }
    if (r.truncated) doc.font('Helvetica-Oblique').fontSize(8).fill(MUTED).text('This period has more payments than one statement can hold. Pick a shorter range.', 40, y + 10);

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // writing in the margin must not add a page
      doc.font('Helvetica').fontSize(8).fill(MUTED).text(`Generated by BiloPay · Page ${i + 1} of ${range.count}`, 40, doc.page.height - 30, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { toCsv, toXlsx, toPdf, REFUND_REASON };
