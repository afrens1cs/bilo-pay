// Validation for expenses and school terms. Pure, so the form, the API and the
// CSV import all apply exactly the same rules.

const { isYmd, addDays, diffDays } = require('./dates');

const DEFAULT_CATEGORIES = [
  'Salaries', 'Rent', 'Utilities', 'Food & catering', 'Transport',
  'Learning materials', 'Maintenance', 'Other',
];
const RECURRENCES = ['none', 'weekly', 'monthly', 'termly', 'yearly'];
const RECURRENCE_ALIASES = {
  '': 'none', none: 'none', 'one-off': 'none', oneoff: 'none', 'one off': 'none', once: 'none', no: 'none',
  weekly: 'weekly', week: 'weekly',
  monthly: 'monthly', month: 'monthly',
  termly: 'termly', term: 'termly', 'per term': 'termly',
  yearly: 'yearly', annual: 'yearly', annually: 'yearly', year: 'yearly',
};
const MAX_CENTS = 100000000000; // KES 1 billion
const MAX_NOTE = 500;
const MAX_CATEGORY = 60;

// KES text → integer cents, or null. Accepts "12,500", "12500.5", "KES 1,000".
function parseAmountCents(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    const c = Math.round(v * 100);
    return Math.abs(v * 100 - c) < 1e-6 ? c : null;
  }
  const s = String(v ?? '').replace(/kes|ksh|sh/gi, '').replace(/[,\s]/g, '');
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
}

// YYYY-MM-DD or DD/MM/YYYY (Kenyan order) → YYYY-MM-DD, else ''.
function normDate(v) {
  const s = String(v ?? '').trim();
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  const ymd = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s.slice(0, 10);
  return isYmd(ymd) ? ymd : '';
}

const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// → { value } or { errors: {field: message} }. `today` bounds dates.
function validateExpense(input = {}, { today } = {}) {
  const errors = {};
  const amountCents = parseAmountCents(input.amount ?? (input.amountCents != null ? Number(input.amountCents) / 100 : undefined));
  if (amountCents == null) errors.amount = 'Enter an amount in KES, like 12500';
  else if (amountCents <= 0) errors.amount = 'The amount must be more than 0';
  else if (amountCents > MAX_CENTS) errors.amount = 'That amount is too large';

  const category = cleanText(input.category, MAX_CATEGORY + 1);
  if (!category) errors.category = 'Choose a category';
  else if (category.length > MAX_CATEGORY) errors.category = `Keep the category under ${MAX_CATEGORY} characters`;

  const spentOn = normDate(input.spentOn ?? input.date);
  if (!spentOn) errors.spentOn = 'Enter a date, like 2026-12-17';
  else if (spentOn < '2000-01-01') errors.spentOn = 'That date is too far in the past';
  else if (today && spentOn > addDays(today, 366)) errors.spentOn = 'That date is more than a year away';

  const rawRec = String(input.recurrence ?? 'none').trim().toLowerCase();
  const recurrence = RECURRENCE_ALIASES[rawRec];
  if (!recurrence) errors.recurrence = 'Choose one-off, weekly, monthly, termly or yearly';

  let recursUntil = null;
  const rawUntil = input.recursUntil ?? input.until;
  if (rawUntil != null && String(rawUntil).trim() !== '') {
    recursUntil = normDate(rawUntil);
    if (!recursUntil) errors.recursUntil = 'Enter an end date, like 2027-12-31';
    else if (recurrence === 'none') errors.recursUntil = 'Only recurring expenses have an end date';
    else if (spentOn && recursUntil < spentOn) errors.recursUntil = 'The end date can’t be before the first date';
  }

  const note = input.note == null ? '' : cleanText(input.note, MAX_NOTE + 1);
  if (note.length > MAX_NOTE) errors.note = `Keep the note under ${MAX_NOTE} characters`;

  if (Object.keys(errors).length) return { errors };
  return { value: { amountCents, category, spentOn, recurrence, recursUntil, note: note || null } };
}

// A school year's terms: [{ name, startsOn, endsOn }], at most 12, no overlaps.
function validateTerms(list) {
  if (!Array.isArray(list)) return { error: 'Send a list of terms' };
  if (list.length > 12) return { error: 'No more than 12 terms' };
  const terms = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i] || {};
    const name = cleanText(t.name, 61);
    const startsOn = normDate(t.startsOn);
    const endsOn = normDate(t.endsOn);
    if (!name || name.length > 60) return { error: `Term ${i + 1}: enter a name (up to 60 characters)` };
    if (!startsOn || !endsOn) return { error: `${name}: enter start and end dates` };
    if (endsOn < startsOn) return { error: `${name}: the end date is before the start date` };
    if (diffDays(startsOn, endsOn) > 200) return { error: `${name}: a term can’t be longer than 200 days` };
    terms.push({ name, startsOn, endsOn });
  }
  terms.sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  for (let i = 1; i < terms.length; i++) {
    if (terms[i].startsOn <= terms[i - 1].endsOn) return { error: `${terms[i - 1].name} and ${terms[i].name} overlap` };
  }
  return { terms };
}

module.exports = {
  DEFAULT_CATEGORIES, RECURRENCES, parseAmountCents, normDate, validateExpense, validateTerms, MAX_CENTS,
};
