const admin = require('firebase-admin');

let db;

try {
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    // Local/CI tests against the Firestore emulator. A "demo-" project id can
    // never reach a real Firebase project, so tests can't touch live data.
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-bilohub' });
  } else {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }

  db = admin.firestore();
  console.log('Firebase initialized successfully');
} catch (err) {
  console.error('Firebase initialization failed:', err.message);
  process.exit(1);
}

module.exports = { admin, db };
