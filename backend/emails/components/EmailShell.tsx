import * as React from 'react';
import { Body, Container, Head, Html, Img, Preview, Section } from '@react-email/components';
import { C, FONT, WEB_FONTS } from '../tokens';

// @font-face for the three typefaces. Deliberately not React Email's <Font>: it
// also emits a global "* { font-family }" rule, so with three fonts the last one
// wins everywhere and nested text stops inheriting. Each element sets its own
// font-family inline (with Arial / Courier New fallbacks) instead.
const FONT_FACES = WEB_FONTS.map((f) => `
@font-face {
  font-family: '${f.family}';
  font-style: normal;
  font-weight: ${f.weight};
  mso-font-alt: '${f.fallback}';
  src: url(${f.url}) format('woff2');
}`).join('');

// Small-screen tweaks for clients that honour <style> (most mobile apps):
// tighter side padding and a smaller hero amount. Everything still works without it.
const RESPONSIVE_CSS = `
@media only screen and (max-width: 480px) {
  .px { padding-left: 20px !important; padding-right: 20px !important; }
  .hero { padding-top: 28px !important; padding-bottom: 28px !important; }
  .amount { font-size: 52px !important; }
  .card { border-radius: 20px !important; }
}`;

type Props = { title: string; preheader: string; logoUrl?: string; children: React.ReactNode };

// Cream page, 600px max, centred. BiloPay wordmark above a white card with a
// 1px sand border. Tables + inline styles only (React Email renders tables).
export function EmailShell({ title, preheader, logoUrl, children }: Props) {
  return (
    <Html lang="en" dir="ltr">
      <Head>
        <title>{title}</title>
        {/* Ask clients not to auto-darken; colours are chosen to survive it anyway
            (forest stays dark, lime stays bright, body text is near-black on white). */}
        <meta name="color-scheme" content="light only" />
        <meta name="supported-color-schemes" content="light only" />
        <style>{FONT_FACES + RESPONSIVE_CSS}</style>
      </Head>
      <Preview>{preheader}</Preview>
      <Body style={{ margin: 0, padding: 0, backgroundColor: C.cream, fontFamily: FONT.body, color: C.ink }}>
        <Container style={{ width: '100%', maxWidth: 600, margin: '0 auto', padding: '28px 12px 40px' }}>
          <Wordmark logoUrl={logoUrl} />
          <Section className="card" style={{ backgroundColor: C.card, border: `1px solid ${C.line}`, borderRadius: 24, overflow: 'hidden' }}>
            {children}
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

function Wordmark({ logoUrl }: { logoUrl?: string }) {
  return (
    <table role="presentation" cellPadding={0} cellSpacing={0} border={0} align="center" style={{ margin: '0 auto 18px' }}>
      <tbody>
        <tr>
          {logoUrl ? (
            <td style={{ paddingRight: 10, verticalAlign: 'middle' }}>
              <Img src={logoUrl} width="32" height="32" alt="BiloPay logo" style={{ display: 'block', borderRadius: 9, border: 0 }} />
            </td>
          ) : null}
          <td style={{ verticalAlign: 'middle', fontFamily: FONT.display, fontWeight: 800, fontSize: 20, lineHeight: '24px', color: C.forest, letterSpacing: '-0.01em' }}>
            BiloPay
          </td>
        </tr>
      </tbody>
    </table>
  );
}
