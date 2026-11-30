'use client';

import { useState } from 'react';
import { Button, Dialog, Icon, Tip } from './ui';
import { CLASSES, DAYS, LANES, SCHOOL, STUDIOS, fmtTime, KES } from '../lib/data';
import { studentName } from '../lib/fees';

const START = 14 * 60;   // 2:00 PM
const END = 21 * 60;     // 9:00 PM
const PX_PER_MIN = 0.8;  // 48px per hour
const LANE_W = 92;

export function Timetable({ student, onEnrol, onUnenrol, onBack, onBilling }) {
  const [tip, setTip] = useState(true);
  const [studio, setStudio] = useState(student.studio);
  const [picked, setPicked] = useState(null);

  const classes = CLASSES.filter((c) => c.studio === studio);
  const hours = [];
  for (let m = START; m <= END; m += 60) hours.push(m);
  const enrolled = new Set(student.enrolments);
  const isEnrolled = picked && enrolled.has(picked.id);

  return (
    <div className="p-1 sm:p-1.5">
      {tip && (
        <Tip onClose={() => setTip(false)}>
          <p>On this screen, you&apos;ll find all the available lessons you can enrol in. Here are a few tips:</p>
          <ol className="ml-6 mt-1 list-decimal">
            <li>Click on a class to view details such as the price and follow the steps to enrol.</li>
            <li>Use the dropdown menu at the top of the schedule matrix to switch between studios and see classes available at different locations.</li>
            <li>Once you enrol, the class box will change colour, making it easy to identify the classes you&apos;re already enrolled in.</li>
            <li>To return to the previous screen, click the &quot;&lt;&quot; button located on the left side of the blue bar at the top.</li>
            <li>You can close this box by clicking the &quot;X&quot; in the top right corner.</li>
          </ol>
        </Tip>
      )}

      <div className="my-2 flex flex-wrap items-center gap-3 px-1">
        <select className="bg-transparent text-sm outline-none" defaultValue={SCHOOL.term}>
          <option>{SCHOOL.term}</option>
        </select>
        <select className="bg-transparent text-sm outline-none" value={studio} onChange={(e) => setStudio(e.target.value)}>
          {STUDIOS.map((s) => <option key={s}>{s}</option>)}
        </select>
        <span className="text-sm text-slate-500">Enrolling: <b className="text-slate-800">{studentName(student)}</b></span>
        <div className="ml-auto flex gap-2">
          <Button variant="stroked" onClick={onBilling}>View Billing</Button>
          <Button onClick={onBack}>Return to Students Page</Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded border border-slate-200 bg-white">
        <div style={{ width: 52 + DAYS.length * LANES * LANE_W }}>
          {/* Header: days with lane numbers */}
          <div className="sticky top-0 z-10 flex border-b border-slate-200 bg-white text-sm">
            <div className="flex w-[52px] shrink-0 items-center justify-center border-r border-slate-200">
              <Icon name="clock" className="h-6 w-6" />
            </div>
            {DAYS.map((d) => (
              <div key={d} className="border-r border-slate-200" style={{ width: LANES * LANE_W }}>
                <div className="py-2 text-center">{d}</div>
                <div className="flex border-t border-slate-200">
                  {Array.from({ length: LANES }, (_, i) => (
                    <div key={i} className="text-center text-xs" style={{ width: LANE_W }}>{i + 1}</div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Grid */}
          <div className="relative flex" style={{ height: (END - START) * PX_PER_MIN + 24 }}>
            <div className="w-[52px] shrink-0 border-r border-slate-200">
              {hours.map((m) => (
                <div key={m} className="absolute left-0 w-[52px] pr-1 text-right text-[10px] text-slate-600"
                  style={{ top: (m - START) * PX_PER_MIN }}>
                  {fmtTime(`${Math.floor(m / 60)}:00`)}
                </div>
              ))}
            </div>
            {DAYS.map((d) => (
              <div key={d} className="relative border-r border-slate-200" style={{ width: LANES * LANE_W }}>
                {hours.map((m) => (
                  <div key={m} className="absolute inset-x-0 border-t border-slate-100" style={{ top: (m - START) * PX_PER_MIN }} />
                ))}
                {classes.filter((c) => c.day === d).map((c) => {
                  const done = enrolled.has(c.id);
                  return (
                    <button
                      key={c.id}
                      onClick={() => setPicked(c)}
                      className={`absolute overflow-hidden rounded-sm border-2 border-slate-900 px-1 text-left leading-tight hover:brightness-95 ${
                        done ? 'bg-klass-done' : 'bg-klass'
                      }`}
                      style={{
                        left: (c.lane - 1) * LANE_W + 1,
                        width: LANE_W - 2,
                        top: (c.startMin - START) * PX_PER_MIN,
                        height: Math.max((c.endMin - c.startMin) * PX_PER_MIN, 22),
                      }}
                      title={`${c.name} — ${c.code}`}
                    >
                      <span className="block truncate text-[10px] font-bold">{c.name}</span>
                      <span className="block truncate text-[9px]">{c.code} / {c.teacher}</span>
                      <span className="block truncate text-[8px]">{done ? '✓ Enrolled' : 'Click here to register'}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      <Dialog
        open={!!picked}
        onClose={() => setPicked(null)}
        title={picked?.name}
        actions={picked && (isEnrolled ? (
          <>
            <Button variant="danger" onClick={() => { onUnenrol(picked.id); setPicked(null); }}>Remove from class</Button>
            <Button onClick={() => { setPicked(null); onBilling(); }}>Go to Billing</Button>
          </>
        ) : (
          <>
            <Button variant="stroked" onClick={() => { onEnrol(picked.id); setPicked(null); }}>Enrol &amp; keep browsing</Button>
            <Button onClick={() => { onEnrol(picked.id); setPicked(null); onBilling(); }}>Enrol</Button>
          </>
        ))}
      >
        {picked && (
          <dl className="grid grid-cols-[110px_1fr] gap-y-2 text-sm">
            <dt className="text-slate-500">Class code</dt><dd>{picked.code}</dd>
            <dt className="text-slate-500">Teacher</dt><dd>{picked.teacher}</dd>
            <dt className="text-slate-500">Studio</dt><dd>{picked.studio}</dd>
            <dt className="text-slate-500">When</dt><dd>Every {picked.day}, {fmtTime(picked.start)} – {fmtTime(picked.end)}</dd>
            <dt className="text-slate-500">Term</dt><dd>{SCHOOL.term}</dd>
            <dt className="text-slate-500">Term fee</dt>
            <dd className="font-medium">{KES(picked.fee)}{picked.competitive && <span className="font-normal text-slate-500"> (capped — covers all classes)</span>}</dd>
            <dt className="text-slate-500">Student</dt><dd>{studentName(student)}</dd>
          </dl>
        )}
      </Dialog>
    </div>
  );
}
