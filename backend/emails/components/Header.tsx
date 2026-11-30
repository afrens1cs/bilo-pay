import * as React from 'react';
import { Section, Text } from '@react-email/components';
import { C, FONT } from '../tokens';
import { formatNumber } from '../format';

type HeaderProps = { eyebrow: string; title: string; subtitle?: string; children?: React.ReactNode };

// Forest header block, centred: eyebrow, business name, "address · phone", then
// whatever the email puts under it (amount, pill, date).
export function Header({ eyebrow, title, subtitle, children }: HeaderProps) {
  return (
    <Section className="px hero" style={{ backgroundColor: C.forest, padding: '36px 40px 34px', textAlign: 'center' }}>
      <Eyebrow onDark>{eyebrow}</Eyebrow>
      <Text style={{ margin: '8px 0 0', fontFamily: FONT.display, fontWeight: 800, fontSize: 24, lineHeight: '30px', color: '#FFFFFF' }}>
        {title}
      </Text>
      {subtitle ? (
        <Text style={{ margin: '6px 0 0', fontSize: 13, lineHeight: '20px', color: C.onDark }}>{subtitle}</Text>
      ) : null}
      {children}
    </Section>
  );
}

export function Eyebrow({ children, onDark = false, style }: { children: React.ReactNode; onDark?: boolean; style?: React.CSSProperties }) {
  return (
    <Text style={{ margin: 0, fontSize: 12, lineHeight: '16px', letterSpacing: '0.14em', textTransform: 'uppercase', fontWeight: 700, color: onDark ? C.onDark : C.muted, ...style }}>
      {children}
    </Text>
  );
}

// Huge lime amount with a small white currency prefix (on forest).
export function BigAmount({ label, amount, currency }: { label: string; amount: number; currency: string }) {
  return (
    <>
      <Eyebrow onDark style={{ marginTop: 28 }}>{label}</Eyebrow>
      <Text style={{ margin: '10px 0 0', fontFamily: FONT.display, fontWeight: 800, lineHeight: '1', color: C.lime }}>
        <span style={{ fontSize: 22, color: '#FFFFFF', verticalAlign: 'top', lineHeight: '30px' }}>{currency}</span>
        {' '}
        <span className="amount" style={{ fontSize: 72, color: C.lime, letterSpacing: '-0.02em' }}>{formatNumber(amount)}</span>
      </Text>
    </>
  );
}

// Lime-outlined pill (on forest), or a red overdue chip.
export function Pill({ children, tone = 'lime' }: { children: React.ReactNode; tone?: 'lime' | 'overdue' }) {
  const style: React.CSSProperties = tone === 'overdue'
    ? { backgroundColor: C.overdueBg, color: C.overdueFg, border: `2px solid ${C.overdueBg}` }
    : { color: C.lime, border: `2px solid ${C.lime}` };
  return (
    <Text style={{ margin: '20px 0 0' }}>
      <span style={{ display: 'inline-block', borderRadius: 999, padding: '7px 16px', fontSize: 12, lineHeight: '16px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', ...style }}>
        {children}
      </span>
    </Text>
  );
}
