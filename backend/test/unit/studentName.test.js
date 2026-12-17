const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanStudentName, invoiceStudents, studentNameRequired } = require('../../src/lib/studentName');
const { stkParties } = require('../../src/lib/mpesaParties');

test('cleanStudentName: trims, collapses spaces, strips control chars and angle brackets, caps at 120', () => {
  assert.equal(cleanStudentName('  Amani \t Wanjiru\n Mwangi '), 'Amani Wanjiru Mwangi');
  assert.equal(cleanStudentName('<script>x</script>'), 'script x /script');
  assert.equal(cleanStudentName(null), '');
  assert.equal(cleanStudentName('a'.repeat(200)).length, 120);
});

test('invoiceStudents joins every named student', () => {
  assert.equal(invoiceStudents({ students: [{ studentName: 'Amani' }, { studentName: '' }, { studentName: 'Baraka' }] }), 'Amani, Baraka');
  assert.equal(invoiceStudents({}), '');
});

test('studentNameRequired: only a Paybill without a fixed account number', () => {
  assert.equal(studentNameRequired({ accountType: 'paybill', accountNumber: null }), true);
  assert.equal(studentNameRequired({ accountType: 'paybill', accountNumber: 'DCK' }), false);
  assert.equal(studentNameRequired({ accountType: 'till' }), false);
  assert.equal(studentNameRequired(null), false);
});

test('a typed student name becomes the Paybill account reference (12 chars)', () => {
  const p = stkParties({ accountType: 'paybill', shortcode: '4122761' }, { accountRef: 'Payment', studentName: 'Amani Wanjiru Mwangi' });
  assert.equal(p.accountReference, 'Amani Wanjir');
});
