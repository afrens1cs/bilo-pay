import * as React from 'react';
import { Section } from '@react-email/components';
import { C, FONT } from '../tokens';
import { Eyebrow } from './Header';

type Item = { description: string; amount: React.ReactNode; color?: string };
type Total = { label: string; value: React.ReactNode; color?: string; large?: boolean };

// Cream box (radius 18): title, item rows, a divider, then the total line.
export function ItemsBox({ title, items, total }: { title: string; items: Item[]; total?: Total }) {
  return (
    <Section className="px" style={{ padding: '12px 40px 32px' }}>
      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} border={0} bgcolor={C.cream} style={{ backgroundColor: C.cream, borderRadius: 18 }}>
        <tbody>
          <tr>
            <td style={{ padding: '20px 22px' }}>
              <Eyebrow>{title}</Eyebrow>
              <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} border={0} style={{ marginTop: 8 }}>
                <tbody>
                  {items.map((it, i) => (
                    <tr key={i}>
                      <td style={{ padding: '8px 12px 8px 0', fontSize: 14, lineHeight: '20px', color: it.color || C.ink, wordBreak: 'break-word' }}>{it.description}</td>
                      <td style={{ padding: '8px 0', fontSize: 14, lineHeight: '20px', color: it.color || C.ink, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: it.color ? 700 : 400 }}>{it.amount}</td>
                    </tr>
                  ))}
                  {total ? (
                    <tr>
                      <td style={{ paddingTop: 12, borderTop: `1px solid ${C.line}`, fontSize: 14, lineHeight: '20px', fontWeight: 700, color: C.ink, verticalAlign: 'bottom' }}>
                        {total.label}
                      </td>
                      <td style={{ paddingTop: 12, borderTop: `1px solid ${C.line}`, textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'bottom',
                        fontFamily: total.large ? FONT.display : FONT.body, fontWeight: total.large ? 800 : 700,
                        fontSize: total.large ? 24 : 15, lineHeight: total.large ? '28px' : '20px', color: total.color || C.ink }}>
                        {total.value}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </td>
          </tr>
        </tbody>
      </table>
    </Section>
  );
}
