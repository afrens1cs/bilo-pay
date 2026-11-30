import * as React from 'react';
import { Section, Text } from '@react-email/components';
import { BigAmount, DetailRows, EmailShell, Footer, FooterLine, Header } from './components';
import { C } from './tokens';
import { cleanText, formatMoney } from './format';

export type CreditNoteEmailProps = {
  businessName: string;
  parentName?: string | null;
  creditNoteNo: string;
  amount: number;
  invoiceNo: string;
  reason?: string | null;
  cancelled: boolean;
  newBalance: number;
  excess?: number;
  excessTreatment?: 'refund' | 'credit' | string;
  currency?: string;
  logoUrl?: string;
};

export function CreditNoteEmail(p: CreditNoteEmailProps) {
  const currency = p.currency || 'KES';
  const reason = cleanText(p.reason);
  const excess = Number(p.excess) || 0;

  return (
    <EmailShell title={`Credit note ${p.creditNoteNo}`} logoUrl={p.logoUrl}
      preheader={`Credit note ${p.creditNoteNo}: ${formatMoney(p.amount, currency)} on invoice ${p.invoiceNo}`}>
      <Header eyebrow="Credit note" title={p.businessName}>
        <BigAmount label="Credit amount" amount={p.amount} currency={currency} />
      </Header>

      <Section className="px" style={{ padding: '28px 40px 0' }}>
        <Text style={{ margin: 0, fontSize: 15, lineHeight: '24px', color: C.ink }}>Dear {cleanText(p.parentName) || 'Parent'},</Text>
        <Text style={{ margin: '12px 0 0', fontSize: 15, lineHeight: '24px', color: C.ink }}>
          We have issued a credit note for <strong>{formatMoney(p.amount, currency)}</strong> on invoice {p.invoiceNo}{reason ? `: ${reason}` : ''}.
          {' '}{p.cancelled ? 'The invoice has been cancelled.' : <>The invoice now has a balance of <strong>{formatMoney(p.newBalance, currency)}</strong>.</>}
        </Text>
        {excess > 0 ? (
          <Text style={{ margin: '12px 0 0', fontSize: 15, lineHeight: '24px', color: C.ink }}>
            {p.excessTreatment === 'refund'
              ? <><strong>{formatMoney(excess, currency)}</strong> you had already paid will be refunded to you.</>
              : <><strong>{formatMoney(excess, currency)}</strong> you had already paid is held as credit and will be applied to your next invoice.</>}
          </Text>
        ) : null}
      </Section>

      <DetailRows rows={[
        { label: 'Credit note no.', value: p.creditNoteNo, mono: true },
        { label: 'Invoice no.', value: p.invoiceNo, mono: true },
        reason && { label: 'Reason', value: reason },
        p.cancelled
          ? { label: 'Invoice status', value: 'Cancelled' }
          : { label: 'New balance', value: formatMoney(p.newBalance, currency), color: p.newBalance <= 0 ? C.success : undefined },
      ]} />
      <Section style={{ padding: '0 0 24px' }} />

      <Footer>
        <FooterLine>Sent by BiloPay on behalf of {p.businessName}. Reply to this email with any questions.</FooterLine>
      </Footer>
    </EmailShell>
  );
}

CreditNoteEmail.PreviewProps = {
  businessName: 'Dance Centre Kenya',
  parentName: 'Jane Mwangi',
  creditNoteNo: 'CN-2026-0007',
  amount: 4500,
  invoiceNo: 'BH-2026-0055',
  reason: 'Dropped RAD exam',
  cancelled: false,
  newBalance: 15700,
  excess: 2000,
  excessTreatment: 'credit',
  currency: 'KES',
} satisfies Omit<CreditNoteEmailProps, 'logoUrl'>;

CreditNoteEmail.PreviewVariants = {
  cancelled: { cancelled: true, newBalance: 0, excess: 10000, excessTreatment: 'refund', reason: 'Student deferred to next term' },
} as Record<string, Partial<CreditNoteEmailProps>>;

export default CreditNoteEmail;
