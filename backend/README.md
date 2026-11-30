# M-Pesa Integration — BiloPay / GHL

A production-ready M-Pesa Daraja STK Push integration that accepts mobile payments and syncs results to GoHighLevel (GHL) CRM contacts and workflows.

## What this does

1. Client calls `/api/mpesa/initiate` → STK Push prompt appears on customer's phone
2. Customer enters M-Pesa PIN → Safaricom calls `/api/mpesa/callback`
3. On success: Firestore transaction updated, GHL contact found/created, tagged `mpesa-paid`
4. Optional: GHL workflow triggered for automation (receipts, follow-ups, etc.)

---

## Environment variables required

Set all of these in Doppler — never hardcode values.

| Variable | Description |
|---|---|
| `DARAJA_CONSUMER_KEY` | Safaricom Daraja app consumer key |
| `DARAJA_CONSUMER_SECRET` | Safaricom Daraja app consumer secret |
| `DARAJA_SHORTCODE` | M-Pesa Business Short Code (PayBill) |
| `DARAJA_PASSKEY` | Safaricom Lipa Na M-Pesa passkey |
| `DARAJA_CALLBACK_URL` | Public HTTPS URL Safaricom will POST to (e.g. `https://yourdomain.com/api/mpesa/callback`) |
| `DARAJA_ENV` | `sandbox` or `production` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Full Firebase Admin SDK service account JSON (stringified) |
| `GHL_PRIVATE_INTEGRATION_TOKEN` | GHL Private Integration Bearer token |
| `DARAJA_GHL_WORKFLOW_ID` | (Optional) GHL workflow ID to trigger on payment success |
| `PORT` | Server port (Railway sets this automatically) |
| `CREDENTIALS_ENC_KEYS` | **Required in production.** Key(s) that encrypt merchants' Daraja passkeys and stored payer phones (AES-256-GCM): `k1:<base64 32 bytes>`. First key encrypts; list older ones after it to rotate (`k2:…,k1:…`, then `npm run migrate`). Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Use a different key per environment. **Losing it means every school must re-enter its passkey.** |
| `STK_LIMIT_PER_PHONE` | (Optional) STK prompts per phone per 10 min. Default `3` |
| `STK_LIMIT_PER_IP` | (Optional) STK prompts per IP per 10 min. Default `10` (mobile networks share IPs) |
| `SMS_PROVIDER` | (Optional) `africastalking` or `log`. Defaults to `africastalking` when `AT_API_KEY` + `AT_USERNAME` are set, else `log` (SMS are logged masked, not sent) |
| `AT_USERNAME` | Africa's Talking username (`sandbox` uses the AT sandbox) |
| `AT_API_KEY` | Africa's Talking API key (one BiloPay account for all businesses) |
| `AT_SENDER_ID` | (Optional) Approved alphanumeric sender ID, e.g. `BILOPAY`. Without it AT's shared sender is used |
| `AT_OPTOUT_KEY` | (Optional) Random secret; set the AT opt-out callback to `https://<api>/api/sms/optout?key=<this>` |
| `SMS_MONTHLY_CAP_PER_BUSINESS` | (Optional) SMS per business per calendar month. Default `500`; `0` = no cap |

---

## Doppler setup

```bash
# Install Doppler CLI
curl -Ls https://cli.doppler.com/install.sh | sh

# Login
doppler login

# Link this project
cd backend/
doppler setup
```

---

## Running in development

```bash
cd backend/
npm run dev
# Runs: doppler run -- nodemon src/server.js
```

Verify the server is running:
```bash
curl http://localhost:3001/api/mpesa/health
```

---

## Switching sandbox → production

1. In Doppler, set `DARAJA_ENV=production`
2. Update `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_SHORTCODE`, `DARAJA_PASSKEY` to your **production** Daraja app credentials
3. Update `DARAJA_CALLBACK_URL` to your live Railway URL
4. In production, the Safaricom IP whitelist is **enforced** — callbacks from non-Safaricom IPs will be rejected with 403
5. Redeploy to Railway

---

## Deploy to Railway

```bash
# Install Railway CLI
npm i -g @railway/cli

# Login and link project
railway login
railway link

# Set environment — connect Doppler or set vars manually in Railway dashboard
# Then deploy:
railway up
```

The `start` script uses `doppler run -- node src/server.js` which requires Doppler CLI on the Railway instance, or set Railway env vars directly in the Railway dashboard.

---

## Register callback URL on Safaricom Developer Portal

1. Go to [https://developer.safaricom.co.ke](https://developer.safaricom.co.ke)
2. Select your app → **APIs** → **Lipa Na M-Pesa Online**
3. Under **CallBack URL**, enter: `https://YOUR_RAILWAY_DOMAIN/api/mpesa/callback`
4. URL must be **HTTPS** — Railway provides this automatically
5. Safaricom will POST callback results to this URL after each STK Push

---

## curl test examples

### Health check
```bash
curl http://localhost:3001/api/mpesa/health
```

### Initiate STK Push (sandbox)
```bash
curl -X POST http://localhost:3001/api/mpesa/initiate \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "0712345678",
    "amount": 1,
    "accountRef": "TEST001",
    "description": "Test pay",
    "businessId": "biz-001",
    "ghlLocationId": "your_ghl_location_id"
  }'
```

### Simulate Safaricom success callback (sandbox only)
```bash
curl -X POST http://localhost:3001/api/mpesa/callback \
  -H "Content-Type: application/json" \
  -d '{
    "Body": {
      "stkCallback": {
        "MerchantRequestID": "test-merchant-001",
        "CheckoutRequestID": "ws_CO_test_001",
        "ResultCode": 0,
        "ResultDesc": "The service request is processed successfully.",
        "CallbackMetadata": {
          "Item": [
            {"Name": "Amount", "Value": 1},
            {"Name": "MpesaReceiptNumber", "Value": "QK12345678"},
            {"Name": "PhoneNumber", "Value": 254712345678}
          ]
        }
      }
    }
  }'
```

### Query payment status
```bash
curl -X POST http://localhost:3001/api/mpesa/query \
  -H "Content-Type: application/json" \
  -d '{"checkoutRequestId": "ws_CO_test_001"}'
```

---

## Payment reliability (Phase 1)

**Jobs** (run inside the server with `node-cron`; all are safe to run twice or on several instances):

| Job | When | What |
|---|---|---|
| `stk-reconciler` | every minute | Payments still `pending` 2+ min after the push are checked with M-Pesa's STK status query at 2, 3, 5, 10, 15 and 30 min, then recorded as success/failed. Still unknown 5 min after the last check → `timed_out`. A late success callback still wins. Manual run: `npm run reconcile:stk` |
| `daily-reconciliation` | 06:30 Nairobi | Read-only report (unchanged) |

If you ever run more than one Railway instance, nothing changes: each payment is leased in a Firestore transaction before it's queried.

**Idempotency.** Each STK attempt credits its invoice once, under the ledger key `stk_<CheckoutRequestID>`, whichever path (callback, status poll, reconciler) gets there first. `mpesa_receipts/{receipt}` makes one M-Pesa receipt count once across STK and C2B; a C2B copy of an STK payment is marked `duplicate` and never counted.

**Failure reasons.** `src/lib/mpesaResultCodes.js` → `getFailureReason(code, desc)` is the only place that maps Safaricom result codes. Transactions store `resultCode`, `resultDesc`, `failureReason` (key) and `failureLabel` (merchant text). Customers only ever see the plain message.

**Retry.** `POST /api/payments/:checkoutRequestId/retry` (dashboard) creates a new attempt linked by `retryOf` / `rootCheckoutId` / `attempt`; at most 3 retries per payment, never more than the invoice balance. The checkout page's "Try again" sends `retryOf` with `/api/payment/initiate`.

**Abuse protection.** 3 prompts per phone and 10 per IP in 10 minutes (Firestore-backed, hashed keys). Blocks are logged to `security_events`. Optional cleanup: add a Firestore TTL policy on `rate_limits.expireAt`.

**Credentials.** The dashboard saves M-Pesa credentials through `PUT /api/business/mpesa`; the passkey is encrypted into `business_secrets/{uid}` (no client access). Audit entries go to `users/{uid}/audit` (`settings.mpesa_updated`, `payment.retried`, `invoice.*`).

## Invoicing (Phase 2)

- **Create invoice** (dashboard): customer (name + email and/or phone), "For" reference, line items in whole KES, issue and due dates, and "Send now" by email and/or SMS. Totals are computed on the server (`lib/invoiceInput.js`); the client's totals are ignored. API callers (school systems) keep the old contract.
- **Customers**: `users/{uid}/customers/{id}`, one per email (else phone), created from invoices. Totals are *recomputed* from the customer's invoices on every change, so updates are idempotent. Detail + payment history: `GET /api/customers/:id`.
- **Reminders**: rules in `users/{uid}.reminders` (`when: before|on|after`, `days`, `channels: {email, sms}`), saved through `PUT /api/business/reminders`. Old rules without `channels` mean email only. Each send is claimed at `invoices/{id}/reminders/{ruleId}_{channel}` before it goes out, so the job never sends twice. Failed sends retry up to 3 times. "Remind now": `POST /api/invoices/:id/remind {channel}` (once per channel per invoice per day). Reminder emails carry a signed "Stop reminders" link (`/api/unsubscribe`) and `List-Unsubscribe` headers. Opt-outs stop reminders only, not invoices or receipts. SMS links use the short URL `/i/:invoiceId`.
- **CSV import**: `POST /api/invoices/import/preview` (validates and creates nothing), then `POST /api/invoices/import/commit {importId, csv, send}`. The limits are 250 KB and 500 rows. A commit is idempotent per `importId`, because invoice ids are derived from the import and the row.
- **Recurring invoices**: `users/{uid}/recurring/{id}`, CRUD at `/api/recurring`. Each run's invoice id is derived from the schedule and the run date, and the schedule advances with a compare-and-set, so a run is safe twice. Resuming a paused schedule skips the missed runs.
- **SMS**: `services/sms.js`, Africa's Talking over HTTPS, with a per-business monthly cap (`sms_usage/{uid}_{YYYY-MM}`).

**Cron** (in-process, `node-cron`):
- `daily-reminders` runs hourly from 08:00 to 18:00 Nairobi. Later runs only pick up what an earlier run missed.
- `recurring-invoices` runs hourly from 07:00 to 20:00 Nairobi.

Both are safe to run on two instances at once.

**Deploy order**:
1. Backend.
2. `npm run migrate`. This applies `002-customers-from-invoices`, which links existing invoices to customers.
3. Dashboard.
4. `firestore.rules`. Reminder rules are no longer client-writable, and the new collections are owner-read.
5. `firestore.indexes.json`. The new collection-group index is `recurring (active, nextRunDate)`.

## Money tools (Phase 3)

- **One counting rule.** `lib/txClassify.js` decides what is collected (status `success` only; `duplicate` is never counted; `timed_out` counts as failed). Both the dashboard hero/charts (`dashboardStats`) and Reports (`services/reports`) use it, so their totals can't drift.
- **Reports.** `GET /api/reports/summary?from&to` covers Nairobi calendar days, inclusive, up to one year. It returns collected, matched to an invoice, not matched, pending, failed, refunds, net, and invoices issued. The payments list on screen stops at 1,000 rows; exports carry up to 10,000.
- **Exports.** `GET /api/reports/export?format=csv|xlsx|pdf&from&to` is built from the same report object as the screen.
  - The CSV has a UTF-8 BOM and every cell is formula-safe.
  - The Excel file is written by `lib/xlsx.js`, with no dependency. It uses inline strings and never formulas.
  - The PDF statement is drawn with PDFKit.
  - Each export is audited as `report.exported`.
- **Refunds are records only.** BiloPay never moves money (no reversal or B2C calls). The business sends the money back from its own M-Pesa, then records it:
  - `POST /api/refunds {paymentId, amount, reason, note, status: completed|pending, requestId}`
  - `PATCH /api/refunds/:id {status: completed|cancelled}`

  Details:
  - Amounts are whole KES, never above what's left on the payment (checked in a transaction).
  - `requestId` makes a retry safe.
  - Completed refunds show on the receipt page (`invoices.refundedAmount`) and in reports and statements. Invoices aren't reopened; use a credit note for that.
- **QR.**
  - Dashboard: the "Links and QR" page generates the scan-to-pay QR in the browser with `qrcode-generator` (MIT), error-correction level H, with the BiloPay mark in the centre. It offers PNG and SVG downloads and a print sheet.
  - Invoice PDFs: each has its own QR for the short link `/i/:invoiceId`.
- **Till.** Buy Goods pushes use `BusinessShortCode` = the store (head-office) number and `PartyB` = the Till number (`lib/mpesaParties.js`). Status queries use the same store number. `storeNumber` is optional: blank means the Till is its own store, which was the old behaviour. It is set in onboarding and in Settings → Payment.

There is no new env var, cron job or migration. Deploy `firestore.rules`, which adds `users/{uid}/refunds` as owner-read only.

### Migrations

Firestore has no schema; data migrations live in `migrations/NNN-name.js` and must be safe to re-run. Applied ones are recorded in `_migrations`.

```bash
npm run migrate -- --list   # status
npm run migrate             # apply (run once after deploying, with CREDENTIALS_ENC_KEYS set)
```

`001-encrypt-mpesa-passkeys` moves every plaintext `users/{uid}.passkey` into `business_secrets` and deletes the plaintext. Deploy `firestore.rules` and `firestore.indexes.json` with the same release.

## Firestore collections

| Collection | Purpose |
|---|---|
| `mpesa_transactions` | One doc per STK Push, keyed by `checkoutRequestId` |
| `mpesa_audit_log` | Append-only log of payment events for compliance/debugging |

### Recommended Firestore security rules

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // Backend service account writes only — client reads by businessId
    match /mpesa_transactions/{checkoutRequestId} {
      allow read: if request.auth != null
        && resource.data.businessId == request.auth.token.businessId;
      allow write: if false; // backend service account bypasses rules
    }

    // Append-only audit log — no client access
    match /mpesa_audit_log/{logId} {
      allow read, write: if false;
    }
  }
}
```

---

## Architecture notes

- **Secrets**: All via Doppler — zero hardcoded values
- **Phone masking**: Only last 4 digits stored in Firestore (`********5678`)
- **Callback safety**: Responds 200 immediately, processes async — Safaricom won't timeout
- **IP whitelist**: Sandbox allows all (with warning), production enforces Safaricom IP ranges
- **Rate limiting**: 5 req/min on `/initiate`, 10 req/min on `/query`
- **Token caching**: Daraja access token cached 3500s (expires at 3600s)

## Emails (React Email)

Parent-facing emails (invoice, receipt, reminder, credit note) are React Email
templates in `emails/`. They render to table-based, inline-styled HTML plus a
plain-text part, and are sent through Brevo by `src/services/email.js` (unchanged
triggers and recipients).

```
emails/
  InvoiceEmail.tsx  ReceiptEmail.tsx  ReminderEmail.tsx  CreditNoteEmail.tsx
  components/       EmailShell, Header (Eyebrow/BigAmount/Pill), DetailRows, ItemsBox, Button, Footer
  tokens.ts         Forest & Lime colours, font stacks (Arial / Courier New fallbacks)
  format.ts         formatMoney, formatDate/formatDateTime (Africa/Nairobi), cleanText, assetUrl
  index.ts          renderEmail() + template registry → compiled to emails/dist/index.cjs
```

The backend is plain CommonJS, so the templates are compiled with esbuild:
`npm run build:emails`. This runs automatically before `start`, `start:cloud`,
`start:local`, `dev`, `dev:local` and `test`, and as `npm run build` on deploy.
`emails/dist/` is git-ignored.

### Preview

With the backend running locally (`npm run start:local`), open:

- `http://localhost:3001/dev/emails`: index of templates
- `http://localhost:3001/dev/emails/receipt?variant=partial`: a sample state
- `http://localhost:3001/dev/emails/invoice?format=text`: the plain-text version

The preview rebuilds on every request, so edits show on refresh. It is never
mounted in production (`NODE_ENV` or `APP_ENV` = `production`).

Send the samples to yourself (needs `BREVO_API_KEY`; images load in a real inbox
only when `APP_BASE_URL` is a public https URL):

```
npm run email:test -- you@example.com          # invoice + receipt
npm run email:test -- you@example.com --all    # all four
npm run email:test -- --dry-run                # just write emails/dist/*.html
```

### Adding a template

1. Create `emails/MyEmail.tsx` exporting a component built from `./components`.
   Format money and dates only through `./format`; never use
   `dangerouslySetInnerHTML` (React escapes names and descriptions for you).
2. Give it `MyEmail.PreviewProps` (and optional `PreviewVariants`) for the preview.
3. Register it in `emails/index.ts` (`templates` map and exports).
4. In `src/services/email.js`, render with `renderTemplate('myEmail', props)` and
   pass both `html` and `text` to `sendMail()`.

Email-safe rules: tables and inline styles only (no flex/grid, CSS variables or
inline SVG), images as hosted PNGs with `alt`, buttons via `components/Button`.
