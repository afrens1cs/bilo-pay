// Who an STK push is addressed to. Pure, so Paybill vs Till is unit-tested.
//
// Paybill (CustomerPayBillOnline): BusinessShortCode = PartyB = the paybill;
//   AccountReference = the business's fixed account number if it has one
//   (e.g. a bank paybill), else the student's name, else the caller's ref.
// Till (CustomerBuyGoodsOnline): BusinessShortCode = the store (head office)
//   number the passkey was issued for, PartyB = the till number. Many small
//   tills are their own store, so the store number defaults to the till.
// M-Pesa shows AccountReference on the payer's prompt and the paybill
// statement; Daraja allows at most 12 characters. Letters, digits and spaces.
function toAccountReference(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 12).trim();
}

// The first named student on an invoice, as an account reference ('' if none).
function studentReference(invoice) {
  const s = (invoice?.students || []).find((x) => x && String(x.studentName || '').trim());
  return s ? toAccountReference(s.studentName) : '';
}

function stkParties(biz, { accountRef, studentName } = {}) {
  if (biz?.accountType === 'till') {
    const till = String(biz.shortcode);
    return {
      transactionType: 'CustomerBuyGoodsOnline',
      businessShortCode: String(biz.storeNumber || till),
      partyB: till,
      accountReference: String(accountRef || 'Payment').slice(0, 12),
    };
  }
  return {
    transactionType: 'CustomerPayBillOnline',
    businessShortCode: String(biz.shortcode),
    partyB: String(biz.shortcode),
    accountReference: biz?.accountNumber
      ? String(biz.accountNumber).slice(0, 12)
      : (toAccountReference(studentName) || String(accountRef || 'Payment').slice(0, 12)),
  };
}

// The shortcode STK status queries must use (the one the password is built from).
const stkQueryShortcode = (biz) => stkParties(biz).businessShortCode;

module.exports = { stkParties, stkQueryShortcode, toAccountReference, studentReference };
