// Compiles the React Email templates (emails/*.tsx) into one CommonJS file the
// backend can require: emails/dist/index.cjs. React and @react-email stay external.
// Runs automatically before start/dev/test (see package.json "pre*" scripts) and
// on deploy via `npm run build`; the dev preview route also calls it per request.
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const OUTFILE = path.join(ROOT, 'emails', 'dist', 'index.cjs');

function buildEmails() {
  return esbuild.build({
    entryPoints: [path.join(ROOT, 'emails', 'index.ts')],
    outfile: OUTFILE,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    jsx: 'automatic',
    packages: 'external',
    logLevel: 'warning',
  });
}

if (require.main === module) {
  buildEmails().then(() => console.log('[emails] built emails/dist/index.cjs'))
    .catch(() => process.exit(1));
}

module.exports = { buildEmails, OUTFILE };
