// Firebase Admin, used ONLY to verify dashboard sign-in tokens (middleware/auth,
// middleware/integrationAuth) until the dashboard moves to Supabase Auth.
// All data lives in Postgres: see config/db.js.
const admin = require('firebase-admin');

try {
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    // Local/CI tests. A "demo-" project id can never reach a real Firebase
    // project, so tests can't touch live data.
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-bilohub' });
  } else {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }

  console.log('Firebase initialized successfully');
} catch (err) {
  console.error('Firebase initialization failed:', err.message);
  process.exit(1);
}

module.exports = { admin };
