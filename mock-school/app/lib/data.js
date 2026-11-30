// Static school data for the mock DCK (Dance Center Kenya) students' portal.
// Mirrors what dck.acumevo.com shows; in production all of this lives in Acuemevo.

export const SCHOOL = {
  name: 'Dance Center Kenya',
  term: 'September 2026',
  termStart: '2026-08-31',
  halfTermStart: '2026-10-12',
  halfTermEnd: '2026-10-18',
  termEnd: '2026-12-07',
};

export const STUDIOS = ['LAVINGTON', 'NEW MUTHAIGA', 'KAREN-HARDY'];

// SANDBOX amounts (KES 1–3) so M-Pesa sandbox payments stay tiny. Real DCK
// values: registration 2,500 · cap 81,000 · competitive gymnastics 135,000.
export const FEES = {
  registration: 1,     // one-off, new students
  capped: 8,           // students taking > 6 hours/week
  cappedHours: 6,
  competitiveGym: 3,   // competitive gymnastics (covers all their classes)
  siblingDiscounts: [0, 0.10, 0.20], // 1st, 2nd, 3rd+ highest bill
};

// Term fee by class type — SANDBOX prices (KES 1–3). Swap for DCK's real price list.
const PRICE = {
  early:   1, // Pre-School, Pre-Primary, Play Group
  graded:  2, // Primary, Grade 1–5
  senior:  3, // Intermediate, Advanced, Pointe, Vocational
  gym:     2, // recreational gymnastics
  comp:    FEES.competitiveGym,
  other:   1, // Hip Hop, Tap, Musical Theatre, Contemporary
};

// Lavington timetable, transcribed from the Acuemevo schedule matrix.
// [code suffix, name, teacher, day, lane, start, end, price type]
const TEMPLATE = [
  ['B104', 'Ballet Beginning Pointe',        'Lavender Orisa',     'Monday',    1, '16:45', '17:15', 'senior'],
  ['B105', 'Ballet Intermediate Foundation', 'Cooper Rust',        'Monday',    1, '17:15', '18:00', 'senior'],
  ['B106', 'Ballet Grade 5',                 'Cooper Rust',        'Monday',    1, '18:00', '18:45', 'graded'],
  ['B107', 'Ballet Advanced 2',              'Cooper Rust',        'Monday',    1, '18:45', '19:45', 'senior'],
  ['B101', 'Ballet Pre-School',              'Alvin Weru',         'Monday',    2, '15:45', '16:15', 'early'],
  ['B102', 'Ballet Pre-Primary',             'Alvin Weru',         'Monday',    2, '16:15', '17:00', 'early'],
  ['B103', 'Ballet Grade 4',                 'Lavender Orisa',     'Monday',    2, '17:15', '18:15', 'graded'],
  ['G107', 'Gymnastics Competitive',         'Kevin Njoroge',      'Monday',    3, '16:30', '19:30', 'comp'],
  ['B201', 'Ballet Intermediate',            'Cooper Rust',        'Tuesday',   1, '16:15', '17:15', 'senior'],
  ['B202', 'Ballet Advanced Pointe',         'Cooper Rust',        'Tuesday',   1, '17:30', '18:00', 'senior'],
  ['B203', 'Ballet Advanced Pas de Deux',    'Cooper Rust',        'Tuesday',   1, '18:15', '18:45', 'senior'],
  ['B204', 'Ballet Advanced 1',              'Cooper Rust',        'Tuesday',   1, '18:45', '19:45', 'senior'],
  ['B205', 'Ballet Primary',                 'Charles Kamau',      'Tuesday',   2, '16:15', '17:00', 'graded'],
  ['T206', 'Tap Bronze (6 to 10yrs)',        'Charles Kamau',      'Tuesday',   2, '17:15', '17:45', 'other'],
  ['M207', 'Musical Theatre Silver',         'Charles Kamau',      'Tuesday',   2, '18:00', '18:45', 'other'],
  ['B208', 'Ballet Grade 2',                 'Maylene Chenjerayi', 'Tuesday',   3, '16:15', '17:15', 'graded'],
  ['B209', 'Ballet Intermediate Foundation', 'Maylene Chenjerayi', 'Tuesday',   3, '17:30', '18:00', 'senior'],
  ['B210', 'Intermediate Foundation Pointe', 'Maylene Chenjerayi', 'Tuesday',   3, '18:00', '19:15', 'senior'],
  ['G301', 'Gymnastics Play Group',          'Richard Kamau',      'Wednesday', 1, '15:45', '16:15', 'early'],
  ['G302', 'Gymnastics Level 2',             'Kevin Njoroge',      'Wednesday', 1, '16:15', '17:00', 'gym'],
  ['B301', 'Vocational Open Ballet',         'Lavender Orisa',     'Wednesday', 1, '17:30', '18:45', 'senior'],
  ['G306', 'Gymnastics Level 1',             'Mitchelle Onyango',  'Wednesday', 3, '16:15', '17:00', 'gym'],
  ['G303', 'Gymnastics Level 3/4',           'Kevin Njoroge',      'Wednesday', 3, '17:15', '19:15', 'gym'],
  ['B401', 'Ballet Grade 3',                 'Cooper Rust',        'Thursday',  1, '16:30', '17:15', 'graded'],
  ['B402', 'Ballet Pre-Pointe',              'Cooper Rust',        'Thursday',  1, '17:30', '18:00', 'senior'],
  ['B403', 'Ballet Advanced Foundation',     'Cooper Rust',        'Thursday',  1, '18:00', '19:00', 'senior'],
  ['C409', 'Platinum Contemporary',          'Anna Muinonen',      'Thursday',  1, '19:15', '20:00', 'other'],
  ['H402', 'Hip Hop Silver',                 'Bolt',               'Thursday',  2, '16:15', '17:00', 'other'],
  ['H403', 'Hip Hop Gold',                   'Bolt',               'Thursday',  2, '17:15', '18:00', 'other'],
  ['H404', 'Hip Hop Platinum',               'Bolt',               'Thursday',  2, '18:00', '18:45', 'other'],
  ['B405', 'Ballet Grade 1',                 'Maylene Chenjerayi', 'Thursday',  3, '16:15', '17:00', 'graded'],
  ['B406', 'Ballet Grade 4',                 'Maylene Chenjerayi', 'Thursday',  3, '17:15', '18:00', 'graded'],
  ['B407', 'Ballet Beginning Pointe',        'Maylene Chenjerayi', 'Thursday',  3, '18:15', '18:45', 'senior'],
  ['B501', 'Ballet Grade 1',                 'Alvin Weru',         'Friday',    1, '16:00', '16:45', 'graded'],
  ['B502', 'Ballet Grade 3',                 'Alvin Weru',         'Friday',    1, '17:00', '17:45', 'graded'],
  ['G503', 'Gymnastics Level 1',             'Richard Kamau',      'Friday',    2, '16:00', '16:45', 'gym'],
  ['H504', 'Hip Hop Silver',                 'Bolt',               'Friday',    2, '17:00', '17:45', 'other'],
];

export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
export const LANES = 4;

const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

// Same template at each studio with a studio prefix (L/N/K). Competitive
// gymnastics only runs at Lavington, which has the equipment.
export const CLASSES = STUDIOS.flatMap((studio) => {
  const p = studio[0] === 'L' ? 'L' : studio[0] === 'N' ? 'N' : 'K';
  return TEMPLATE
    .filter(([code]) => studio === 'LAVINGTON' || code !== 'G107')
    .map(([code, name, teacher, day, lane, start, end, type]) => ({
      id: `${p}${code}`,
      code: `${p}${code}`,
      name, teacher, day, lane, start, end, studio,
      competitive: type === 'comp',
      fee: PRICE[type],
      startMin: toMin(start),
      endMin: toMin(end),
      hours: (toMin(end) - toMin(start)) / 60,
    }));
});

export const classById = (id) => CLASSES.find((c) => c.id === id);

export const fmtTime = (t) => {
  const [h, m] = t.split(':').map(Number);
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export const KES = (n) => `KES ${Math.round(Number(n || 0)).toLocaleString('en-KE')}`;

export const PAYMENT_DETAILS = {
  paybill: '4122761',
  account: "STUDENT'S FULL NAME",
  bank: 'I&M Bank Limited',
  accountName: 'The Dance Centre Limited',
  accountNo: '00801048881210',
  bankCode: '57',
  branchCode: '008',
  swift: 'IMBLKENAXXX',
};
