# Deploying BiloPay to Railway (dev + prod)

Hosts the Express backend on Railway with **two environments**, each with its
own URL and its own secrets (synced from Doppler). No laptop required, no
secrets in the repo.

```
Railway project: bilohub-backend
├── development  →  https://bilohub-backend-dev.up.railway.app   ← Doppler "dev" (sandbox)
└── production   →  https://bilohub-backend.up.railway.app       ← Doppler "prd" (live M-Pesa)
```

The repo is already prepared:
- `railway.json` — builds with Nixpacks, starts with `npm run start:cloud`
- `package.json` → `start:cloud` runs `node src/server.js` (no Doppler CLI needed
  on Railway; secrets arrive as env vars). `engines.node` pinned to 20.x.

---

## One-time setup

### 1. Create the project + first environment

```bash
npm i -g @railway/cli
railway login            # opens browser
cd backend
railway init             # create a new project, name it e.g. bilohub-backend
```

In the Railway dashboard, open the service → **Settings**:
- **Root Directory**: `backend`   ← important, the app lives in `backend/`
- **Start Command**: leave blank (picked up from `railway.json`)

This first environment is your **development** environment. Rename it to
`development` under the environment dropdown if you like.

### 2. Add the production environment

In the dashboard: environment dropdown (top) → **+ New Environment** →
name it `production`. Each environment gets its **own generated domain** under
Settings → Networking → **Generate Domain**. Note both URLs:

- dev  → `https://<...>-dev.up.railway.app`
- prod → `https://<...>.up.railway.app`

### 3. Wire Doppler → Railway (one per environment)

You already have a Doppler `dev` config. Add a `prd` config in Doppler for
production (copy `dev`, then swap the M-Pesa creds to live).

Then connect Doppler to Railway so it pushes secrets in automatically:

- In **Doppler** → project `mpesa-intergration` → config `dev` → **Integrations**
  → **Railway** → connect → select the Railway **development** environment +
  service. Doppler now syncs every secret into that Railway environment.
- Repeat for Doppler config `prd` → Railway **production** environment.

> Alternative if you'd rather not use the integration: `railway variables --set
> KEY=value` per environment, or paste them in the dashboard. The Doppler
> integration is cleaner because it stays in sync.

### 4. Set the per-environment URLs

These three values **must differ per environment** — set them in the matching
Doppler config (they then sync to Railway):

| Variable | development (Doppler `dev`) | production (Doppler `prd`) |
|---|---|---|
| `APP_BASE_URL` | `https://<dev-domain>` | `https://<prod-domain>` |
| `DARAJA_CALLBACK_URL` | `https://<dev-domain>/api/mpesa/callback` | `https://<prod-domain>/api/mpesa/callback` |
| `DARAJA_ENV` | `sandbox` | `production` |
| `DASHBOARD_URL` | dashboard dev URL | dashboard prod URL |

Everything else (Firebase JSON, Daraja keys, Gmail, `ACUEMEVO_WEBHOOK_SECRET`,
etc.) is already in Doppler and syncs automatically. Railway sets `PORT` itself —
the server already reads `process.env.PORT`.

### 5. Register the callback URLs on the Daraja portal

On [developer.safaricom.co.ke](https://developer.safaricom.co.ke):
- **Sandbox app** → CallBack URL = the **dev** `…/api/mpesa/callback`
- **Production app** → CallBack URL = the **prod** `…/api/mpesa/callback`

Must be HTTPS (Railway provides it). In production the Safaricom IP whitelist is
enforced.

---

## Deploying

```bash
cd backend

# deploy to development
railway environment development
railway up

# deploy to production
railway environment production
railway up
```

Or connect the GitHub repo (`TijaniTatu/Mpesa-intergration`) in the dashboard so
each push to a branch auto-deploys the matching environment.

## Verify

```bash
curl https://<dev-domain>/api/mpesa/health     # {"status":"ok","env":"sandbox"}
curl https://<prod-domain>/api/mpesa/health    # {"status":"ok","env":"production"}
```

---

## For the Acuemevo team

Once dev is live, the URL in `ACUEMEVO_INTEGRATION.md` changes from the ngrok
domain to the **Railway dev URL**:

```
POST https://<dev-domain>/api/invoices/create
```

Everything else in that doc (auth header, payload, demo `businessId`) is
unchanged. Update the base URL there before sending it over.
