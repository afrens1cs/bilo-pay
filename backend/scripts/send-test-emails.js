// Send the sample invoice + receipt emails to one address through the real
// Brevo sendMail(), using each template's preview data.
//
//   npm run email:test -- you@example.com            # invoice + receipt
//   npm run email:test -- you@example.com --all      # all four templates
//   npm run email:test -- --dry-run                  # render only: writes emails/dist/*.html
//
// Needs BREVO_API_KEY and a verified BREVO_SENDER_EMAIL in .env. Images load in a
// real inbox only when APP_BASE_URL is a public https URL (prod, or ngrok locally).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { sendMail } = require('../src/services/email');
const t = require('../emails/dist/index.cjs');

const args = process.argv.slice(2);
const to = args.find((a) => a.includes('@'));
const dryRun = args.includes('--dry-run');
const names = args.includes('--all') ? ['invoice', 'receipt', 'reminder', 'creditNote'] : ['invoice', 'receipt'];

if (!dryRun && !to) { console.error('Usage: npm run email:test -- you@example.com [--all] | --dry-run'); process.exit(1); }
if (!dryRun && !process.env.BREVO_API_KEY) { console.error('BREVO_API_KEY is not set in .env, so nothing can be sent. Try --dry-run.'); process.exit(1); }

(async () => {
  const logoUrl = t.assetUrl(process.env.APP_BASE_URL, 'assets/bilopay-mark@2x.png') || undefined;
  for (const name of names) {
    const Template = t.templates[name];
    const { html, text } = await t.renderEmail(Template, { ...Template.PreviewProps, logoUrl });
    if (dryRun) {
      const file = path.join(__dirname, '..', 'emails', 'dist', `${name}.html`);
      fs.writeFileSync(file, html);
      console.log(`[email:test] wrote ${path.relative(process.cwd(), file)} (${text.length} chars of plain text)`);
      continue;
    }
    await sendMail({ from: '"BiloPay test" <test@bilopay>', to, subject: `[Test] BiloPay ${name} email`, html, text });
    console.log(`[email:test] sent ${name} to ${to}`);
  }
})().catch((e) => { console.error('[email:test] failed:', e.response?.data || e.message); process.exit(1); });
