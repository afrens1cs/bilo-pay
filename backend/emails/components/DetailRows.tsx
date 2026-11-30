import * as React from 'react';
import { Section } from '@react-email/components';
import { C, FONT } from '../tokens';

export type Detail = { label: string; value: React.ReactNode; mono?: boolean; color?: string } | null | false | undefined;

// Label (muted, left) / value (bold, right) rows divided by 1px rules.
// Falsy entries are skipped, so optional rows are just `cond && {...}`.
export function DetailRows({ rows }: { rows: Detail[] }) {
  const list = rows.filter(Boolean) as Exclude<Detail, null | false | undefined>[];
  return (
    <Section className="px" style={{ padding: '12px 40px 8px' }}>
      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} border={0}>
        <tbody>
          {list.map((r, i) => {
            const border = i < list.length - 1 ? `1px solid ${C.rule}` : 'none';
            return (
              <tr key={r.label}>
                <td style={{ padding: '13px 16px 13px 0', borderBottom: border, fontSize: 14, lineHeight: '20px', color: C.muted, verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                  {r.label}
                </td>
                <td style={{ padding: '13px 0', borderBottom: border, fontSize: 14, lineHeight: '20px', fontWeight: 700, color: r.color || C.ink, textAlign: 'right', verticalAlign: 'top', wordBreak: 'break-word', fontFamily: r.mono ? FONT.mono : FONT.body }}>
                  {r.value}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}
