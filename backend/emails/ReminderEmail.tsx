import * as React from 'react';
import { Section, Text } from '@react-email/components';
import { BigAmount, Button, DetailRows, EmailShell, Footer, FooterLine, Header, Pill } from './components';
import { C, FONT } from './tokens';
import { formatDate, formatMoney } from './format';

export type ReminderEmailProps = {
  businessName: string;
  invoiceNo: string;
  billedTo: string;
  balance: number;
  currency?: string;
  dueDate?: Date | string | null;
  diffDays: number;           // days until due (negative = overdue), as computed by the reminder job
  payUrl: string;
  logoUrl?: string;
  unsubscribeUrl?: string | null; // "Stop reminders" link (signed, per customer)
};

export function ReminderEmail(p: ReminderEmailProps) {
  const currency = p.currency || 'KES';
  const overdue = p.diffDays < 0;
  const today = p.diffDays === 0;
  const n = Math.abs(p.diffDays);
  const days = `${n} day${n === 1 ? '' : 's'}`;

  return (
    <EmailShell title="Payment reminder" logoUrl={p.logoUrl}
      preheader={overdue
        ? `Invoice ${p.invoiceNo} is ${days} overdue: ${formatMoney(p.balance, currency)} to pay`
        : today ? `Invoice ${p.invoiceNo} is due today: ${formatMoney(p.balance, currency)}`
        : `Invoice ${p.invoiceNo} is due in ${days}: ${formatMoney(p.balance, currency)}`}>
      <Header eyebrow="Payment reminder" title={p.businessName}>
        <BigAmount label="Amount due" amount={p.balance} currency={currency} />
        {overdue ? <Pill tone="overdue">Overdue · {days}</Pill> : today ? <Pill>Due today</Pill> : <Pill>Due in {days}</Pill>}
      </Header>

      <Section className="px" style={{ padding: '24px 40px 0' }}>
        <Text style={{ margin: 0, fontSize: 15, lineHeight: '24px', color: C.ink }}>
          {overdue
            ? <>This invoice is <strong>{days} overdue</strong>. Please settle it as soon as possible.</>
            : today ? <>This invoice is <strong>due today</strong>. Please pay before the end of the day.</>
            : <>This invoice is due <strong>in {days}</strong>. Please pay before the deadline.</>}
        </Text>
      </Section>

      <DetailRows rows={[
        { label: 'Invoice no.', value: p.invoiceNo, mono: true },
        { label: 'Billed to', value: p.billedTo },
        p.dueDate && { label: 'Due date', value: formatDate(p.dueDate), color: overdue ? C.overdueFg : undefined },
      ]} />

      <Section className="px" style={{ padding: '16px 40px 32px' }}>
        <Button href={p.payUrl}>Pay with M-Pesa →</Button>
      </Section>

      <Footer>
        <FooterLine>Button not working? Open your payment link:</FooterLine>
        <FooterLine style={{ fontFamily: FONT.mono, fontSize: 11, color: C.ink, wordBreak: 'break-all', margin: '0 0 14px' }}>
          <a href={p.payUrl} style={{ color: C.ink, textDecoration: 'underline' }}>{p.payUrl}</a>
        </FooterLine>
        <FooterLine>Questions? Reply to this email or contact {p.businessName}.</FooterLine>
        {p.unsubscribeUrl && (
          <FooterLine>
            Don’t want payment reminders? <a href={p.unsubscribeUrl} style={{ color: C.ink, textDecoration: 'underline' }}>Stop reminders</a>
          </FooterLine>
        )}
      </Footer>
    </EmailShell>
  );
}

ReminderEmail.PreviewProps = {
  businessName: 'Dance Centre Kenya',
  invoiceNo: 'BH-2026-0055',
  billedTo: 'Jane Mwangi',
  balance: 14700,
  currency: 'KES',
  dueDate: new Date('2026-11-20T09:00:00Z'),
  diffDays: -8,
  payUrl: 'https://pay.bilopay.example/pay?businessId=DEMO&invoiceId=abc123',
  unsubscribeUrl: 'https://pay.bilopay.example/api/unsubscribe?t=demo',
} satisfies Omit<ReminderEmailProps, 'logoUrl'>;

ReminderEmail.PreviewVariants = {
  soon: { diffDays: 3, dueDate: new Date('2026-12-01T09:00:00Z') },
  today: { diffDays: 0, dueDate: new Date('2026-11-28T09:00:00Z') },
} as Record<string, Partial<ReminderEmailProps>>;

export default ReminderEmail;
