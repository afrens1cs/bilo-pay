# BiloPay — Production Runbook

How code and configuration reach production, how we go live, and how we roll back.
BiloPay moves real money: when in doubt, stop and ask before acting on prod.

## 1. Environments

| | Dev / staging | Production |
|---|---|---|
| Git branch | `dev` | `main` (protected) |
| Backend | Railway env `dev` → `bilopay-dev.up.railway.app` (US West) | Railway env `production`, region EU West (Amsterdam) → custom domain (TBD) |
| Firebase | `mpesa-integration-dev` | `bilopay-prod` (Firestore `eur3`, delete protection, PITR 7d, daily backups kept 14d) |
| Daraja | sandbox | production (`DARAJA_ENV=production`) |
| Pesapal | sandbox | production (when live keys arrive) |
| QuickBooks | sandbox company | DCK's real company (prod Intuit keys) |
| Secrets | Doppler `dev` config | Doppler `prd` config → Railway |

Nothing is shared between the two: no keys, no service accounts, no webhook secrets.

## 2. How code reaches production

1. Work on a feature branch off `dev` (or directly on `dev` for small fixes).
2. CI (`.github/workflows/ci.yml`) must be green: unit tests, Firestore-emulator
   integration tests, dependency audit.
3. Deploy `dev` to the dev Railway env and verify with a sandbox payment.
4. Open a PR `dev → main` using the PR template. Review the money-path checklist.
5. Merge → Railway production auto-deploys from `main`. **No `railway up` to production
   from a laptop.**
6. Tag the release: `git tag -a vYYYY.MM.DD -m "..." && git push --tags`.
7. Smoke test (section 5).

### Running tests locally

```bash
cd backend
npm test                  # unit tests (no network)
npm run test:integration  # needs Java + firebase-tools; runs against the Firestore emulator
```

## 3. One-time production setup (checklist)

- [ ] Custom domain decided and attached to the Railway production service
- [x] Prod Firebase project `bilopay-prod`: Firestore in `eur3`, delete protection, PITR,
      daily backups (14-day retention); `firestore.rules` + `firestore.indexes.json` deployed
- [ ] Cloud Storage default bucket created (console → Storage → Get started, location `eur3`),
      then `firebase deploy --only storage --project bilopay-prod`
- [ ] Prod service account (least privilege) → `FIREBASE_SERVICE_ACCOUNT_JSON`
- [ ] Doppler `prd` config filled from `backend/.env.example`, synced to Railway production
- [x] `MPESA_CALLBACK_TOKEN` generated fresh for prod (never reuse dev's)
- [ ] `DARAJA_ENV=production`, prod consumer key/secret, `DARAJA_CALLBACK_URL` on the prod domain
- [ ] Railway production service connected to GitHub, deploys from `main` only
- [ ] GitHub branch protection on `main`: PR required, CI must pass, no force-push
- [ ] Dashboard (Vercel) production env: prod Firebase web config + `NEXT_PUBLIC_PAYMENT_BASE_URL`
- [ ] DCK business profile created in the prod dashboard; shortcode + passkey entered there
- [ ] Brevo domain authenticated (SPF/DKIM/DMARC) and sender set
- [x] `APP_ENV=production` on Railway production
- [ ] Acuemevo: DCK (or you) creates the API key and enters Arturo's notification URL on the
      dashboard (Settings → Integrations → Acuemevo); send the key to Arturo privately
- [ ] QuickBooks: prod Intuit keys, DCK connects their real company, then the catch-up:
      `cd backend && railway run -e production -s Mpesa-intergration -- npm run qb:backfill -- --business <uid>`
      (dry run: review the list) → same command with `--apply`. Safe to re-run.
- [ ] Sentry (A7): `SENTRY_DSN` set on Railway production (and dev) — see §9; uptime
      monitor once a custom domain exists (see §9); alert email goes to the on-call address

## 4. Go-live (M-Pesa)

1. Confirm all of section 3 for M-Pesa (Firebase, Daraja vars, callback token, domain).
2. Deploy `main` to production; check logs show `[Daraja] Config validated OK [production]`.
3. Make **one real KES 1 payment** on a real invoice from a team phone.
4. Verify, in order:
   - Callback arrived and was accepted (no `[mpesaSecurity] Rejected` lines).
   - Note the `[mpesaSecurity] Callback accepted from IP ...` (or `non-Safaricom IP ...`)
     line: that is Safaricom's real source IP (Railway's X-Real-IP can't be spoofed —
     verified on dev). If production callbacks come from the allowlisted ranges, set
     `MPESA_IP_CHECK=enforce`.
   - Invoice shows paid; `invoices/{id}/payments/{receipt}` ledger entry exists.
   - Receipt email received; QuickBooks payment booked; Acuemevo notified.
5. Reverse the KES 1 via the M-Pesa org portal (or treat it as a real payment).
6. Announce go-live to DCK.

## 5. Smoke test after every production deploy

- `GET /api/mpesa/health` returns `env: production`.
- Dashboard loads and lists invoices.
- Open a pay page for an unpaid invoice (do not pay).
- Watch the logs for 10 minutes for errors.

## 6. Rollback

- **Code:** Railway → production → Deployments → redeploy the previous successful
  deployment (instant). Then `git revert` the bad merge on `main` so git matches reality.
- **Config:** Doppler keeps version history — roll the secret back and redeploy.
- **Data:** Firestore point-in-time recovery (7 days) / scheduled exports. Never hand-edit
  payment data without a second person reviewing.

## 7. Incident checklist (payments)

The daily reconciliation (06:30 Nairobi) already runs these checks and stores the
result in Firestore `reconciliation_reports/{YYYY-MM-DD}`; problems are logged with
`[RECONCILE]` and emailed to `RECONCILE_ALERT_EMAIL`. Run it on demand with:

```bash
cd backend
railway run -e production -s Mpesa-intergration -- npm run reconcile -- --hours 48 --no-alert
```

| Issue | Severity | What to do |
|---|---|---|
| `payment_not_credited` | critical | Money arrived, invoice not credited. Confirm on the M-Pesa statement, then re-run the recording path for that receipt (idempotent). |
| `invoice_total_mismatch` | critical | `amountPaid` ≠ ledger sum: someone edited the invoice by hand or a bug. Ledger is the source of truth. |
| `stale_pending` | warning | No callback for 15+ min. Check the statement; if paid, record via the status query; else leave failed. |
| `quickbooks_sync_failed` | warning | Fix the QuickBooks cause (see `lastError`), then reset the job to `pending`. |
| `acuemevo_delivery_failed` | warning | Tell the school / Arturo; their endpoint is down or rejecting signatures. |

1. Search logs for `[RECONCILE]` — payments received but not applied to an invoice.
2. Compare the M-Pesa org-portal statement for the period against Firestore
   `users/{biz}/transactions` (status `success`) and the invoice `payments` ledgers.
3. Fix by re-running the recording path (it is idempotent per receipt number), not by
   editing `amountPaid` by hand.

## 8. Rules that are not optional

- Secrets never go in git, chat, screenshots or logs. Rotate anything that leaks.
- Every change to a money path needs a test that would have failed before the change.
- Payment recording must be idempotent per provider receipt/tracking id.
- Prod data is never copied into dev.

## 9. Monitoring (Sentry)

- **Backend:** `backend/src/instrument.js`, loaded first by `server.js`. Off unless
  `SENTRY_DSN` is set. Environment = `SENTRY_ENVIRONMENT`, else `production`/`development`
  from `APP_ENV`/`DARAJA_ENV`. Release = Railway commit SHA. Tracing off by default
  (`SENTRY_TRACES_SAMPLE_RATE`).
- **What is reported:** unhandled route errors, every `console.error` (most payment-path
  failures are caught and logged, not thrown), crashes in cron/queue jobs, and a
  `Reconciliation <date>: N critical issue(s)` error when the daily check finds money problems.
  Console errors are grouped by message with ids/amounts stripped, so one failure mode = one issue.
- **Privacy:** request bodies, headers, cookies, query strings and IPs are never sent; phone
  numbers, emails and `token=`/`key=`/`code=` values are scrubbed from every string
  (tested in `test/unit/instrument.test.js`). Don't log full Daraja/Pesapal payloads.
- **Cron monitors:** `daily-reminders` (08:00) and `daily-reconciliation` (06:30, Nairobi)
  check in; Sentry raises an issue if a run is missed or fails.
- **Uptime:** Sentry's HTTP uptime checks refuse `*.railway.app` (shared-domain limit), so the
  `api-heartbeat` cron monitor (QuickBooks queue job, every 5 min) stands in: two missed
  check-ins raise an issue. Once a custom domain exists, add an HTTP uptime monitor on
  `https://<domain>/api/mpesa/health` as well (it also catches routing/DNS failures).
- **Alerts:** "BiloPay backend — email on new or returning issue" emails the owner on any new,
  regressed or reappearing issue (max one per issue per 5 min). Production issues are
  tagged `environment:production`; dev issues `development`.
- **When an alert fires:** open the issue, read the breadcrumbs (scrubbed log lines leading up
  to it), then follow §7 if money is involved.

## 10. School notifications (Acuemevo webhooks)

- Every payment on an invoice with an `acuemevoRef` writes `webhook_outbox/inv_<invoiceId>_<receipt>`
  in the same transaction as the payment. First attempt immediately; retries on the 5-minute
  cron (1 min → 24 h backoff, ~2 days), then `status: failed` + Sentry error.
- Daily reconciliation warns on `acuemevo_delivery_failed` (gave up) and
  `acuemevo_delivery_delayed` (≥ 4 attempts).
- Once the school's endpoint is fixed: `cd backend && railway run -e <env> -s Mpesa-intergration --
  npm run webhooks:retry -- --business <uid>` (or `--id <outboxId>` / `--all`). Safe: the receiver
  dedupes on the delivery id.
- `skipped` = the school had no callback URL saved at the time; nothing is retried.
