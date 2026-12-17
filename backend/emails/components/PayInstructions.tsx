import * as React from 'react';
import { Section } from '@react-email/components';
import { C, FONT } from '../tokens';
import { Eyebrow } from './Header';

export type PayDetails = {
  method: 'paybill' | 'till';
  number: string;          // Paybill or Till number
  account?: string | null; // Paybill account number (e.g. the student's full name)
};

// "Pay on M-Pesa directly": Lipa na M-Pesa steps for parents who don't use the link.
export function PayInstructions({ pay, amount }: { pay: PayDetails; amount?: string }) {
  const rows: [string, string][] = pay.method === 'till'
    ? [['Buy Goods till no.', pay.number]]
    : [['Paybill no.', pay.number], ...(pay.account ? [['Account no.', pay.account] as [string, string]] : [])];
  if (amount) rows.push(['Amount', amount]);
  return (
    <Section className="px" style={{ padding: '0 40px 28px' }}>
      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} border={0} style={{ border: `1px solid ${C.line}`, borderRadius: 18 }}>
        <tbody>
          <tr>
            <td style={{ padding: '18px 22px' }}>
              <Eyebrow>Or pay on M-Pesa directly</Eyebrow>
              <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} border={0} style={{ marginTop: 6 }}>
                <tbody>
                  {rows.map(([k, v]) => (
                    <tr key={k}>
                      <td style={{ padding: '6px 12px 6px 0', fontSize: 14, lineHeight: '20px', color: C.muted }}>{k}</td>
                      <td style={{ padding: '6px 0', fontSize: 14, lineHeight: '20px', fontWeight: 700, color: C.ink, textAlign: 'right', fontFamily: k === 'Amount' ? FONT.body : FONT.mono, wordBreak: 'break-word' }}>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </td>
          </tr>
        </tbody>
      </table>
    </Section>
  );
}
