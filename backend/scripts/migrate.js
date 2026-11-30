// Runs the data migrations in backend/migrations/ in filename order.
// Firestore has no schema, so a "migration" is a script that brings existing
// documents up to date. Each must be safe to run twice; applied ones are
// recorded in _migrations/{name} and skipped (unless marked `rerunnable`).
//
//   npm run migrate              # apply pending migrations
//   npm run migrate -- --list    # show status only
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../src/config/firebase');

const DIR = path.join(__dirname, '..', 'migrations');

(async () => {
  const files = fs.readdirSync(DIR).filter((f) => /^\d{3}-.+\.js$/.test(f)).sort();
  const listOnly = process.argv.includes('--list');
  for (const file of files) {
    const name = file.replace(/\.js$/, '');
    const m = require(path.join(DIR, file));
    const done = await db.collection('_migrations').doc(name).get();
    if (listOnly) { console.log(`${done.exists ? '✓' : '·'} ${name}: ${m.description}`); continue; }
    if (done.exists && !m.rerunnable) { console.log(`[migrate] skip ${name} (applied)`); continue; }
    console.log(`[migrate] run  ${name}: ${m.description}`);
    await m.up({ db, log: (msg) => console.log(`[migrate]      ${msg}`) });
    await db.collection('_migrations').doc(name).set({ appliedAt: FieldValue.serverTimestamp(), description: m.description });
  }
  process.exit(0);
})().catch((e) => { console.error(`[migrate] failed: ${e.message}`); process.exit(1); });
