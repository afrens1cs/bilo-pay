# BiloPay × Acuemevo — Integration Guide

Everything the Acuemevo team needs to connect a school to BiloPay:

- **Acuemevo → BiloPay:** create and update invoices. BiloPay emails the parent a
  "Pay with M-Pesa" link and records the payment.
- **BiloPay → Acuemevo:** a signed notification each time a parent pays, so your
  records stay in sync.

---

## 0. Setup (once per school)

Everything is set up on the BiloPay dashboard, under **Settings → Integrations →
Acuemevo**. The school's BiloPay admin (or your BiloPay contact) does this and shares
the values with you privately:

| Value | Where it's used |
|---|---|
| **API URL** (`{BASE_URL}` below) | Prefix for every request. |
| **API key** (`bhk_…`) | `Authorization: Bearer <API_KEY>` on every request. Shown **once** when created; it only works for that school. |
| **Your notification URL** | You send this to the admin; they save it on the same page. |
| **Signing secret** (`whsec_…`) | Lets you verify that notifications really come from BiloPay (§6). |

Then the admin presses **Send test event** to confirm your endpoint receives and
verifies notifications. The page shows the result of the most recent notification.

| Environment | API URL | Money |
|---|---|---|
| Sandbox | `https://bilopay-dev.up.railway.app` | M-Pesa sandbox, no real money |
| Production | Shown on the production dashboard | Real payments |

Sandbox and production have **separate** API keys and signing secrets. Never use a
production key in a test system.

### Security rules

- Keep the API key and signing secret server-side, never in a browser or mobile app.
- If a key may have leaked, the admin presses **Replace key** (the old one stops
  working immediately) and sends you the new one.
- Always use HTTPS. Production refuses requests without a valid key.

---

## 1. Create an invoice

```
POST {BASE_URL}/api/invoices/create
Content-Type: application/json
Authorization: Bearer <API_KEY>
```

---

## 2. Request body

| Field                   | Type     | Required | Notes |
|-------------------------|----------|----------|-------|
| `businessId`            | string   | —        | Optional: your API key already identifies the school. If you send it, it must match the key's school (else `403`). |
| `parentName`            | string   | ✅       | Payer's name. |
| `parentEmail`           | string   | ✅       | Where the invoice + payment link is emailed. |
| `totalAmount`           | number   | ✅       | Invoice total (KES). |
| `lineItems`             | array    | ✅ (≥1)  | `[{ "description": string, "amount": number }]` |
| `parentPhone`           | string   | —        | M-Pesa number, e.g. `254712345678`. Pre-fills STK push. |
| `acuemevoRef`           | string   | —        | **Your** reference id. Stored on the invoice and round-tripped. |
| `students`              | array    | —        | `[{ "studentName": string }]` |
| `dueDate`               | string   | —        | ISO date, e.g. `2026-06-30`. |
| `currency`              | string   | —        | Defaults to `KES`. |
| `discountApplied`       | number   | —        | Subtracted from total to compute amount due. |
| `partialPaymentAllowed` | boolean  | —        | Defaults `false`. |
| `minimumPayment`        | number   | —        | Min accepted when partial payments are on. |
| `invoiceType`           | string   | —        | Defaults `term_fee`. |

### About `acuemevoRef`

`acuemevoRef` is **your own reference id** — whatever identifier Acuemevo uses on
its side for this invoice/transaction/student (an order number, record id, etc.).
It's optional and the value is entirely yours to choose; the `ACU-2026-00042` in
the examples is just a placeholder.

Its purpose is to **link the two systems**: BiloPay stores it on the invoice so a
BiloPay invoice/payment can later be matched back to the original Acuemevo record.

> The ref is stored on the invoice **and sent back to you on payment** via the
> callback in §6 — that's how you'll know which of your records was paid. The
> callback just needs a URL from you to switch on.

---

## 3. Sample request

```bash
curl -X POST {BASE_URL}/api/invoices/create \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <API_KEY>" \
  -d '{
    "acuemevoRef": "ACU-2026-00042",
    "parentName": "Jane Mwangi",
    "parentEmail": "parent@example.com",
    "parentPhone": "254712345678",
    "students": [{ "studentName": "Brian Mwangi" }],
    "lineItems": [
      { "description": "Term 2 Tuition", "amount": 15000 },
      { "description": "Transport",      "amount": 3000 }
    ],
    "totalAmount": 18000,
    "dueDate": "2026-06-30"
  }'
```

## 4. Sample response (`200 OK`)

```json
{
  "success": true,
  "invoiceId": "8fK2c…",
  "invoiceNumber": "BH-2026-0007",
  "message": "Invoice sent to parent@example.com"
}
```

The response returns **immediately**; the email + PDF are generated in the
background a moment later.

### Error responses

| Status | Body | Cause |
|--------|------|-------|
| `400`  | `{ "success": false, "errors": [...] }` | Missing/invalid fields. |
| `401`  | `{ "success": false, "error": "Invalid API key" }` | Missing, wrong, replaced or revoked API key. |
| `403`  | `{ "success": false, "error": "This API key belongs to a different business" }` | `businessId` in the body doesn't match the key. |
| `404`  | `{ "success": false, "error": "Business not found" }` | Unknown/inactive `businessId`. |

---

## 5. What happens after the call

1. BiloPay creates the invoice (`BH-YYYY-NNNN`) in Firestore.
2. The parent gets an email with a **Pay with M-Pesa** link.
3. Parent opens the link → enters phone → STK push prompt.
4. On confirmation, the M-Pesa receipt is recorded and a receipt page/email is
   produced.
5. **BiloPay sends a signed payment notification to Acuemevo** (see §6) so you
   know the invoice was paid and for how much.

---

## 5a. Updating an unpaid invoice (parent adds/removes a class)

If the family's bill changes **before they have paid**, update the existing
invoice instead of creating a new one — the parent then has one invoice with
one link, not two.

```
PATCH {BASE_URL}/api/invoices/{invoiceId}
Authorization: Bearer <API_KEY>
Content-Type: application/json
```

`{invoiceId}` is the `invoiceId` returned by the create call. Body — send the
**full new list** of line items (it replaces the old list; the total is
recalculated from it):

```json
{
  "lineItems": [
    { "description": "Amani Mwangi — Ballet Grade 3 (LB401)", "amount": 2 },
    { "description": "Amani Mwangi — Hip Hop Silver (LH402)", "amount": 1 },
    { "description": "Amani Mwangi — Registration Fee (new student)", "amount": 1 }
  ]
}
```

Optional fields: `parentName`, `parentEmail`, `parentPhone`, `students`,
`dueDate`, and `sendEmail` (default `true` — set `false` to skip re-emailing).

Response (`200 OK`):

```json
{ "success": true, "invoiceId": "TOJ6Bt…", "invoiceNumber": "BH-2026-0045", "totalAmount": 4, "amountDue": 4 }
```

What happens: same invoice number, new total; the parent is emailed the
**updated invoice** (new PDF); the QuickBooks invoice is updated to match. The
pay link from the first email still works and now shows the new amount.

| Status | Cause |
|--------|-------|
| `409`  | The invoice already has a payment (paid or part-paid). Create a **new** invoice for the extra charges instead. |
| `403`  | The invoice belongs to a different school than your API key. |
| `404`  | Unknown `invoiceId`. |

## 5b. Credit notes, debit notes and cancellations

Once an invoice has a payment, its charges are fixed. Every change after that is
a separate document, so the books show the original invoice plus each
adjustment. Use the same `Authorization` header.

**Credit note: reduce or cancel** (class dropped, student deferred or withdrew):
`POST /api/invoices/:invoiceId/credit-note`

```json
{ "amount": 4, "reason": "Student deferred to next term", "excessTreatment": "credit" }
```

- The credit clears the unpaid balance first. Any amount above that releases
  money the parent has already paid. With `excessTreatment` set to `"credit"`
  (the default), that money becomes **family credit** and is applied
  automatically to the family's next invoice (same parent email). With
  `"refund"`, it is recorded as refunded, and the school pays it back itself.
- Crediting the invoice's full value **cancels** it (`invoiceStatus: "cancelled"`).
- The response includes `creditNoteNumber` (`CN-YYYY-NNNN`), `appliedToInvoice`, `excess`, `invoiceStatus`, `amountDue`.
- In QuickBooks this creates a Credit Memo on the same products, applied to the
  invoice. A refund also creates a Refund Receipt. The parent receives an email.

**Debit note: extra charges** on an invoice that already has a payment:
`POST /api/invoices/:invoiceId/debit-note` with `{ "lineItems": [...], "reason" }`.
This issues a new invoice linked to the original and emails it.

**View an invoice as a PDF:** `GET /api/invoices/:invoiceId/pdf` (public). This is the same document as the email attachment.

**Partial payments:** if the school turns these on (Dashboard → Settings → Payment),
the parent can pay any amount up to the balance. BiloPay refuses anything above
the balance or below the minimum.

---

## 6. Payment notifications (BiloPay → Acuemevo)

Each time a parent pays an invoice you created (fully or partly), BiloPay sends a
`POST` to the notification URL saved on the dashboard. It only fires for invoices
created with an `acuemevoRef`, so always send one.

Your URL must be public and use `https://`. BiloPay doesn't follow redirects.

### Headers

```
Content-Type: application/json
User-Agent: BiloHub-Webhooks/1.0
X-BiloHub-Event: invoice.paid            # invoice.paid | invoice.partial | test
X-BiloHub-Delivery: inv_…               # unique per notification, SAME on every retry
X-BiloHub-Timestamp: 1767225600          # unix seconds when sent
X-BiloHub-Signature: v1=5b1c…            # see "Verify the signature"
```

### Body

```json
{
  "event": "invoice.paid",
  "deliveryId": "7d9f…",
  "acuemevoRef": "ACU-2026-00042",
  "invoiceId": "8fK2c...",
  "invoiceNumber": "BH-2026-0020",
  "businessId": "ZH2P1MqH2DMeDuUFztgFU2exwSu2",
  "status": "paid",
  "amountPaid": 18000,
  "amountPaidTotal": 18000,
  "amountDue": 18000,
  "balance": 0,
  "currency": "KES",
  "receiptNumber": "QK12ABC34D",
  "parentName": "Jane Mwangi",
  "parentEmail": "parent@example.com",
  "paidAt": "2026-06-08T22:01:12.117Z"
}
```

- `status` is `"paid"` or `"partial"`. `amountPaid` is this payment;
  `amountPaidTotal` is everything paid so far; `balance` is what's left.
- `receiptNumber` is the M-Pesa receipt (or `PSP-…` for card payments). It is
  unique per payment, so use it to make sure you never record a payment twice.

The **test event** (`event: "test"`) has `businessId`, `message` and `sentAt`
fields and no invoice data. Verify it the same way and answer `2xx`.

### Verify the signature

The signature is `v1=` followed by the hex HMAC-SHA256 of
`"<X-BiloHub-Timestamp>.<raw request body>"`, keyed with your signing secret.

1. Read the **raw body bytes** before parsing JSON. Re-serialising changes the bytes and breaks the signature.
2. Reject the request if the timestamp is more than 5 minutes from your clock (replay protection).
3. Compute the HMAC and compare it to the header in **constant time**.
4. Skip notifications whose `receiptNumber` (or `deliveryId`) you've already processed.
5. Answer `2xx` within 15 seconds. Do slow work after responding.

**Node.js (Express):**

```js
const crypto = require('crypto');

app.post('/webhooks/bilohub', express.raw({ type: 'application/json' }), (req, res) => {
  const ts  = req.get('X-BiloHub-Timestamp');
  const sig = req.get('X-BiloHub-Signature') || '';
  const raw = req.body.toString('utf8');

  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.sendStatus(400);
  const expected = 'v1=' + crypto.createHmac('sha256', process.env.BILOHUB_SIGNING_SECRET)
    .update(`${ts}.${raw}`).digest('hex');
  const ok = sig.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) return res.sendStatus(401);

  const event = JSON.parse(raw);
  res.sendStatus(200);
  // then: if (event.event !== 'test') record the payment once per event.receiptNumber
});
```

**Python (Flask):**

```python
import hmac, hashlib, time, os
from flask import request, abort

@app.post("/webhooks/bilohub")
def bilohub_webhook():
    ts  = request.headers.get("X-BiloHub-Timestamp", "")
    sig = request.headers.get("X-BiloHub-Signature", "")
    raw = request.get_data()  # raw bytes
    if not ts.isdigit() or abs(time.time() - int(ts)) > 300:
        abort(400)
    expected = "v1=" + hmac.new(os.environ["BILOHUB_SIGNING_SECRET"].encode(),
                                f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        abort(401)
    event = request.get_json()
    # record the payment once per event["receiptNumber"] (skip event "test")
    return "", 200
```

### If your endpoint is down

Any answer other than `2xx` (or no answer within 15 seconds) is retried with the
**same `X-BiloHub-Delivery` id and body**, and a fresh timestamp and signature:

| Retry | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Wait after previous attempt | 1 min | 5 min | 15 min | 30 min | 1 h | 2 h | 4 h | 8 h | 12 h | 24 h |

Retries run on a 5-minute cycle, so a wait can be up to 5 minutes longer. After
about 2 days BiloPay stops and alerts our team, who can resend once you're back.
Because retries reuse the delivery id, you may receive a notification you already
processed (for example, you saved it but answered too slowly): skip it by
`deliveryId` or `receiptNumber` and answer `2xx`.

Notifications are sent in the order payments happen, but a retried one can arrive
after a newer one. Use `amountPaidTotal` / `status` from the notification with the
latest `paidAt`, or re-read the invoice.

To catch up at any time, check an invoice's state:

```
GET {BASE_URL}/api/invoices/{invoiceId}
```

This returns the invoice, including `status`, `amountPaid` and `receiptNumber`.

---

## 7. Quick connectivity check

```bash
curl {BASE_URL}/api/mpesa/health
```

Returns `{"status":"ok","env":"sandbox"}` on sandbox and `"env":"production"` in production.

## 8. Changes from the previous version of this guide

- **Authentication:** the shared `ACUEMEVO_WEBHOOK_SECRET` is replaced by a per-school
  API key from the dashboard. Sandbox accepts the old secret for now; production
  only accepts API keys.
- **`businessId` is optional:** the API key identifies the school.
- **Notifications are signed** with `X-BiloHub-Signature` instead of carrying the
  shared secret in an `Authorization` header.
- **Notifications are retried** for about 2 days if your endpoint doesn't answer `2xx`
  (same delivery id each time; see "If your endpoint is down").
