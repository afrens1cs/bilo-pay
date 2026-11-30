// Dev-only email preview: GET /dev/emails, /dev/emails/:name, /dev/emails/:name?format=text
// Rebuilds the templates on every request, so edits show on refresh.
// Mounted only when not in production (see server.js).
const express = require('express');
const { buildEmails, OUTFILE } = require('../../scripts/build-emails');

const router = express.Router();

async function loadTemplates() {
  await buildEmails();
  delete require.cache[require.resolve(OUTFILE)];
  return require(OUTFILE);
}

router.get('/', async (_req, res, next) => {
  try {
    const { templates } = await loadTemplates();
    const links = Object.keys(templates).map((n) =>
      `<li><a href="/dev/emails/${n}">${n}</a> · <a href="/dev/emails/${n}?format=text">plain text</a></li>`).join('');
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Email previews</title>
      <body style="font-family:system-ui;padding:32px"><h1>Email previews</h1><ul>${links}</ul>
      <p>Sample data comes from each template's <code>PreviewProps</code>. Add <code>?variant=…</code> where a template documents variants.</p></body>`);
  } catch (err) { next(err); }
});

router.get('/:name', async (req, res, next) => {
  try {
    const mod = await loadTemplates();
    const Template = mod.templates[req.params.name];
    if (!Template) return res.status(404).type('text').send(`No template "${req.params.name}"`);
    const origin = `${req.protocol}://${req.get('host')}`;            // so the logo loads locally
    const variant = Template.PreviewVariants?.[req.query.variant] || {};
    const props = { ...Template.PreviewProps, ...variant, logoUrl: `${origin}/assets/bilopay-mark@2x.png` };
    const { html, text } = await mod.renderEmail(Template, props);
    if (req.query.format === 'text') return res.type('text/plain; charset=utf-8').send(text);
    res.type('html').send(html);
  } catch (err) { next(err); }
});

module.exports = router;
