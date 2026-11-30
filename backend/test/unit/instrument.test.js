const test = require('node:test');
const assert = require('node:assert');
const { scrub, beforeSend, normalizeForGrouping } = require('../../src/instrument');

test('scrub removes Kenyan phone numbers in all common formats', () => {
  for (const p of ['254712345678', '+254712345678', '0712345678', '254112345678', '0112345678']) {
    assert.strictEqual(scrub(`payer ${p} paid`), 'payer [phone] paid', p);
  }
});

test('scrub removes emails and secret query params', () => {
  assert.strictEqual(scrub('mail parent@school.ac.ke failed'), 'mail [email] failed');
  assert.strictEqual(
    scrub('/api/mpesa/callback?token=abc123&x=1'),
    '/api/mpesa/callback?token=[Filtered]&x=1',
  );
  assert.strictEqual(scrub('/cb?code=XYZ&state=s1'), '/cb?code=[Filtered]&state=[Filtered]');
});

test('scrub leaves amounts and receipt numbers alone', () => {
  assert.strictEqual(scrub('M-Pesa SGL7H2K9QX (KES 15000) received'), 'M-Pesa SGL7H2K9QX (KES 15000) received');
});

test('beforeSend drops request body, headers, cookies, query and user', () => {
  const ev = beforeSend({
    message: 'failed for 0712345678',
    request: { url: 'https://x/api/mpesa/callback?token=s3cret', data: { Body: { phone: '254712345678' } },
      headers: { authorization: 'Bearer t' }, cookies: { a: 'b' }, query_string: 'token=s3cret' },
    user: { ip_address: '1.2.3.4' },
    extra: { arguments: ['x', { phone: '254712345678', email: 'a@b.co' }] },
    exception: { values: [{ value: 'STK failed for 254712345678' }] },
  });
  assert.strictEqual(ev.request.data, undefined);
  assert.strictEqual(ev.request.headers, undefined);
  assert.strictEqual(ev.request.cookies, undefined);
  assert.strictEqual(ev.request.query_string, '[Filtered]');
  assert.strictEqual(ev.request.url, 'https://x/api/mpesa/callback?token=[Filtered]');
  assert.strictEqual(ev.user, undefined);
  assert.strictEqual(ev.message, 'failed for [phone]');
  assert.deepStrictEqual(ev.extra.arguments[1], { phone: '[phone]', email: '[email]' });
  assert.strictEqual(ev.exception.values[0].value, 'STK failed for [phone]');
});

test('console events group by message shape, not by receipt or invoice', () => {
  const a = beforeSend({ logger: 'console', message: '[RECONCILE] M-Pesa SGL7H2K9QX (KES 15000) received but invoice INV-0042 not updated' });
  const b = beforeSend({ logger: 'console', message: '[RECONCILE] M-Pesa TAB1C2D3E4 (KES 250) received but invoice INV-0107 not updated' });
  assert.deepStrictEqual(a.fingerprint, b.fingerprint);
  assert.notDeepStrictEqual(
    a.fingerprint,
    beforeSend({ logger: 'console', message: '[Daraja] STK Push failed: HTTP 500' }).fingerprint,
  );
  assert.strictEqual(normalizeForGrouping('x').length <= 200, true);
});
