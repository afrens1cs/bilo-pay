// Term bill calculation following DCK's published payment rules:
//  - per-class term fee
//  - KES 2,500 registration for new students
//  - fees capped at KES 81,000 for students taking > 6 hours/week
//  - competitive gymnasts pay the flat competitive fee (covers their other classes)
//  - sibling discount: 10% off 2nd highest bill, 20% off 3rd (and beyond)
//  - late penalty: 10% after half term, 20% after end of term
// Line descriptions are worded so BiloPay's QuickBooks mapping picks the right
// product (Dance Classes / Registration Fees / Discount / Penalty).

import { FEES, SCHOOL, classById } from './data';

export const studentName = (s) => [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');

function studentBill(student) {
  const classes = (student.enrolments || []).map(classById).filter(Boolean);
  const lines = [];
  const comp = classes.find((c) => c.competitive);
  const hours = classes.reduce((h, c) => h + c.hours, 0);

  if (comp) {
    lines.push({ description: `${comp.name} (${comp.code}) — capped fee`, amount: comp.fee, classId: comp.id });
    classes.filter((c) => c !== comp).forEach((c) =>
      lines.push({ description: `${c.name} (${c.code}) — included in capped fee`, amount: 0, classId: c.id }));
  } else {
    classes.forEach((c) => lines.push({ description: `${c.name} (${c.code})`, amount: c.fee, classId: c.id }));
    const classTotal = classes.reduce((s, c) => s + c.fee, 0);
    if (hours > FEES.cappedHours && classTotal > FEES.capped) {
      lines.push({ description: `Capped fees adjustment (${hours.toFixed(1)} hrs/week)`, amount: FEES.capped - classTotal });
    }
  }

  if (student.isNew && classes.length) {
    lines.push({ description: 'Registration Fee (new student)', amount: FEES.registration });
  }

  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  return { student, lines, hours, subtotal };
}

function penaltyRate(today) {
  const d = today.toISOString().slice(0, 10);
  if (d > SCHOOL.termEnd) return 0.2;
  if (d > SCHOOL.halfTermEnd) return 0.1;
  return 0;
}

export function computeBill(students, today = new Date()) {
  const bills = students.map(studentBill).filter((b) => b.lines.length);

  // Sibling discount by bill size, highest first.
  [...bills].sort((a, b) => b.subtotal - a.subtotal).forEach((b, i) => {
    const rate = FEES.siblingDiscounts[Math.min(i, FEES.siblingDiscounts.length - 1)];
    const amount = Math.round(b.subtotal * rate);
    if (amount > 0) b.lines.push({ description: `Sibling Discount (${rate * 100}%)`, amount: -amount });
  });

  const rate = penaltyRate(today);
  bills.forEach((b) => {
    const base = b.lines.reduce((s, l) => s + l.amount, 0);
    const penalty = Math.round(base * rate);
    if (penalty > 0) b.lines.push({ description: `Late Payment Penalty (${rate * 100}%)`, amount: penalty });
    b.total = b.lines.reduce((s, l) => s + l.amount, 0);
  });

  const total = bills.reduce((s, b) => s + b.total, 0);
  return { bills, total };
}

// Flat line items for the BiloPay invoice: each line prefixed with the student.
export function invoiceLines(bill) {
  return bill.bills.flatMap((b) =>
    b.lines
      .filter((l) => l.amount !== 0)
      .map((l) => ({ description: `${studentName(b.student)} — ${l.description}`, amount: l.amount })));
}
