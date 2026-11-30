import * as React from 'react';
import { Section, Text } from '@react-email/components';
import { C } from '../tokens';

// Footer on #FAF8F2: the email's own lines, then "Secured by BiloPay".
export function Footer({ children }: { children?: React.ReactNode }) {
  return (
    <Section className="px" style={{ backgroundColor: C.footer, borderTop: `1px solid ${C.rule}`, padding: '24px 40px', textAlign: 'center' }}>
      {children}
      <Text style={{ margin: '12px 0 0', fontSize: 12, lineHeight: '18px', color: C.muted }}>
        Secured by <strong style={{ color: C.ink }}>BiloPay</strong>
      </Text>
    </Section>
  );
}

export function FooterLine({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <Text style={{ margin: '0 0 8px', fontSize: 12, lineHeight: '18px', color: C.muted, ...style }}>{children}</Text>;
}
