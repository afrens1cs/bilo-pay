'use client';

import { useState } from 'react';
import { Button, Dialog, Field, Icon, Tip, inputCls } from './ui';
import { STUDIOS, classById, fmtTime, KES } from '../lib/data';
import { studentName } from '../lib/fees';

const BLANK = {
  firstName: '', middleName: '', lastName: '', dob: '', gender: 'Female',
  level: '', studio: 'LAVINGTON', email: '', phone: '', isNew: true, enrolments: [],
};

const fmtDob = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

export function Students({ students, onSave, onUnenrol, onEnrol }) {
  const [tip, setTip] = useState(true);
  const [editing, setEditing] = useState(null);   // student draft or null
  const [schedule, setSchedule] = useState(null); // student id or null

  const scheduled = students.find((s) => s.id === schedule);

  return (
    <div className="p-2 sm:p-4">
      {tip && (
        <div className="mx-auto mb-3 max-w-3xl">
          <Tip onClose={() => setTip(false)}>
            <p className="font-bold">Gorgeous!</p>
            <p className="mt-1">You can now start enrolling students in classes by clicking the <b>Enrol</b> button. This will take you to a new screen where you can view all available schedules.</p>
          </Tip>
        </div>
      )}
      <div className="mb-3 flex justify-end">
        <Button onClick={() => setEditing({ ...BLANK })}><Icon name="plus" className="h-5 w-5" /> Add Student</Button>
      </div>

      <div className="overflow-hidden rounded bg-white shadow-sm">
        <div className="hidden grid-cols-3 border-b border-slate-200 px-4 py-3 text-sm font-medium sm:grid">
          <span>Student Info</span>
          <span className="border-l border-slate-300 pl-6">Contact Info</span>
          <span className="border-l border-slate-300 pl-6">Options</span>
        </div>
        {students.length === 0 && <p className="px-4 py-10 text-center text-sm text-slate-500">No students yet. Click “Add Student”.</p>}
        {students.map((s) => (
          <div key={s.id} className="grid gap-4 border-b border-slate-200 px-4 py-4 sm:grid-cols-3">
            <div className="space-y-2 text-sm">
              <p className="text-lg">{studentName(s)}</p>
              <p className="flex items-center gap-2"><Icon name="cake" className="h-5 w-5" /> {fmtDob(s.dob)}</p>
              <p className="flex items-center gap-2"><Icon name="school" className="h-5 w-5" /> {s.level || 'Other'}</p>
              <p>Gender: {s.gender}</p>
              <p>Assigned Studio: {s.studio}</p>
              {s.enrolments.length > 0 && (
                <p className="text-xs text-slate-500">{s.enrolments.length} class{s.enrolments.length === 1 ? '' : 'es'} this term</p>
              )}
            </div>
            <div className="space-y-3 text-sm text-slate-700">
              <p className="flex items-center gap-2"><Icon name="mail" className="h-5 w-5" /> {s.email}</p>
              <p className="flex items-center gap-2"><Icon name="phone" className="h-5 w-5" /> {s.phone}</p>
              <p className="flex items-center gap-2"><Icon name="chat" className="h-5 w-5" /></p>
            </div>
            <div className="flex flex-row flex-wrap gap-2 sm:flex-col sm:items-start">
              <Button variant="stroked" className="w-28" onClick={() => setEditing({ ...s })}><Icon name="edit" className="h-4 w-4" /> Edit Info</Button>
              <Button variant="stroked" className="w-28" onClick={() => setSchedule(s.id)}><Icon name="school" className="h-4 w-4" /> Schedule</Button>
              <Button className="w-28" onClick={() => onEnrol(s.id)}><Icon name="star" className="h-4 w-4" /> Enrol</Button>
            </div>
          </div>
        ))}
      </div>

      <StudentDialog
        draft={editing}
        onClose={() => setEditing(null)}
        onSave={(s) => { onSave(s); setEditing(null); }}
      />

      <Dialog
        open={!!scheduled}
        onClose={() => setSchedule(null)}
        title={scheduled ? `${studentName(scheduled)} — Schedule` : ''}
        wide
        actions={<Button onClick={() => { const id = schedule; setSchedule(null); onEnrol(id); }}>Enrol in more classes</Button>}
      >
        {scheduled && scheduled.enrolments.length === 0 && (
          <p className="text-sm text-slate-500">Not enrolled in any classes yet.</p>
        )}
        {scheduled && scheduled.enrolments.map(classById).filter(Boolean).map((c) => (
          <div key={c.id} className="flex items-center justify-between gap-3 border-b border-slate-100 py-3 text-sm">
            <div>
              <p className="font-medium">{c.name} <span className="text-slate-500">({c.code})</span></p>
              <p className="text-slate-500">{c.day} {fmtTime(c.start)} – {fmtTime(c.end)} · {c.studio} · {c.teacher}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-slate-700">{KES(c.fee)}</span>
              <Button variant="danger" onClick={() => onUnenrol(scheduled.id, c.id)}>Remove</Button>
            </div>
          </div>
        ))}
      </Dialog>
    </div>
  );
}

function StudentDialog({ draft, onClose, onSave }) {
  const [form, setForm] = useState(draft);
  const [prev, setPrev] = useState(draft);
  if (draft !== prev) { setPrev(draft); setForm(draft); }
  if (!form) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const valid = form.firstName.trim() && form.lastName.trim();

  return (
    <Dialog
      open
      onClose={onClose}
      title={form.id ? 'Edit Student' : 'Add Student'}
      wide
      actions={<>
        <Button variant="text" onClick={onClose}>Cancel</Button>
        <Button disabled={!valid} onClick={() => onSave({ ...form, id: form.id || `s${Date.now()}` })}>Save</Button>
      </>}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="First name *"><input className={inputCls} value={form.firstName} onChange={set('firstName')} /></Field>
        <Field label="Middle name"><input className={inputCls} value={form.middleName} onChange={set('middleName')} /></Field>
        <Field label="Last name *"><input className={inputCls} value={form.lastName} onChange={set('lastName')} /></Field>
        <Field label="Date of birth"><input className={inputCls} type="date" value={form.dob} onChange={set('dob')} /></Field>
        <Field label="Gender">
          <select className={inputCls} value={form.gender} onChange={set('gender')}>
            <option>Female</option><option>Male</option><option>Other</option>
          </select>
        </Field>
        <Field label="Assigned studio">
          <select className={inputCls} value={form.studio} onChange={set('studio')}>
            {STUDIOS.map((s) => <option key={s}>{s}</option>)}
          </select>
        </Field>
        <Field label="Current level / grade"><input className={inputCls} value={form.level} onChange={set('level')} placeholder="e.g. Ballet Grade 3" /></Field>
        <Field label="Student email"><input className={inputCls} type="email" value={form.email} onChange={set('email')} /></Field>
        <Field label="Student phone"><input className={inputCls} value={form.phone} onChange={set('phone')} /></Field>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.isNew} onChange={set('isNew')} className="h-4 w-4 accent-primary" />
        New student (one-off registration fee)
      </label>
    </Dialog>
  );
}
