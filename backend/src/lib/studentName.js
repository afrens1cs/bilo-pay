// The student a payment is for. Pure helpers plus one insert wrapper.

// What a payer typed: printable text, single spaces, at most 120 characters.
function cleanStudentName(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
}

// All named students on an invoice, comma-separated ('' if none).
function invoiceStudents(invoice) {
  return (invoice?.students || [])
    .map((s) => cleanStudentName(s?.studentName))
    .filter(Boolean)
    .join(', ')
    .slice(0, 200);
}

// A Paybill with no fixed account number is paid to the student's name, so the
// payment link must ask for it.
const studentNameRequired = (biz) => !!biz && biz.accountType !== 'till' && !biz.accountNumber;

// Inserts a transactions row. If the student_name migration hasn't been applied
// yet, the row is saved without the name rather than lost: by the time we
// insert, the M-Pesa prompt is already on the payer's phone.
async function insertTransaction(c, row, opts) {
  try {
    return await c.insert('transactions', row, opts);
  } catch (e) {
    if (e && e.code === '42703' && /student_name/.test(e.message || '') && 'studentName' in row) {
      console.warn('[Transactions] student_name column missing (apply migration 20261217010000); saving without it');
      const { studentName, ...rest } = row; // eslint-disable-line no-unused-vars
      return c.insert('transactions', rest, opts);
    }
    throw e;
  }
}

module.exports = { cleanStudentName, invoiceStudents, studentNameRequired, insertTransaction };
