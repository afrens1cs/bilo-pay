const express = require('express');
const { stkQueryShortcode } = require('../lib/mpesaParties');
const { body, param, validationResult } = require('express-validator');
const { FieldValue } = require('firebase-admin/firestore');

const {
  initiateSTKPush,
  querySTKStatus,
  registerC2BUrl,
  getBusinessCredentials,
  txRef,
} = require('../services/daraja');
const {
  findOrCreateContact,
  updateContactPayment,
  createContactNote,
  triggerGHLWorkflow,
} = require('../services/ghl');
const { recordStkSuccess, recordStkFailure, claimOnce, claimC2BReceipt } = require('../services/mpesaPayments');
const { getFailureReason, reasonForKey, interpretQuery } = require('../lib/mpesaResultCodes');
const { db } = require('../config/firebase');
const { config } = require('../config/daraja');
const { verifySafaricomCallback, getClientIP } = require('../middleware/mpesaSecurity');
const { checkStkLimit } = require('../services/stkRateLimit');
const { verifyFirebaseToken } = require('../middleware/auth');
const { initiateRateLimit, queryRateLimit } = require('../middleware/rateLimiter');
const { saveMpesaCredentials, CredentialsError } = require('../services/businessCredentials');
const { actorFrom } = require('../services/audit');

const router = express.Router();

function validationErrors(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }
  return null;
}

// What the payment page may see about an attempt: a status and a customer-
// friendly message. Never the raw ResultCode/ResultDesc.
function publicStatus(tx) {
  if (tx.status === 'success' || tx.status === 'duplicate') {
    return { status: 'success', receiptNumber: tx.receiptNumber || null, message: 'Payment confirmed' };
  }
  if (tx.status === 'pending') return { status: 'pending', message: 'Awaiting confirmation' };
  const r = tx.failureReason ? reasonForKey(tx.failureReason) : getFailureReason(tx.resultCode, tx.resultDesc);
  return {
    status: tx.status === 'timed_out' ? 'timed_out' : 'failed',
    reason: r.key,
    retryable: r.retryable,
    message: r.customer,
  };
}

// Looks up which business a checkout belongs to via the index
async function resolveTransaction(checkoutRequestId) {
  const indexSnap = await db.collection('checkout_index').doc(checkoutRequestId).get();
  if (!indexSnap.exists) return null;
  const { businessId } = indexSnap.data();
  const snap = await txRef(businessId, checkoutRequestId).get();
  return snap.exists ? { snap, ref: snap.ref, businessId } : null;
}

// POST /api/mpesa/initiate
router.post(
  '/initiate',
  initiateRateLimit,
  [
    body('phone').isString().notEmpty().withMessage('Phone is required'),
    body('amount').isInt({ min: 1, max: 150000 }).withMessage('Amount must be an integer between 1 and 150000'),
    body('accountRef').isString().isLength({ max: 12 }).notEmpty().withMessage('accountRef required, max 12 chars'),
    body('description').isString().isLength({ max: 13 }).notEmpty().withMessage('description required, max 13 chars'),
    body('businessId').isString().notEmpty().withMessage('businessId is required'),
    body('ghlLocationId').optional({ nullable: true }).isString(),
    body('ghlInvoiceId').optional({ nullable: true }).isString(),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { phone, amount, accountRef, description, businessId, ghlLocationId, ghlInvoiceId } = req.body;
    const sanitizedRef = accountRef.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);

    const blocked = await checkStkLimit({ phone, ip: getClientIP(req), businessId, route: '/api/mpesa/initiate' });
    if (blocked) {
      res.setHeader('Retry-After', String(blocked.retryAfterSec));
      return res.status(429).json({ success: false, error: blocked.error, retryAfter: blocked.retryAfterSec });
    }

    try {
      const result = await initiateSTKPush({
        phone,
        amount: parseInt(amount, 10),
        accountRef: sanitizedRef,
        description,
        businessId,
        ghlLocationId,
        ghlInvoiceId: ghlInvoiceId || null,
      });

      return res.json({
        success: true,
        checkoutRequestId: result.checkoutRequestId,
        message: 'Check your phone for the M-Pesa prompt',
      });
    } catch (e) {
      console.error(`[Route /initiate] Error: ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to initiate payment. Try again.' });
    }
  }
);

// POST /api/mpesa/callback — STK Push result from Safaricom
router.post('/callback', verifySafaricomCallback, (req, res) => {
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });

  setImmediate(async () => {
    try {
      const callback = req.body?.Body?.stkCallback;
      if (!callback) {
        console.error('[Callback] Invalid callback body — missing Body.stkCallback');
        return;
      }

      const { MerchantRequestID, CheckoutRequestID, ResultCode, ResultDesc } = callback;
      console.log(`[Callback] Received for ${CheckoutRequestID} ResultCode=${ResultCode}`);

      const resolved = await resolveTransaction(CheckoutRequestID);
      if (!resolved) {
        console.error(`[Callback] No transaction found for CheckoutRequestID: ${CheckoutRequestID}`);
        return;
      }

      const { snap: txSnap, ref, businessId } = resolved;
      const txData = txSnap.data();

      if (ResultCode === 0) {
        const items = callback.CallbackMetadata?.Item || [];
        const getValue = (name) => items.find((i) => i.Name === name)?.Value;

        const amount = getValue('Amount');
        const receiptNumber = getValue('MpesaReceiptNumber');
        const rawPhone = getValue('PhoneNumber');

        if (!receiptNumber) {
          console.error(`[RECONCILE] Success callback for ${CheckoutRequestID} has no MpesaReceiptNumber — not recorded`);
          return;
        }

        await recordStkSuccess({
          ref, businessId, txData: { ...txData, checkoutRequestId: CheckoutRequestID },
          receiptNumber, amount, merchantRequestId: MerchantRequestID, source: 'callback',
        });

        // GHL contact sync needs the payer's phone, which only the callback has —
        // so it runs here (once) even if the status poll recorded the payment first.
        if (txData.ghlLocationId && await claimOnce(ref, 'ghlContactSyncedAt')) {
          const contactId = await findOrCreateContact({
            phone: String(rawPhone),
            locationId: txData.ghlLocationId,
          });

          if (contactId) {
            await ref.update({ ghlContactId: contactId });

            await updateContactPayment({
              contactId,
              amount,
              accountRef: txData.accountRef,
              receiptNumber,
              locationId: txData.ghlLocationId,
              method: 'mpesa',
            });

            await createContactNote({
              contactId,
              body: `M-Pesa payment received\nAmount: KES ${amount}\nReceipt: ${receiptNumber}\nReference: ${txData.accountRef}\nDate: ${new Date().toISOString()}`,
            });

            const workflowId = process.env.DARAJA_GHL_WORKFLOW_ID;
            if (workflowId) {
              await triggerGHLWorkflow({ contactId, workflowId });
            }
          }
        }
      } else {
        await recordStkFailure({ ref, businessId, resultCode: Number(ResultCode), resultDesc: ResultDesc, source: 'callback' });
      }
    } catch (e) {
      console.error(`[Callback] Async processing error: ${e.message}`);
    }
  });
});

// POST /api/mpesa/query
router.post(
  '/query',
  queryRateLimit,
  [body('checkoutRequestId').isString().notEmpty().withMessage('checkoutRequestId is required')],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { checkoutRequestId } = req.body;

    try {
      const resolved = await resolveTransaction(checkoutRequestId);
      let bizCredentials = {};

      if (resolved) {
        const { snap: txSnap, ref, businessId } = resolved;
        const tx = txSnap.data();

        // Already resolved — return from Firestore without hitting Safaricom
        if (tx.status !== 'pending') {
          return res.json({ success: true, ...publicStatus(tx) });
        }

        const biz = await getBusinessCredentials(businessId);
        if (biz) bizCredentials = { shortcode: stkQueryShortcode(biz), passkey: biz.passkey };

        // Poll Safaricom directly for current status
        const raw = await querySTKStatus(checkoutRequestId, bizCredentials);
        const q = interpretQuery(raw);

        if (q.outcome === 'success') {
          // The query response carries no receipt number; the ledger is keyed
          // on the attempt, so the callback can fill it in later without
          // double-counting.
          await recordStkSuccess({
            ref, businessId, txData: { ...tx, checkoutRequestId },
            receiptNumber: null, amount: tx.amount, source: 'query',
          });
          return res.json({ success: true, status: 'success', receiptNumber: null, message: 'Payment confirmed' });
        }

        if (q.outcome === 'failed') {
          await recordStkFailure({ ref, businessId, resultCode: q.resultCode, resultDesc: q.resultDesc, source: 'query' });
          return res.json({ success: true, ...publicStatus({ status: 'failed', resultCode: q.resultCode, resultDesc: q.resultDesc }) });
        }

        return res.json({ success: true, status: 'pending', message: 'Awaiting confirmation' });
      }

      // No index entry yet — transaction may still be in-flight
      return res.json({ success: true, status: 'pending', message: 'Awaiting payment' });
    } catch (e) {
      // Safaricom's STK status query is unreliable (always 404.001.01 on sandbox, and
      // can fail transiently in production). It is NOT the source of truth — the STK
      // callback is, and it updates the transaction in Firestore. So a failed query
      // just means "not resolved yet": report pending and let the page keep polling
      // until the callback flips the transaction to success/failed.
      console.error(`[Route /query] Status query unavailable, deferring to callback: ${e.message}`);
      return res.json({ success: true, status: 'pending', message: 'Awaiting confirmation' });
    }
  }
);

// GET /api/mpesa/transaction/:checkoutRequestId — authenticated
router.get(
  '/transaction/:checkoutRequestId',
  verifyFirebaseToken,
  [param('checkoutRequestId').isString().notEmpty()],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { checkoutRequestId } = req.params;

    try {
      const resolved = await resolveTransaction(checkoutRequestId);
      if (!resolved) {
        return res.status(404).json({ success: false, error: 'Transaction not found' });
      }

      const { snap: txSnap, businessId } = resolved;
      const userBusinessId = req.user.uid;
      if (businessId !== userBusinessId) {
        return res.status(403).json({ success: false, error: 'Forbidden' });
      }

      return res.json({ success: true, transaction: txSnap.data() });
    } catch (e) {
      console.error(`[Route /transaction] Error: ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to fetch transaction' });
    }
  }
);

// A signed-in business may only act on itself: body.businessId must be its uid.
function requireSelf(req, res, next) {
  if (req.body?.businessId !== req.user?.uid) {
    console.warn(`[mpesa] Blocked ${req.path}: user ${req.user?.uid} tried to act for business ${req.body?.businessId}`);
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }
  next();
}

// POST /api/mpesa/register-business — authenticated, own business only.
// Kept for API clients; the dashboard uses PUT /api/business/mpesa.
router.post(
  '/register-business',
  verifyFirebaseToken,
  [
    body('businessId').isString().notEmpty().withMessage('businessId is required'),
    body('shortcode').isString().notEmpty().withMessage('shortcode is required'),
    body('passkey').isString().notEmpty().withMessage('passkey is required'),
    body('accountType').isIn(['paybill', 'till']).withMessage('accountType must be paybill or till'),
    body('accountNumber').optional().isString(),
    body('ghlLocationId').optional().isString(),
  ],
  requireSelf,
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { businessId, shortcode, passkey, accountType, accountNumber, ghlLocationId } = req.body;

    try {
      const userRef = db.collection('users').doc(businessId);
      const existing = await userRef.get();
      // Like the Firestore rules: a business can activate itself once (first
      // setup), but never re-activate after BiloPay has suspended it.
      await userRef.set({
        businessId,
        ghlLocationId: ghlLocationId || null,
        ...(existing.exists && 'isActive' in existing.data() ? {} : { isActive: true }),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await saveMpesaCredentials(businessId, { shortcode, passkey, accountType, accountNumber },
        { actor: actorFrom(req), req });

      console.log(`[register-business] Registered: ${businessId} shortcode=${shortcode} type=${accountType}`);

      if (config.env === 'production') {
        try {
          await registerC2BUrl(businessId);
        } catch (c2bErr) {
          console.error(`[register-business] C2B auto-registration failed for ${businessId}: ${c2bErr.message}`);
        }
      }

      return res.json({ success: true, businessId });
    } catch (e) {
      if (e instanceof CredentialsError) return res.status(400).json({ success: false, error: e.message });
      console.error(`[Route /register-business] Error: ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to register business' });
    }
  }
);

// POST /api/mpesa/register-c2b — authenticated, own business only
router.post(
  '/register-c2b',
  verifyFirebaseToken,
  [body('businessId').isString().notEmpty().withMessage('businessId is required')],
  requireSelf,
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { businessId } = req.body;

    try {
      const result = await registerC2BUrl(businessId);
      return res.json({ success: true, businessId, result });
    } catch (e) {
      console.error(`[Route /register-c2b] Error: ${e.message}`);
      return res.status(500).json({ success: false, error: 'C2B registration failed' });
    }
  }
);

// POST /api/mpesa/c2b-validation
router.post('/c2b-validation', verifySafaricomCallback, (req, res) => {
  const { BusinessShortCode, MSISDN, TransAmount } = req.body;
  console.log(`[C2B Validation] ShortCode=${BusinessShortCode} MSISDN=${MSISDN} Amount=${TransAmount}`);
  return res.status(200).json({ ResultCode: '0', ResultDesc: 'Accepted' });
});

// POST /api/mpesa/c2b-confirmation
router.post('/c2b-confirmation', verifySafaricomCallback, (req, res) => {
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });

  setImmediate(async () => {
    try {
      const {
        TransactionType, TransID, TransTime, TransAmount,
        BusinessShortCode, BillRefNumber, InvoiceNumber,
        OrgAccountBalance, ThirdPartyTransID, MSISDN,
        FirstName, MiddleName, LastName,
      } = req.body;

      if (!TransID) {
        console.error('[C2B Confirmation] Missing TransID in payload');
        return;
      }

      const maskedPhone = String(MSISDN).slice(-4).padStart(12, '*');
      console.log(`[C2B Confirmation] TransID=${TransID} ShortCode=${BusinessShortCode} Amount=${TransAmount} Phone=${maskedPhone}`);

      const bizQuery = await db
        .collection('users')
        .where('shortcode', '==', String(BusinessShortCode))
        .limit(1)
        .get();

      const bizDoc = bizQuery.empty ? null : bizQuery.docs[0];
      const bizData = bizDoc ? bizDoc.data() : null;
      const businessId = bizDoc ? bizDoc.id : null;

      if (!businessId) {
        console.warn(`[C2B Confirmation] No registered business for shortcode ${BusinessShortCode}`);
        return;
      }

      // One M-Pesa receipt counts once: if the STK flow already recorded this
      // payment, the C2B notice is a duplicate and must not add to totals.
      const c2bRef = db.collection('users').doc(businessId).collection('transactions').doc(TransID);
      if (!(await claimC2BReceipt({ businessId, transId: TransID, path: c2bRef.path }))) {
        console.log(`[C2B Confirmation] ${TransID} already recorded by the STK flow; ignoring the C2B notice`);
        return;
      }

      await c2bRef.set({
        transactionId: TransID,
        transactionType: TransactionType,
        transactionTime: TransTime,
        amount: Number(TransAmount),
        shortCode: String(BusinessShortCode),
        billRefNumber: BillRefNumber || null,
        invoiceNumber: InvoiceNumber || null,
        orgAccountBalance: OrgAccountBalance || null,
        thirdPartyTransID: ThirdPartyTransID || null,
        phone: maskedPhone,
        firstName: FirstName || null,
        middleName: MiddleName || null,
        lastName: LastName || null,
        businessId,
        ghlLocationId: bizData?.ghlLocationId || null,
        ghlContactId: null,
        status: 'success',
        source: 'c2b',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      await db.collection('users').doc(businessId).collection('audit').add({
        event: 'c2b_payment_confirmed',
        transactionId: TransID,
        shortCode: String(BusinessShortCode),
        businessId,
        method: 'c2b',
        amount: Number(TransAmount),
        phone: maskedPhone,
        timestamp: FieldValue.serverTimestamp(),
        success: true,
      });

      if (bizData?.ghlLocationId) {
        const contactId = await findOrCreateContact({
          phone: String(MSISDN),
          locationId: bizData.ghlLocationId,
        });

        if (contactId) {
          await db.collection('users').doc(businessId).collection('transactions').doc(TransID)
            .update({ ghlContactId: contactId });

          await updateContactPayment({
            contactId,
            amount: Number(TransAmount),
            accountRef: BillRefNumber || TransID,
            receiptNumber: TransID,
            locationId: bizData.ghlLocationId,
            method: 'mpesa',
          });

          await createContactNote({
            contactId,
            body: `M-Pesa C2B payment received\nAmount: KES ${TransAmount}\nTransaction: ${TransID}\nReference: ${BillRefNumber || TransID}\nDate: ${new Date().toISOString()}`,
          });

          const workflowId = process.env.DARAJA_GHL_WORKFLOW_ID;
          if (workflowId) {
            await triggerGHLWorkflow({ contactId, workflowId });
          }
        }
      }
    } catch (e) {
      console.error(`[C2B Confirmation] Async processing error: ${e.message}`);
    }
  });
});

// GET /api/mpesa/health
router.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    env: process.env.DARAJA_ENV || 'sandbox',
    timestamp: new Date().toISOString(),
  });
});

module.exports = router;
