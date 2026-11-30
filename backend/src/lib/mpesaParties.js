// Who an STK push is addressed to. Pure, so Paybill vs Till is unit-tested.
//
// Paybill (CustomerPayBillOnline): BusinessShortCode = PartyB = the paybill;
//   AccountReference = the paybill account number customers pay to.
// Till (CustomerBuyGoodsOnline): BusinessShortCode = the store (head office)
//   number the passkey was issued for, PartyB = the till number. Many small
//   tills are their own store, so the store number defaults to the till.
function stkParties(biz, { accountRef } = {}) {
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
    accountReference: String(biz?.accountNumber || accountRef || 'Payment').slice(0, 12),
  };
}

// The shortcode STK status queries must use (the one the password is built from).
const stkQueryShortcode = (biz) => stkParties(biz).businessShortCode;

module.exports = { stkParties, stkQueryShortcode };
