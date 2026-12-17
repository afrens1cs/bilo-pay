const PDFDocument = require('pdfkit');
const qrcode = require('qrcode-generator');

// Scan-to-pay QR (vector squares) for the invoice's short payment link.
function drawQr(doc, text, x, y, size, color = '#14231C') {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = size / (n + 2); // 1-module quiet zone each side
  doc.save().rect(x, y, size, size).fill('#ffffff');
  doc.fillColor(color);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.isDark(r, c)) doc.rect(x + (c + 1) * cell, y + (r + 1) * cell, cell + 0.05, cell + 0.05);
  }
  doc.fill().restore();
  doc.fillColor('#6b7280').font('Helvetica').fontSize(6.5).text('Scan to pay', x, y + size + 1, { width: size, align: 'center', lineBreak: false });
}
const shortPayLink = (invoice, paymentUrl) => {
  try { return invoice?.id ? `${new URL(paymentUrl).origin}/i/${invoice.id}` : paymentUrl; } catch { return paymentUrl; }
};

// Schools list students; other businesses show the invoice's reference.
// "Or pay on M-Pesa: Paybill 4122761 · Account: Amani Mwangi" (null without a shortcode).
function mpesaPayLine(biz, invoice) {
  const number = String(biz?.shortcode || '').trim();
  if (!number) return null;
  if (biz.accountType === 'till') return `Or pay on M-Pesa: Buy Goods till ${number}`;
  const student = (invoice?.students || []).map((x) => x && String(x.studentName || '').trim()).find(Boolean);
  return `Or pay on M-Pesa: Paybill ${number} · Account: ${biz.accountNumber || student || "student's full name"}`;
}

const forLabelOf = (invoice) => ((invoice.students || []).some((s) => s.studentName) ? 'Student(s)' : 'For');
const axios       = require('axios');

// ── Theme definitions ─────────────────────────────────────────────────────────

const THEMES = {
  modern:  { primary: '#16a34a', light: '#f0fdf4', headerTextDark: false },
  classic: { primary: '#1e3a5f', light: '#eff6ff', headerTextDark: false },
  minimal: { primary: '#111827', light: '#f9fafb', headerTextDark: true  },
};

function hexRgb(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtKES(n) {
  return `KES ${Number(n).toLocaleString('en-KE', { minimumFractionDigits: 0 })}`;
}

function fmtDate(v) {
  if (!v) return null;
  const d = v?.toDate ? v.toDate() : new Date(v);
  return isNaN(d.getTime()) ? null : d.toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' });
}

async function fetchImg(url) {
  if (!url) return null;
  try {
    const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 6000 });
    return Buffer.from(r.data);
  } catch {
    return null;
  }
}

// Rows between the line items and the total, so the arithmetic is visible:
// lines − discount − credits − paid so far = what's due now.
function adjustmentRows(invoice) {
  return [
    { label: 'Discount applied',  amount: Number(invoice.discountApplied || 0) },
    { label: 'Credit applied',    amount: Number(invoice.creditApplied || 0) },
    { label: 'Credit notes',      amount: Number(invoice.creditedAmount || 0) },
    { label: 'Paid to date',      amount: Number(invoice.amountPaid || 0) },
  ].filter((r) => r.amount > 0);
}

function totalDue(invoice) {
  const paid = Number(invoice.amountPaid || 0);
  return {
    label:  paid > 0 ? 'Balance Due' : 'Total Due',
    amount: Math.max(0, Number(invoice.amountDue || 0) - paid),
  };
}

// ── PDF generation entry point ────────────────────────────────────────────────

async function generateInvoicePdf({ biz, invoice, paymentUrl, layout = 'modern' }) {
  const theme    = THEMES[layout] || THEMES.modern;
  const logoImg  = await fetchImg(biz?.logoUrl);
  // Invoices created in the dashboard carry an issue date ('YYYY-MM-DD'); older ones use today.
  const issueDate = (invoice.issueDate ? new Date(`${invoice.issueDate}T09:00:00Z`) : new Date()).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' });
  const dueDate   = fmtDate(invoice.dueDate);
  const students  = (invoice.students || []).map((s) => s.studentName).filter(Boolean);
  if (!students.length && invoice.reference) students.push(invoice.reference);
  const lineItems = invoice.lineItems || [];
  const [pr, pg, pb] = hexRgb(theme.primary);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', margin: 0,
      info: { Title: `Invoice ${invoice.invoiceNumber}`, Author: biz?.name || 'BiloPay' },
    });

    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W  = doc.page.width;   // 595
    const M  = 50;               // horizontal margin
    const CW = W - M * 2;        // content width = 495

    if (layout === 'minimal') {
      buildMinimal({ doc, biz, invoice, theme, paymentUrl, logoImg, issueDate, dueDate, students, lineItems, W, M, CW, pr, pg, pb });
    } else if (layout === 'classic') {
      buildClassic({ doc, biz, invoice, theme, paymentUrl, logoImg, issueDate, dueDate, students, lineItems, W, M, CW, pr, pg, pb });
    } else {
      buildModern({ doc, biz, invoice, theme, paymentUrl, logoImg, issueDate, dueDate, students, lineItems, W, M, CW, pr, pg, pb });
    }

    doc.end();
  });
}

// ── Layout: Modern (green) ────────────────────────────────────────────────────

function buildModern({ doc, biz, invoice, theme, paymentUrl, logoImg, issueDate, dueDate, students, lineItems, W, M, CW, pr, pg, pb }) {
  let y = 0;
  const headerH = 110;

  // Header block
  doc.rect(0, 0, W, headerH).fill(theme.primary);

  // Logo top-right
  if (logoImg) {
    try { doc.image(logoImg, W - M - 70, 16, { fit: [70, 50], align: 'right', valign: 'center' }); } catch {}
  }

  // Business name
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(18)
    .text(biz?.name || 'BiloPay', M, 20, { width: logoImg ? CW - 90 : CW });

  if (biz?.address || biz?.phone) {
    const sub = [biz?.address, biz?.phone].filter(Boolean).join('  ·  ');
    doc.fillColor('rgba(255,255,255,0.75)').font('Helvetica').fontSize(9)
      .text(sub, M, doc.y + 3, { width: logoImg ? CW - 90 : CW });
  }

  y = headerH + 20;

  // Invoice number + dates
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text('INVOICE', M, y);
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(22).text(invoice.invoiceNumber, M, y + 10);

  doc.fillColor('#6b7280').font('Helvetica').fontSize(9).text('Issue date', W - M - 130, y, { width: 130, align: 'right' });
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(10).text(issueDate, W - M - 130, y + 12, { width: 130, align: 'right' });

  if (dueDate) {
    doc.fillColor('#6b7280').font('Helvetica').fontSize(9).text('Due date', W - M - 130, y + 30, { width: 130, align: 'right' });
    doc.fillColor('#dc2626').font('Helvetica-Bold').fontSize(10).text(dueDate, W - M - 130, y + 42, { width: 130, align: 'right' });
  }

  y = y + (dueDate ? 62 : 40) + 18;

  // Bill to box
  const billLines = [invoice.parentEmail, invoice.parentPhone].filter(Boolean);
  if (students.length) billLines.push(`${forLabelOf(invoice)}: ${students.join(', ')}`);
  const boxH = 20 + 18 + (billLines.length * 14) + 12;
  doc.rect(M, y, CW, boxH).fill(theme.light);
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text('PARENT / GUARDIAN', M + 14, y + 12);
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(12).text(invoice.parentName || '', M + 14, y + 24);
  let billY = y + 38;
  billLines.forEach((line) => {
    doc.fillColor('#6b7280').font('Helvetica').fontSize(9).text(line, M + 14, billY);
    billY += 14;
  });

  y += boxH + 22;

  // Table header
  doc.rect(M, y, CW, 26).fill(theme.primary);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9)
    .text('DESCRIPTION', M + 12, y + 9);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9)
    .text('AMOUNT', W - M - 75, y + 9, { width: 65, align: 'right' });
  y += 26;

  // Rows
  lineItems.forEach((item, i) => {
    const rH = 28;
    if (i % 2 === 0) doc.rect(M, y, CW, rH).fill('#f9fafb');
    doc.fillColor('#374151').font('Helvetica').fontSize(10)
      .text(String(item.description || ''), M + 12, y + 9, { width: CW - 95, lineBreak: false });
    doc.fillColor('#111827').font('Helvetica-Bold').fontSize(10)
      .text(fmtKES(item.amount), W - M - 75, y + 9, { width: 65, align: 'right' });
    y += rH;
  });

  for (const adj of adjustmentRows(invoice)) {
    doc.rect(M, y, CW, 28).fill('#f0fdf4');
    doc.fillColor('#16a34a').font('Helvetica').fontSize(10).text(adj.label, M + 12, y + 9, { width: CW - 95 });
    doc.fillColor('#16a34a').font('Helvetica-Bold').fontSize(10)
      .text(`- ${fmtKES(adj.amount)}`, W - M - 75, y + 9, { width: 65, align: 'right' });
    y += 28;
  }

  // Total
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  y += 1;
  doc.rect(M, y, CW, 40).fill(theme.light);
  doc.fillColor(theme.primary).font('Helvetica-Bold').fontSize(13).text(totalDue(invoice).label, M + 12, y + 13);
  doc.fillColor(theme.primary).font('Helvetica-Bold').fontSize(16)
    .text(fmtKES(totalDue(invoice).amount), W - M - 170, y + 11, { width: 160, align: 'right' });
  y += 40 + 30;

  // Payment button
  const btnW = 260, btnH = 40, btnX = W / 2 - btnW / 2;
  doc.rect(btnX, y, btnW, btnH).fill(theme.primary);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(13)
    .text('Pay Now', btnX, y + 14, { width: btnW, align: 'center' });
  doc.link(btnX, y, btnW, btnH, paymentUrl);
  drawQr(doc, shortPayLink(invoice, paymentUrl), btnX + btnW + 18, y - 16, 66);

  y += btnH + 8;
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(7)
    .text(shortPayLink(invoice, paymentUrl), M, y, { width: CW, align: 'center' });
  const payLine = mpesaPayLine(biz, invoice);
  if (payLine) {
    y += 12;
    doc.fillColor('#374151').font('Helvetica-Bold').fontSize(8).text(payLine, M, y, { width: CW, align: 'center' });
  }

  // Footer
  y += 20;
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  y += 10;
  if (biz?.kraPin) {
    doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text(`KRA PIN: ${biz.kraPin}`, M, y, { width: CW, align: 'center' });
    y += 12;
  }
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8)
    .text(`Generated by BiloPay on behalf of ${biz?.name || 'the school'}. Keep this as proof of invoice.`, M, y, { width: CW, align: 'center' });
}

// ── Layout: Classic (dark navy) ───────────────────────────────────────────────

function buildClassic({ doc, biz, invoice, theme, paymentUrl, logoImg, issueDate, dueDate, students, lineItems, W, M, CW, pr, pg, pb }) {
  let y = 0;
  const headerH = 120;

  // Header block
  doc.rect(0, 0, W, headerH).fill(theme.primary);

  // Logo top-left in header
  if (logoImg) {
    try { doc.image(logoImg, M, 16, { fit: [65, 45] }); } catch {}
  }

  const nameX = logoImg ? M + 75 : M;
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(17)
    .text(biz?.name || 'BiloPay', nameX, 20, { width: CW - (logoImg ? 75 : 0) });
  if (biz?.address || biz?.phone) {
    doc.fillColor('rgba(255,255,255,0.7)').font('Helvetica').fontSize(9)
      .text([biz?.address, biz?.phone].filter(Boolean).join('  ·  '), nameX, doc.y + 3, { width: CW - (logoImg ? 75 : 0) });
  }

  // Invoice info top-right in header
  doc.fillColor('rgba(255,255,255,0.6)').font('Helvetica').fontSize(8)
    .text('INVOICE NO.', W - M - 120, 18, { width: 120, align: 'right' });
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(14)
    .text(invoice.invoiceNumber, W - M - 120, 30, { width: 120, align: 'right' });
  if (dueDate) {
    doc.fillColor('rgba(255,255,255,0.6)').font('Helvetica').fontSize(8)
      .text('DUE DATE', W - M - 120, 52, { width: 120, align: 'right' });
    doc.fillColor('#fbbf24').font('Helvetica-Bold').fontSize(11)
      .text(dueDate, W - M - 120, 64, { width: 120, align: 'right' });
  }

  y = headerH + 20;

  // Bill to + issue date row
  const colW = CW * 0.55;
  doc.rect(M, y, colW, 75).fillOpacity(1).fill('#f8fafc');
  doc.fillColor('#94a3b8').font('Helvetica').fontSize(8).text('PARENT / GUARDIAN', M + 14, y + 12);
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(12).text(invoice.parentName || '', M + 14, y + 24);
  let bY = y + 39;
  [invoice.parentEmail, invoice.parentPhone, students.length ? `${forLabelOf(invoice)}: ${students.join(', ')}` : null]
    .filter(Boolean).forEach((line) => {
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text(line, M + 14, bY); bY += 13;
    });

  const col2X = M + colW + 10;
  const col2W = CW - colW - 10;
  doc.rect(col2X, y, col2W, 75).fill(theme.light);
  doc.fillColor('#94a3b8').font('Helvetica').fontSize(8).text('ISSUE DATE', col2X + 12, y + 12);
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text(issueDate, col2X + 12, y + 24);
  if (dueDate) {
    doc.fillColor('#94a3b8').font('Helvetica').fontSize(8).text('DUE DATE', col2X + 12, y + 44);
    doc.fillColor('#dc2626').font('Helvetica-Bold').fontSize(10).text(dueDate, col2X + 12, y + 56);
  }

  y += 75 + 22;

  // Table
  const colDesc = CW * 0.72;
  const colAmt  = CW - colDesc;
  doc.rect(M, y, CW, 26).fill('#0f172a');
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9).text('DESCRIPTION', M + 12, y + 9);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9)
    .text('AMOUNT', M + colDesc, y + 9, { width: colAmt - 12, align: 'right' });
  y += 26;

  lineItems.forEach((item, i) => {
    const rH = 28;
    doc.rect(M, y, CW, rH).fill(i % 2 === 0 ? '#f8fafc' : '#ffffff');
    doc.rect(M, y, CW, rH).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
    doc.fillColor('#334155').font('Helvetica').fontSize(10)
      .text(String(item.description || ''), M + 12, y + 9, { width: colDesc - 20, lineBreak: false });
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10)
      .text(fmtKES(item.amount), M + colDesc, y + 9, { width: colAmt - 12, align: 'right' });
    y += rH;
  });

  for (const adj of adjustmentRows(invoice)) {
    const rH = 28;
    doc.rect(M, y, CW, rH).fill('#f0fdf4');
    doc.fillColor('#16a34a').font('Helvetica').fontSize(10).text(adj.label, M + 12, y + 9, { width: colDesc - 20 });
    doc.fillColor('#16a34a').font('Helvetica-Bold').fontSize(10)
      .text(`- ${fmtKES(adj.amount)}`, M + colDesc, y + 9, { width: colAmt - 12, align: 'right' });
    y += rH;
  }

  // Total
  doc.rect(M, y, CW, 42).fill(theme.primary);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(13).text(totalDue(invoice).label.toUpperCase(), M + 12, y + 14);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(17)
    .text(fmtKES(totalDue(invoice).amount), M + colDesc, y + 12, { width: colAmt - 12, align: 'right' });
  y += 42 + 32;

  // Payment button
  const btnW = 260, btnH = 40, btnX = W / 2 - btnW / 2;
  doc.rect(btnX, y, btnW, btnH).fill(theme.primary);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(13)
    .text('Pay Now', btnX, y + 14, { width: btnW, align: 'center' });
  doc.link(btnX, y, btnW, btnH, paymentUrl);
  drawQr(doc, shortPayLink(invoice, paymentUrl), btnX + btnW + 18, y - 16, 66);

  y += btnH + 8;
  doc.fillColor('#94a3b8').font('Helvetica').fontSize(7)
    .text(shortPayLink(invoice, paymentUrl), M, y, { width: CW, align: 'center' });
  const payLine = mpesaPayLine(biz, invoice);
  if (payLine) {
    y += 12;
    doc.fillColor('#374151').font('Helvetica-Bold').fontSize(8).text(payLine, M, y, { width: CW, align: 'center' });
  }

  // Footer
  y += 20;
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
  y += 10;
  if (biz?.kraPin) {
    doc.fillColor('#94a3b8').font('Helvetica').fontSize(8).text(`KRA PIN: ${biz.kraPin}`, M, y, { width: CW, align: 'center' });
    y += 12;
  }
  doc.fillColor('#94a3b8').font('Helvetica').fontSize(8)
    .text(`Generated by BiloPay on behalf of ${biz?.name || 'the school'}.`, M, y, { width: CW, align: 'center' });
}

// ── Layout: Minimal (clean, no fills) ────────────────────────────────────────

function buildMinimal({ doc, biz, invoice, theme, paymentUrl, logoImg, issueDate, dueDate, students, lineItems, W, M, CW, pr, pg, pb }) {
  let y = M;

  // Logo + business name
  if (logoImg) {
    try { doc.image(logoImg, M, y, { fit: [55, 38] }); } catch {}
    doc.fillColor('#111827').font('Helvetica-Bold').fontSize(16).text(biz?.name || 'BiloPay', M + 65, y + 3, { width: CW - 65 });
    if (biz?.address || biz?.phone) {
      doc.fillColor('#6b7280').font('Helvetica').fontSize(9)
        .text([biz?.address, biz?.phone].filter(Boolean).join('  ·  '), M + 65, doc.y + 2, { width: CW - 65 });
    }
    y = Math.max(y + 50, doc.y + 8);
  } else {
    doc.fillColor('#111827').font('Helvetica-Bold').fontSize(18).text(biz?.name || 'BiloPay', M, y);
    if (biz?.address || biz?.phone) {
      doc.fillColor('#6b7280').font('Helvetica').fontSize(9)
        .text([biz?.address, biz?.phone].filter(Boolean).join('  ·  '), M, doc.y + 3);
    }
    y = doc.y + 10;
  }

  // Divider
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#d1d5db').lineWidth(1).stroke();
  y += 20;

  // Invoice number + dates (two-column)
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text('INVOICE', M, y);
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(20).text(invoice.invoiceNumber, M, y + 10);

  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text('ISSUE DATE', W - M - 130, y, { width: 130, align: 'right' });
  doc.fillColor('#374151').font('Helvetica').fontSize(10).text(issueDate, W - M - 130, y + 12, { width: 130, align: 'right' });
  if (dueDate) {
    doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text('DUE DATE', W - M - 130, y + 30, { width: 130, align: 'right' });
    doc.fillColor('#dc2626').font('Helvetica-Bold').fontSize(10).text(dueDate, W - M - 130, y + 42, { width: 130, align: 'right' });
  }

  y += (dueDate ? 62 : 38) + 20;

  // Bill to
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text('PARENT / GUARDIAN', M, y);
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(12).text(invoice.parentName || '', M, y + 12);
  let bY = y + 26;
  [invoice.parentEmail, invoice.parentPhone, students.length ? `${forLabelOf(invoice)}: ${students.join(', ')}` : null]
    .filter(Boolean).forEach((line) => {
      doc.fillColor('#6b7280').font('Helvetica').fontSize(9).text(line, M, bY); bY += 13;
    });

  y = bY + 20;

  // Table — minimal lines only
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#111827').lineWidth(0.5).stroke();
  y += 2;
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(8).text('DESCRIPTION', M, y + 6);
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(8)
    .text('AMOUNT', W - M - 80, y + 6, { width: 80, align: 'right' });
  y += 22;
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  y += 1;

  lineItems.forEach((item) => {
    const rH = 26;
    doc.fillColor('#374151').font('Helvetica').fontSize(10)
      .text(String(item.description || ''), M, y + 8, { width: CW - 90, lineBreak: false });
    doc.fillColor('#111827').font('Helvetica-Bold').fontSize(10)
      .text(fmtKES(item.amount), W - M - 80, y + 8, { width: 80, align: 'right' });
    y += rH;
    doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#f3f4f6').lineWidth(0.5).stroke();
  });

  for (const adj of adjustmentRows(invoice)) {
    const rH = 26;
    doc.fillColor('#16a34a').font('Helvetica').fontSize(10).text(adj.label, M, y + 8, { width: CW - 90 });
    doc.fillColor('#16a34a').font('Helvetica-Bold').fontSize(10)
      .text(`- ${fmtKES(adj.amount)}`, W - M - 80, y + 8, { width: 80, align: 'right' });
    y += rH;
    doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#f3f4f6').lineWidth(0.5).stroke();
  }

  y += 2;
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#111827').lineWidth(0.5).stroke();
  y += 2;

  // Total
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(14).text(totalDue(invoice).label, M, y + 12);
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(17)
    .text(fmtKES(totalDue(invoice).amount), W - M - 170, y + 10, { width: 170, align: 'right' });
  y += 45;

  // Payment — outlined button (minimalist)
  const btnW = 250, btnH = 38, btnX = W / 2 - btnW / 2;
  doc.rect(btnX, y, btnW, btnH).strokeColor('#111827').lineWidth(1.5).stroke();
  doc.fillColor('#111827').font('Helvetica-Bold').fontSize(12)
    .text('Pay Now', btnX, y + 13, { width: btnW, align: 'center' });
  doc.link(btnX, y, btnW, btnH, paymentUrl);
  drawQr(doc, shortPayLink(invoice, paymentUrl), btnX + btnW + 18, y - 16, 66);

  y += btnH + 8;
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(7)
    .text(shortPayLink(invoice, paymentUrl), M, y, { width: CW, align: 'center' });
  const payLine = mpesaPayLine(biz, invoice);
  if (payLine) {
    y += 12;
    doc.fillColor('#374151').font('Helvetica-Bold').fontSize(8).text(payLine, M, y, { width: CW, align: 'center' });
  }

  // Footer
  y += 22;
  doc.moveTo(M, y).lineTo(W - M, y).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  y += 10;
  if (biz?.kraPin) {
    doc.fillColor('#9ca3af').font('Helvetica').fontSize(8).text(`KRA PIN: ${biz.kraPin}`, M, y, { width: CW, align: 'center' });
    y += 12;
  }
  doc.fillColor('#9ca3af').font('Helvetica').fontSize(8)
    .text(`Generated by BiloPay on behalf of ${biz?.name || 'the school'}.`, M, y, { width: CW, align: 'center' });
}

module.exports = { generateInvoicePdf };
