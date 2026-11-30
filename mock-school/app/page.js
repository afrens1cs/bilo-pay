'use client';

// Mock of the Dance Center Kenya students' portal (dck.acumevo.com).
// Parent signs in → My Family → adds students → enrols them in classes from the
// timetable → Billing shows the term statement → "Pay Now" creates a BiloPay
// invoice and opens the BiloPay M-Pesa payment page.

import { useState } from 'react';
import { Drawer, Tabs, TopBar } from './components/Shell';
import { FamilyInfo, Home, Login } from './components/Pages';
import { Students } from './components/Students';
import { Timetable } from './components/Timetable';
import { Billing } from './components/Billing';
import { usePortalState } from './lib/store';

const TABS = [
  { id: 'info', label: 'Family Info' },
  { id: 'students', label: 'Students' },
  { id: 'billing', label: 'Billing' },
];

export default function Portal() {
  const { state, update, reset, ready } = usePortalState();
  const [view, setView] = useState({ page: 'home' }); // home | family(tab) | enrol(studentId)
  const [drawer, setDrawer] = useState(false);

  if (!ready) return null;

  if (!state.signedIn) {
    return (
      <Login
        defaultEmail={state.family.email}
        onSignIn={(email) => update((s) => ({ ...s, signedIn: true, family: { ...s.family, email } }))}
      />
    );
  }

  const goFamily = (tab) => setView({ page: 'family', tab });
  const setStudents = (fn) => update((s) => ({ ...s, students: fn(s.students) }));
  const enrolStudent = view.page === 'enrol' && state.students.find((s) => s.id === view.studentId);

  const saveStudent = (st) => setStudents((list) =>
    list.some((x) => x.id === st.id) ? list.map((x) => (x.id === st.id ? st : x)) : [...list, st]);
  const enrol = (sid, cid) => setStudents((list) => list.map((x) =>
    x.id === sid && !x.enrolments.includes(cid) ? { ...x, enrolments: [...x.enrolments, cid] } : x));
  const unenrol = (sid, cid) => setStudents((list) => list.map((x) =>
    x.id === sid ? { ...x, enrolments: x.enrolments.filter((c) => c !== cid) } : x));

  return (
    <div className="min-h-screen">
      <TopBar
        onMenu={() => setDrawer((d) => !d)}
        onBack={enrolStudent ? () => goFamily('students') : null}
        showTerm={view.page === 'family' && view.tab === 'billing'}
        email={state.family.email}
        onSignOut={() => { update((s) => ({ ...s, signedIn: false })); setView({ page: 'home' }); }}
        onReset={() => { reset(); setView({ page: 'home' }); }}
      />
      <Drawer
        open={drawer}
        current={view.page === 'home' ? 'home' : 'family'}
        onClose={() => setDrawer(false)}
        onNavigate={(id) => { if (id === 'home') setView({ page: 'home' }); else goFamily('info'); if (window.innerWidth < 768) setDrawer(false); }}
      />

      <main className={drawer ? 'md:pl-72' : ''}>
        {view.page === 'home' && <Home onProfile={() => goFamily('info')} />}

        {view.page === 'family' && (
          <>
            <Tabs tabs={TABS} active={view.tab} onChange={goFamily} />
            {view.tab === 'info' && (
              <FamilyInfo family={state.family} onSave={(family) => update((s) => ({ ...s, family }))} />
            )}
            {view.tab === 'students' && (
              <Students
                students={state.students}
                onSave={saveStudent}
                onUnenrol={unenrol}
                onEnrol={(studentId) => setView({ page: 'enrol', studentId })}
              />
            )}
            {view.tab === 'billing' && <Billing state={state} update={update} />}
          </>
        )}

        {enrolStudent && (
          <Timetable
            student={enrolStudent}
            onEnrol={(cid) => enrol(enrolStudent.id, cid)}
            onUnenrol={(cid) => unenrol(enrolStudent.id, cid)}
            onBack={() => goFamily('students')}
            onBilling={() => goFamily('billing')}
          />
        )}
      </main>
    </div>
  );
}
