const { test } = require('node:test');
const assert = require('node:assert/strict');

// Loaded with email unconfigured; each test file runs in its own process.
delete process.env.BREVO_API_KEY;
const { sendMail, sendInvoiceEmail, sendPaymentReceiptEmail, sendReminderEmail, emailEnabled } = require('../../src/services/email');

const biz = { name: 'School' };

test('email is off without a Brevo key', () => {
  assert.equal(emailEnabled(), false);
});

test('an unconfigured server fails loudly instead of pretending to send', async () => {
  await assert.rejects(sendMail({ to: 'a@b.co', subject: 's', html: '<p/>' }), { code: 'email_not_configured' });
  await assert.rejects(sendInvoiceEmail({ biz, invoice: { parentEmail: 'a@b.co' } }), { code: 'email_not_configured' });
  await assert.rejects(sendPaymentReceiptEmail({ biz, to: 'a@b.co', amountPaid: 1, receiptNumber: 'X' }), { code: 'email_not_configured' });
});

test('reminders report skipped so the reminder log says why', async () => {
  assert.deepEqual(await sendReminderEmail({ biz, invoice: {}, reminder: {}, diffDays: 1 }), { skipped: true });
});
