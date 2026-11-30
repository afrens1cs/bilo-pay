import * as React from 'react';
import { Section, Text } from '@react-email/components';
import { BigAmount, Button, DetailRows, EmailShell, Footer, FooterLine, Header, ItemsBox, Pill } from './components';
import { C, FONT } from './tokens';
import { cleanText, formatDate, formatMoney, isPastDue, joinParts } from './format';

export type InvoiceEmailProps = {
  businessName: string;
  businessAddress?: string | null;
  businessPhone?: string | null;
  invoiceNo: string;
  amountDue: number;
  currency?: string;
  issueDate: Date | string;
  dueDate?: Date | string | null;
  billedTo: { name: string; email?: string | null; phone?: string | null };
  forLabel?: string;
  forValue?: string | null;
  items: { description: string; amount: number }[];
  partialPayments?: boolean;
  minimumPayment?: number | null;
  payUrl: string;              // built by the caller from APP_BASE_URL, never hardcoded
  kraPin?: string | null;
  logoUrl?: string;
  updated?: boolean;
  now?: Date;                  // for previews/tests; defaults to the send time
};

export function InvoiceEmail(p: InvoiceEmailProps) {
  const currency = p.currency || 'KES';
  const overdue = isPastDue(p.dueDate, p.now);
  const dueShort = formatDate(p.dueDate, 'short');
  const forValue = cleanText(p.forValue);
  const kraPin = cleanText(p.kraPin);
  const minimum = Number(p.minimumPayment) > 0 ? formatMoney(p.minimumPayment, currency) : '';

  return (
    <EmailShell title={`Invoice ${p.invoiceNo}`} logoUrl={p.logoUrl}
      preheader={`${p.updated ? 'Updated invoice' : 'Invoice'} ${p.invoiceNo} from ${p.businessName}: ${formatMoney(p.amountDue, currency)}${dueShort ? ` due ${dueShort}` : ''}`}>
      <Header eyebrow={p.updated ? 'Updated invoice from' : 'Invoice from'} title={p.businessName} subtitle={joinParts([p.businessAddress, p.businessPhone])}>
        <BigAmount label="Amount due" amount={p.amountDue} currency={currency} />
        {dueShort ? (overdue
          ? <Pill tone="overdue">Overdue · due {dueShort}</Pill>
          : <Pill>Due {dueShort}</Pill>) : null}
      </Header>

      <DetailRows rows={[
        { label: 'Invoice no.', value: p.invoiceNo, mono: true },
        { label: 'Billed to', value: p.billedTo.name },
        cleanText(p.billedTo.email) && { label: 'Email', value: cleanText(p.billedTo.email) },
        cleanText(p.billedTo.phone) && { label: 'Phone', value: cleanText(p.billedTo.phone), mono: true },
        forValue && { label: cleanText(p.forLabel) || 'For', value: forValue },
        { label: 'Issue date', value: formatDate(p.issueDate) },
        dueShort && { label: 'Due date', value: formatDate(p.dueDate), color: overdue ? C.overdueFg : undefined },
      ]} />

      <ItemsBox title="Items"
        items={(p.items || []).map((it) => ({ description: it.description, amount: formatMoney(it.amount, currency), color: Number(it.amount) < 0 ? C.success : undefined }))}
        total={{ label: 'Total due', value: formatMoney(p.amountDue, currency), large: true }} />

      <Section className="px" style={{ padding: '0 40px 32px' }}>
        <Button href={p.payUrl}>Pay with M-Pesa →</Button>
        <Text style={{ margin: '12px 0 0', fontSize: 13, lineHeight: '20px', color: C.muted, textAlign: 'center' }}>
          {p.partialPayments
            ? <>Partial payments accepted{minimum ? ` (minimum ${minimum})` : ''}. You will get an STK prompt on your phone.</>
            : 'You will get an STK prompt on your phone. Enter your M-Pesa PIN to pay.'}
        </Text>
      </Section>

      <Footer>
        <FooterLine>Button not working? Open your payment link:</FooterLine>
        <FooterLine style={{ fontFamily: FONT.mono, fontSize: 11, color: C.ink, wordBreak: 'break-all', margin: '0 0 14px' }}>
          <a href={p.payUrl} style={{ color: C.ink, textDecoration: 'underline' }}>{p.payUrl}</a>
        </FooterLine>
        <FooterLine>This invoice was sent by BiloPay on behalf of {p.businessName}.</FooterLine>
        {kraPin ? <FooterLine>KRA PIN: <span style={{ fontFamily: FONT.mono, color: C.ink }}>{kraPin}</span></FooterLine> : null}
      </Footer>
    </EmailShell>
  );
}

InvoiceEmail.PreviewProps = {
  businessName: 'Dance Centre Kenya',
  businessAddress: 'Marist Lane, Karen, Nairobi',
  businessPhone: '+254 700 000 000',
  invoiceNo: 'BH-2026-0055',
  amountDue: 24700,
  currency: 'KES',
  issueDate: new Date('2026-11-20T09:00:00Z'),
  dueDate: new Date('2026-12-05T09:00:00Z'),
  billedTo: { name: 'Jane Mwangi', email: 'jane@example.com', phone: '0712 345 678' },
  forLabel: 'For',
  forValue: 'Amani Mwangi',
  items: [
    { description: 'Dance Classes', amount: 18000 },
    { description: 'RAD Fees', amount: 4500 },
    { description: 'Dance Wear', amount: 3200 },
    { description: 'Discount', amount: -1000 },
  ],
  partialPayments: true,
  minimumPayment: 5000,
  payUrl: 'https://pay.bilopay.example/pay?businessId=DEMO&invoiceId=abc123&amount=24700&description=BH-2026-0055',
  kraPin: 'P051234567Q',
  now: new Date('2026-11-28T09:00:00Z'),
} satisfies Omit<InvoiceEmailProps, 'logoUrl'>;

// Extra sample states for the preview route: /dev/emails/invoice?variant=overdue
InvoiceEmail.PreviewVariants = {
  overdue: { dueDate: new Date('2026-11-26T09:00:00Z') },
  minimal: { businessAddress: null, businessPhone: null, billedTo: { name: 'Peter Otieno', email: 'null', phone: null }, forValue: null, dueDate: null, kraPin: 'NULL', partialPayments: false },
} as Record<string, Partial<InvoiceEmailProps>>;

export default InvoiceEmail;
