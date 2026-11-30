## What & why

<!-- One or two sentences. Link the issue/ticket if there is one. -->

## Money-path checklist

- [ ] Does this touch payments, invoices, credits, callbacks or QuickBooks? If yes:
  - [ ] Tests added/updated (unit + emulator) for the changed behaviour
  - [ ] Safe if the same callback/request arrives twice or concurrently
  - [ ] No secrets, tokens, full phone numbers or passkeys in logs
- [ ] New env vars added to `backend/.env.example` and `docs/PRODUCTION_RUNBOOK.md`
- [ ] Firestore rules / indexes changed? Deployed to dev first

## How it was tested

<!-- Commands run, sandbox transaction ids, screenshots. -->

## Rollback

<!-- Usually "revert this PR". Note anything that isn't (data migrations, provider settings). -->
