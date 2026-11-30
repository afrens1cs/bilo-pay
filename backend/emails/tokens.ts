// Forest & Lime tokens for emails. Plain hex values only: no CSS variables in email.
export const C = {
  forest: '#0D2B22',
  lime: '#C8F169',
  cream: '#F3F0E8',
  card: '#FFFFFF',
  line: '#E3DECF',
  rule: '#ECE8DB',
  footer: '#FAF8F2',
  ink: '#0D2B22',
  muted: '#5B6B63',          // 5.4:1 on white, 4.8:1 on cream
  onDark: '#B9C9C0',         // muted text on forest (≈8:1)
  success: '#245511',
  overdueBg: '#FFD9D1',
  overdueFg: '#9B1C0E',
  pendingBg: '#FFE7B0',
  pendingFg: '#7A4B00',
} as const;

// Web fonts load where supported (Apple Mail, iOS, some Android); everything
// else falls back to Arial / Courier New, and the layout is built to work there.
export const FONT = {
  display: "'Bricolage Grotesque', Arial, Helvetica, sans-serif",
  body: "'DM Sans', Arial, Helvetica, sans-serif",
  mono: "'JetBrains Mono', 'Courier New', Courier, monospace",
} as const;

export const WEB_FONTS = [
  { family: 'Bricolage Grotesque', weight: 800, url: 'https://fonts.gstatic.com/s/bricolagegrotesque/v9/3y9U6as8bTXq_nANBjzKo3IeZx8z6up5BeSl5jBNz_19PpbpMXuECpwUxJBOm_OJWiaaD30YfKfjZZoLvZvl-Molsg.woff2', fallback: 'Arial' },
  { family: 'DM Sans', weight: 400, url: 'https://fonts.gstatic.com/s/dmsans/v17/rP2Yp2ywxg089UriI5-g4vlH9VoD8Cmcqbu0-K4.woff2', fallback: 'Arial' },
  { family: 'DM Sans', weight: 700, url: 'https://fonts.gstatic.com/s/dmsans/v17/rP2Yp2ywxg089UriI5-g4vlH9VoD8Cmcqbu0-K4.woff2', fallback: 'Arial' },
  { family: 'JetBrains Mono', weight: 500, url: 'https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbY2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8-qxTOlOV.woff2', fallback: 'Courier New' },
] as const;
