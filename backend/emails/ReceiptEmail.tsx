import * as React from 'react';
import { Section, Text } from '@react-email/components';
import { BigAmount, Button, DetailRows, EmailShell, Footer, FooterLine, Header, ItemsBox, Pill } from './components';
import { C, FONT } from './tokens';
import { cleanText, formatDateTime, formatMoney, joinParts } from './format';

export type ReceiptEmailProps = {
  businessName: string;
  businessAddress?: string | null;
  businessPhone?: string | null;
  amount: number;
  currency?: string;
  paidAt: Date | string;
  mpesaReceiptNo: string;
  referenceLabel?: string;     // overrides the receipt-number label (e.g. 'Payment reference')
  invoiceNo?: string | null;   // absent for a payment with no invoice
  paidBy?: string | null;      // the parent / guardian
  description?: string | null; // what a no-invoice payment was for
  forLabel?: string;
  forValue?: string | null;
  paymentMethod?: string;
  totalInvoiceAmount?: number;
  items?: { description: string; amount: number }[];
  balanceDue?: number;
  // Payment detail (all optional).
  payerPhone?: string | null;    // masked, e.g. ••••5678
  paidTo?: string | null;        // e.g. "Paybill 4122761 · Acc. Amani Mwangi"
  subtotal?: number | null;
  discount?: number | null;
  credit?: number | null;
  creditNotes?: number | null;
  totalPaid?: number | null;     // paid towards the invoice so far, this payment included
  kraPin?: string | null;
  logoUrl?: string;
  receiptUrl?: string | null;   // printable receipt page (kept from the previous email)
};

export function ReceiptEmail(p: ReceiptEmailProps) {
  const currency = p.currency || 'KES';
  const invoiceNo = cleanText(p.invoiceNo);
  const balance = Math.max(0, Number(p.balanceDue) || 0);
  const paidInFull = balance <= 0;
  const description = cleanText(p.description);
  const kraPin = cleanText(p.kraPin);
  const forValue = cleanText(p.forValue);

  const money = (n: number | null | undefined) => formatMoney(n ?? 0, currency);
  const amount = Number(p.amount) || 0;
  const total = Number(p.totalInvoiceAmount) || 0;
  const creditNotes = Math.max(0, Number(p.creditNotes) || 0);
  const totalPaid = p.totalPaid != null ? Number(p.totalPaid) || 0 : Math.max(amount, total - balance);
  const paidBefore = Math.max(0, totalPaid - amount);
  const discount = Math.max(0, Number(p.discount) || 0);
  const credit = Math.max(0, Number(p.credit) || 0);
  const parent = cleanText(p.paidBy);

  return (
    <EmailShell title={`Payment receipt ${p.mpesaReceiptNo}`} logoUrl={p.logoUrl}
      preheader={`Payment received: ${money(amount)}${forValue ? ` for ${forValue}` : ''}${invoiceNo ? ` · invoice ${invoiceNo}` : ''}`}>
      <Header eyebrow="Official payment receipt" title={p.businessName} subtitle={joinParts([p.businessAddress, p.businessPhone])}>
        <BigAmount label="Amount paid" amount={amount} currency={currency} />
        <Pill>{!invoiceNo ? '✓ Payment received' : paidInFull ? '✓ Paid in full' : `Partial payment · ${money(balance)} left`}</Pill>
        <Text style={{ margin: '14px 0 0', fontSize: 13, lineHeight: '20px', color: C.onDark }}>{formatDateTime(p.paidAt)}</Text>
      </Header>

      <DetailRows rows={[
        { label: p.referenceLabel || (p.paymentMethod && !/m-?pesa/i.test(p.paymentMethod) ? 'Payment reference' : 'M-Pesa receipt no.'), value: p.mpesaReceiptNo, mono: true },
        invoiceNo && { label: 'Invoice no.', value: invoiceNo, mono: true },
        forValue && { label: cleanText(p.forLabel) || 'Student', value: forValue },
        parent && { label: 'Parent / guardian', value: parent },
        !invoiceNo && description && { label: 'Payment for', value: description },
        { label: 'Date paid', value: formatDateTime(p.paidAt) },
        { label: 'Payment method', value: cleanText(p.paymentMethod) || 'M-Pesa' },
        cleanText(p.paidTo) && { label: 'Paid to', value: cleanText(p.paidTo) },
        cleanText(p.payerPhone) && { label: 'Paid from', value: cleanText(p.payerPhone), mono: true },
        { label: 'Amount paid', value: money(amount) },
        invoiceNo && { label: 'Balance due', value: money(balance), color: paidInFull ? C.success : C.pendingFg },
      ]} />

      {invoiceNo ? (
        <ItemsBox title="Payment summary"
          items={(p.items || []).map((it) => ({ description: it.description, amount: money(it.amount), color: Number(it.amount) < 0 ? C.success : undefined }))}
          summary={[
            (discount > 0 || credit > 0 || creditNotes > 0) && p.subtotal != null && { label: 'Subtotal', value: money(p.subtotal) },
            discount > 0 && { label: 'Discount', value: money(-discount), color: C.success },
            credit > 0 && { label: 'Credit applied', value: money(-credit), color: C.success },
            creditNotes > 0 && { label: 'Credit notes', value: money(-creditNotes), color: C.success },
            { label: 'Total invoice amount', value: money(total), bold: true },
            paidBefore > 0 && { label: 'Paid before', value: money(-paidBefore), color: C.success },
            { label: 'This payment', value: money(-amount), color: C.success },
            paidBefore > 0 && { label: 'Total paid to date', value: money(totalPaid), bold: true },
          ]}
          total={{ label: 'Balance due', value: money(balance), color: paidInFull ? C.success : C.pendingFg }} />
      ) : null}

      {p.receiptUrl ? (
        <Section className="px" style={{ padding: '0 40px 32px' }}>
          <Button href={p.receiptUrl}>View &amp; print receipt →</Button>
        </Section>
      ) : null}

      <Footer>
        <FooterLine>This receipt was generated by BiloPay on behalf of {p.businessName}. Keep it as proof of payment.</FooterLine>
        {kraPin ? <FooterLine>KRA PIN: <span style={{ fontFamily: FONT.mono, color: C.ink }}>{kraPin}</span></FooterLine> : null}
      </Footer>
    </EmailShell>
  );
}

ReceiptEmail.PreviewProps = {
  businessName: 'Dance Centre Kenya',
  businessAddress: 'Marist Lane, Karen, Nairobi',
  businessPhone: '+254 700 000 000',
  amount: 24700,
  currency: 'KES',
  paidAt: new Date('2026-11-27T20:17:00Z'),
  mpesaReceiptNo: 'SKL4100117X',
  invoiceNo: 'BH-2026-0055',
  paidBy: 'Jane Mwangi',
  forLabel: 'Student',
  forValue: 'Amani Mwangi',
  paymentMethod: 'M-Pesa',
  paidTo: 'Paybill 4122761 · Acc. Amani Mwangi',
  payerPhone: '••••5678',
  totalInvoiceAmount: 24700,
  subtotal: 25700,
  discount: 1000,
  items: [
    { description: 'Dance Classes', amount: 18000 },
    { description: 'RAD Fees', amount: 4500 },
    { description: 'Dance Wear', amount: 3200 },
  ],
  balanceDue: 0,
  kraPin: 'P051234567Q',
  receiptUrl: 'https://example.com/api/invoices/abc/receipt',
} satisfies Omit<ReceiptEmailProps, 'logoUrl'>;

// Extra sample states for the preview route: /dev/emails/receipt?variant=partial
ReceiptEmail.PreviewVariants = {
  partial: { amount: 14700, balanceDue: 10000 },
  secondPayment: { amount: 10000, balanceDue: 0, totalPaid: 24700 },
  card: { paymentMethod: 'Card (Pesapal)', mpesaReceiptNo: 'a1b2c3d4-5e6f-4789-9abc-def012345678' },
  minimal: { businessAddress: null, businessPhone: 'null', kraPin: 'Null', forValue: null, paidBy: null, receiptUrl: null },
  noInvoice: { invoiceNo: null, items: [], totalInvoiceAmount: undefined, balanceDue: 0, description: 'Term 1 fees', receiptUrl: null },
} as Record<string, Partial<ReceiptEmailProps>>;

export default ReceiptEmail;
