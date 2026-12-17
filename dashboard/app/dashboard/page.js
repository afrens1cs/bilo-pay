'use client';
import { useEffect, useState, useCallback, useRef, useId } from 'react';
import { useRouter } from 'next/navigation';
import { supabase, onAuthChange, signOut, getIdToken, updateBusiness } from '@/lib/supabase';
import { fetchCustomers, fetchInvoices, watchInvoices, watchReminders, watchTransactions } from '@/lib/data';
import { apiFetch, readJson, saveMpesaSettings } from '@/lib/api';
import {
  FiFileText, FiSearch, FiChevronDown,
  FiTrash2, FiCheck, FiX, FiMail, FiExternalLink, FiUpload, FiLink,
  FiPlusCircle, FiAlertCircle, FiEdit2,
} from 'react-icons/fi';
import { MdSchool } from 'react-icons/md';
import {
  Sidebar, TransactionTable, PaymentLinkCard, MpesaSetupCard,
  OverviewIcon, InvoicesIcon, SettingsIcon,
  CheckIcon, PendingIcon, SendIcon, AlertIcon, BanIcon,
} from '@/components/bilopay';
import Modal, { ui, Spinner } from '@/components/bilopay/Modal';
import { UsersIcon, PlusIcon, ReportsIcon, QrIcon, SmsIcon, MailIcon as MailOutlineIcon, WalletIcon } from '@/components/bilopay/Icons';
import RemindButtons from '@/components/bilopay/invoices/RemindButtons';
import InvoicesRemindersCard from '@/components/bilopay/invoices/InvoicesRemindersCard';
import CsvImportModal from '@/components/bilopay/invoices/CsvImportModal';
import RecurringPanel from '@/components/bilopay/invoices/RecurringPanel';
import CustomersTab from '@/components/bilopay/customers/CustomersTab';
import ReminderRules from '@/components/bilopay/settings/ReminderRules';
import { todayYmd, fmtDate } from '@/components/bilopay/format';
import ReportsTab from '@/components/bilopay/reports/ReportsTab';
import ReconciliationCard from '@/components/bilopay/reports/ReconciliationCard';
import LinksQrTab, { ScanToPayCard } from '@/components/bilopay/qr/LinksQrTab';
import ArchivedTransactions from '@/components/bilopay/ArchivedTransactions';
import { ArchiveDialog, NewNumberDialog, TxDetailsDialog } from '@/components/bilopay/TxDialogs';
import { canRetry, isArchivableTx, isArchivedTx } from '@/components/bilopay/format';
import { FormAlert } from '@/components/bilopay/auth/FormBits';
import AnalyticsOverview from '@/components/bilopay/overview/AnalyticsOverview';
import ExpensesTab from '@/components/bilopay/expenses/ExpensesTab';
import SchoolTermsSection from '@/components/bilopay/expenses/SchoolTermsSection';

const BASE_URL = process.env.NEXT_PUBLIC_PAYMENT_BASE_URL || '';
const API_URL  = process.env.NEXT_PUBLIC_PAYMENT_BASE_URL || '';

// Canonical fee/product list for invoice line items. Mirrors the backend QB product
// list (backend/src/services/quickbooks.js → QB_ITEMS); keep the two in sync. Offered
// as a dropdown on the invoice forms, but line items still accept free text.
const PRODUCT_OPTIONS = [
  'Dance Classes', 'RAD Fees', 'Dance Wear', 'Assessments and Evaluations',
  'Registration Fees', 'Workshop', 'Company Auditions', 'Performance Charges',
  'Ticket Sales', 'Discount', 'Penalty', 'Studio Utilization', 'Schools Program',
];

const NAV = [
  { id: 'overview', label: 'Overview', icon: OverviewIcon },
  { id: 'invoices', label: 'Invoices', icon: InvoicesIcon },
  { id: 'customers', label: 'Customers', icon: UsersIcon },
  { id: 'expenses', label: 'Expenses', icon: WalletIcon },
  { id: 'reports', label: 'Reports', icon: ReportsIcon },
  { id: 'links', label: 'Links and QR', icon: QrIcon },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser]           = useState(null);
  const [biz, setBiz]             = useState(null);
  const [txns, setTxns]           = useState([]);
  const [loading, setLoading]     = useState(true);
  // Initial tab from ?tab= (e.g. after the QuickBooks redirect). Safe as initial
  // state: the first render is the loading spinner on server and client alike.
  const [activeTab, setActiveTab] = useState(() =>
    (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('tab')) || 'overview');
  const [toast, setToast]         = useState(null);
  const toastTimer                = useRef(null);
  // A request for the Invoices tab: { action: 'create' | 'import' | 'recurring' | 'overdue', n }.
  const [invoiceAction, setInvoiceAction] = useState(null);
  const openInvoices = (action) => { setActiveTab('invoices'); setInvoiceAction({ action, n: Date.now() }); };

  function showToast(message, type = 'success') {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  }

  useEffect(() => {
    return onAuthChange((session) => {
      if (!session) { router.replace('/login'); return; }
      if (!session.biz?.isActive) { router.replace('/onboarding'); return; }
      setUser(session.user);
      setBiz(session.biz);
      setLoading(false);
    });
  }, [router]);

  // Live transactions: pending payments flip to success/failed on screen as
  // the callback or the stuck-payment reconciler resolves them. Same 20 rows
  // the backend stats use, so the hero card and charts always agree.
  useEffect(() => {
    if (!user) return undefined;
    return watchTransactions(user.uid, (rows) => {
      // Newest first from the query. A C2B copy of an STK payment is counted once.
      setTxns(rows.filter((t) => t.status !== 'duplicate'));
    }, () => setTxns([]));
  }, [user]);

  const handleSignOut = () => signOut().then(() => router.replace('/login'));

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center bg-cream" role="status" aria-label="Loading">
      <div className="animate-spin rounded-full h-10 w-10 border-4 border-forest border-t-lime" />
    </div>
  );

  const activeLabel = NAV.find((n) => n.id === activeTab)?.label || activeTab;

  return (
    <div className="min-h-screen flex flex-col min-[820px]:flex-row bg-cream">
      {toast && <Toast message={toast.message} type={toast.type} />}
      <Sidebar items={NAV} active={activeTab} onSelect={setActiveTab}
        merchantName={biz?.name} onSignOut={handleSignOut} />

      <main className="flex-1 min-w-0">
        <div className="w-full max-w-[1760px] px-4 py-8 sm:px-8 min-[820px]:px-12 min-[820px]:py-10">
          <header className="mb-8 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{activeLabel}</p>
              <h1 className="mt-2 font-display font-extrabold text-[clamp(32px,6vw,44px)] leading-[1.05] tracking-tight text-ink break-words">
                {activeTab === 'overview' ? `Habari, ${biz?.name || 'there'}` : activeLabel}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="hidden text-sm text-muted truncate sm:inline">{user?.email}</span>
              {activeTab !== 'settings' && (
                <button type="button" onClick={() => openInvoices('create')}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-[14px] bg-forest px-4 text-sm font-bold text-lime transition-colors hover:bg-forest-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime">
                  <PlusIcon className="h-4 w-4" />Create invoice
                </button>
              )}
            </div>
          </header>
          {activeTab === 'overview' && <OverviewTab user={user} biz={biz} txns={txns} showToast={showToast} onOpenInvoices={openInvoices} onOpenTab={setActiveTab} />}
          {/* Forms and tables read best at a bounded width; only Overview uses the full grid. */}
          {activeTab === 'invoices' && <div className="max-w-[1160px]"><InvoicesTab user={user} showToast={showToast} action={invoiceAction} /></div>}
          {activeTab === 'reports' && <div className="max-w-[1160px]"><ReportsTab user={user} showToast={showToast} /></div>}
          {activeTab === 'links' && <div className="max-w-[1160px]"><LinksQrTab biz={biz} paymentUrl={user ? `${BASE_URL}/pay?businessId=${user.uid}` : ''} showToast={showToast} /></div>}
          {activeTab === 'customers' && <div className="max-w-[1160px]"><CustomersTab user={user} showToast={showToast} /></div>}
          {activeTab === 'expenses' && <div className="max-w-[1160px]"><ExpensesTab user={user} showToast={showToast} onOpenTerms={() => setActiveTab('settings')} /></div>}
          {activeTab === 'settings' && <div className="max-w-[1160px]"><SettingsTab user={user} biz={biz} onBizUpdate={setBiz} /></div>}
        </div>
      </main>
    </div>
  );
}

// ── Invoices tab ──────────────────────────────────────────────────────────────

const UNPAID_STATUSES = ['sent', 'soon', 'overdue'];

function resolveStatus(inv, now) {
  if (inv.status === 'cancelled') return { key: 'cancelled', label: 'Cancelled' };
  if (inv.status === 'paid')    return { key: 'paid',    label: 'Paid' };
  if (inv.status === 'partial') return { key: 'partial', label: 'Partial' };
  if (inv.dueDate) {
    const diff = Math.ceil((new Date(inv.dueDate) - now) / 86400000);
    if (diff < 0)   return { key: 'overdue', label: 'Overdue' };
    if (diff === 0) return { key: 'overdue', label: 'Due today' };
    if (diff <= 14) return { key: 'soon',    label: `Due in ${diff}d` };
  }
  return { key: 'sent', label: 'Sent' };
}

function InvoicesTab({ user, showToast, action }) {
  const [invoices, setInvoices]   = useState([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState(null);
  const [filter, setFilter]       = useState('all');
  const [search, setSearch]       = useState('');
  const [selected, setSelected]   = useState(null);
  const [copied, setCopied]       = useState(null);
  const [resending, setResending] = useState(null);
  const [resendMsg, setResendMsg] = useState(null);
  const [showCreate, setShowCreate]           = useState(false);
  const [showNewMenu, setShowNewMenu]         = useState(false);
  const [showEdit, setShowEdit]               = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting]               = useState(false);
  const [adjust, setAdjust]                   = useState(null); // 'credit' | 'cancel' | 'debit'
  const [showImport, setShowImport]           = useState(false);
  const [recurringSignal, setRecurringSignal] = useState(0);
  const recurringRef                          = useRef(null);

  // Requests from the header / Overview ("Create invoice", "Bulk invoices", …),
  // applied while rendering when a new request arrives.
  const [seenAction, setSeenAction] = useState(null);
  if (action && action !== seenAction) {
    setSeenAction(action);
    if (action.action === 'create') setShowCreate(true);
    if (action.action === 'import') setShowImport(true);
    if (action.action === 'overdue') setFilter('overdue');
  }
  useEffect(() => {
    if (action?.action !== 'recurring') return undefined;
    const t = setTimeout(() => recurringRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    return () => clearTimeout(t);
  }, [action]);

  // Manual refresh (used after create/edit/delete actions)
  const loadInvoices = useCallback(async () => {
    if (!user) return;
    try {
      setInvoices(await fetchInvoices(user.uid));
    } catch (e) { setError(e.message); }
  }, [user]);

  // Real-time listener — auto-updates when a payment marks an invoice paid
  useEffect(() => {
    if (!user) return undefined;
    return watchInvoices(user.uid,
      (rows) => {
        setInvoices(rows); // newest first from the query
        setError(null);
        setLoading(false);
      },
      (e) => { setError(e.message); setLoading(false); }
    );
  }, [user]);

  // Close new-menu on outside click
  useEffect(() => {
    if (!showNewMenu) return;
    const handler = () => setShowNewMenu(false);
    window.addEventListener('click', handler);
    return () => window.removeEventListener('click', handler);
  }, [showNewMenu]);

  const now = new Date();

  const term  = search.toLowerCase();
  const searched = term
    ? invoices.filter((inv) =>
        inv.parentName?.toLowerCase().includes(term) ||
        inv.invoiceNumber?.toLowerCase().includes(term) ||
        inv.parentEmail?.toLowerCase().includes(term)
      )
    : invoices;

  const allWithStatus = searched.map((inv) => {
    const { key, label } = resolveStatus(inv, now);
    return { ...inv, _status: key, _statusLabel: label };
  });

  const filtered = filter === 'all'     ? allWithStatus
    : filter === 'unpaid'               ? allWithStatus.filter((i) => UNPAID_STATUSES.includes(i._status))
    : filter === 'overdue'              ? allWithStatus.filter((i) => i._status === 'overdue')
    : allWithStatus.filter((i) => i._status === filter);

  const totalInvoiced    = allWithStatus.reduce((s, i) => s + (i.amountDue  || 0), 0);
  const totalCollected   = allWithStatus.reduce((s, i) => s + (i.amountPaid || 0), 0);
  const totalOutstanding = allWithStatus.reduce((s, i) => s + Math.max(0, (i.amountDue || 0) - (i.amountPaid || 0)), 0);
  const unpaidCount      = allWithStatus.filter((i) => UNPAID_STATUSES.includes(i._status)).length;

  function paymentLink(inv) {
    const p = new URLSearchParams({ businessId: user.uid, invoiceId: inv.id, amount: inv.amountDue, description: inv.invoiceNumber, email: inv.parentEmail || '' });
    if (inv.parentPhone) p.set('phone', inv.parentPhone);
    return `${BASE_URL}/pay?${p.toString()}`;
  }
  function receiptLink(inv) { return `${API_URL}/api/invoices/${inv.id}/receipt`; }

  async function copyLink(inv, suffix, e) {
    e?.stopPropagation();
    const text = paymentLink(inv);
    let ok = false;
    // Modern Clipboard API (requires HTTPS + document focus)
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); ok = true; } catch {}
    }
    // Fallback: hidden textarea + execCommand (works on HTTP and older browsers)
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      try { ok = document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
    }
    if (ok) {
      setCopied(inv.id + suffix);
      setTimeout(() => setCopied(null), 2000);
      showToast('Payment link copied to clipboard');
    }
  }

  async function resend(inv, e) {
    e?.stopPropagation();
    setResending(inv.id); setResendMsg(null);
    try {
      const token = await getIdToken(user);
      const res   = await fetch(`${API_URL}/api/invoices/${inv.id}/resend`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
      });
      const data = await readJson(res);
      setResendMsg({ id: inv.id, ok: data.success, text: data.success ? `Sent to ${inv.parentEmail}` : data.error });
      setTimeout(() => setResendMsg(null), 4000);
    } catch {
      setResendMsg({ id: inv.id, ok: false, text: 'Network error' });
    } finally { setResending(null); }
  }

  async function confirmDelete(inv) {
    setDeleting(true);
    try {
      const token = await getIdToken(user);
      const res   = await fetch(`${API_URL}/api/invoices/${inv.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
      });
      const data = await readJson(res);
      if (!data.success) throw new Error(data.error);
      setSelected(null);
      setShowDeleteConfirm(false);
      loadInvoices();
    } catch (e) {
      alert('Delete failed: ' + e.message);
    } finally { setDeleting(false); }
  }

  const selectedInv = selected ? allWithStatus.find((i) => i.id === selected) : null;

  const FILTERS = [
    { id: 'all', label: 'All' }, { id: 'unpaid', label: 'Unpaid' }, { id: 'overdue', label: 'Overdue' },
    { id: 'partial', label: 'Partial' }, { id: 'paid', label: 'Paid' },
  ];

  if (loading) return <div className="flex justify-center py-20"><div className="animate-spin rounded-full h-8 w-8 border-2 border-forest border-t-transparent" /></div>;

  return (
    <div className="space-y-6">

      {showCreate && (
        <CreateInvoiceModal user={user} onClose={() => setShowCreate(false)}
          onCreated={(msg) => { setShowCreate(false); loadInvoices(); if (msg) showToast(msg); }} />
      )}
      {showImport && (
        <CsvImportModal user={user} onClose={() => setShowImport(false)} onDone={() => loadInvoices()} />
      )}
      {showEdit && selectedInv && (
        <EditInvoiceModal user={user} invoice={selectedInv} onClose={() => setShowEdit(false)}
          onSaved={(updated) => {
            setShowEdit(false);
            setInvoices((prev) => prev.map((i) => i.id === updated.id ? { ...i, ...updated } : i));
          }} />
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard label="Total invoiced"    value={`KES ${totalInvoiced.toLocaleString()}`}    color="text-ink" />
        <SummaryCard label="Collected"          value={`KES ${totalCollected.toLocaleString()}`}   color="text-forest" dark />
        <SummaryCard label="Outstanding"        value={`KES ${totalOutstanding.toLocaleString()}`} color="text-pending-fg" />
        <SummaryCard label="Awaiting payment"   value={unpaidCount}                                color="text-ink" />
      </div>

      {error && (
        <div className="bg-failed-bg/50 border border-failed-bg rounded-[20px] px-5 py-4 text-sm text-failed-fg">
          <strong>Could not load invoices:</strong> {error}
          {error.includes('index') && <span> — A Firestore index is still building. Refresh in 1 minute.</span>}
        </div>
      )}

      <div className={`grid gap-6 grid-cols-1 ${selectedInv ? 'lg:grid-cols-5' : ''}`}>

        {/* List panel */}
        <div className={`min-w-0 ${selectedInv ? 'lg:col-span-3' : ''}`}>
          <div className="bg-card rounded-[24px] border border-line overflow-hidden">

            {/* Toolbar */}
            <div className="px-5 py-3 border-b border-rule space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                {/* Search */}
                <div className="flex-1 min-w-[200px] relative">
                  <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email or invoice #"
                    className="w-full pl-9 pr-3 py-2.5 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
                </div>
                {/* New button with dropdown */}
                <div className="relative shrink-0">
                  <button onClick={(e) => { e.stopPropagation(); setShowNewMenu((v) => !v); }}
                    aria-haspopup="menu" aria-expanded={showNewMenu}
                    className="flex min-h-11 items-center gap-1.5 px-3 py-2.5 bg-forest hover:bg-forest-2 text-lime text-sm font-semibold rounded-[14px] transition-colors">
                    + New
                    <FiChevronDown className="w-3.5 h-3.5" />
                  </button>
                  {showNewMenu && (
                    <div className="absolute right-0 top-full mt-1 w-52 bg-white border border-line rounded-[20px] shadow-lg py-1 z-20">
                      <button onClick={() => { setShowNewMenu(false); setShowCreate(true); }}
                        className="w-full text-left px-4 py-3 text-sm hover:bg-tint transition-colors">
                        <p className="font-semibold text-ink">New Invoice</p>
                        <p className="text-xs text-muted mt-0.5">Send a one-time invoice by email or SMS</p>
                      </button>
                      <div className="border-t border-rule mx-2" />
                      <button onClick={() => { setShowNewMenu(false); setShowImport(true); }}
                        className="w-full text-left px-4 py-3 text-sm hover:bg-tint transition-colors">
                        <p className="font-semibold text-ink">Import via CSV</p>
                        <p className="text-xs text-muted mt-0.5">Many invoices at once, with a preview</p>
                      </button>
                      <div className="border-t border-rule mx-2" />
                      <button onClick={() => { setShowNewMenu(false); setRecurringSignal(Date.now()); }}
                        className="w-full text-left px-4 py-3 text-sm hover:bg-tint transition-colors">
                        <p className="font-semibold text-ink">Recurring invoice</p>
                        <p className="text-xs text-muted mt-0.5">Issued every week or month</p>
                      </button>
                    </div>
                  )}
                </div>
              </div>
              {/* Filters */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {FILTERS.map((f) => (
                    <button key={f.id} onClick={() => setFilter(f.id)}
                      className={`min-h-9 px-4 py-1.5 rounded-full text-[13px] font-bold transition-colors ${filter === f.id ? 'bg-forest text-lime' : 'bg-cream text-muted hover:bg-sand'}`}>
                      {f.label}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-muted">{filtered.length} invoice{filtered.length !== 1 ? 's' : ''}</span>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="py-16 text-center">
                <FiFileText className="w-10 h-10 text-muted mb-3 mx-auto" />
                <p className="text-sm text-muted font-medium">{search ? 'No invoices match your search' : 'No invoices here'}</p>
                {!search && <button onClick={() => setShowCreate(true)} className="mt-3 text-xs text-forest underline">Create your first invoice</button>}
              </div>
            ) : (
              <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="text-xs text-muted uppercase tracking-[0.12em] border-b border-rule bg-tint">
                    <th className="px-4 py-3 text-left">Invoice</th>
                    <th className="px-4 py-3 text-left">Parent / Student</th>
                    {!selectedInv && <th className="px-4 py-3 text-right">Due</th>}
                    {!selectedInv && <th className="px-4 py-3 text-right">Paid</th>}
                    <th className="px-4 py-3 text-left">Status</th>
                    {!selectedInv && <th className="px-4 py-3 text-left">Due date</th>}
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((inv) => (
                    <tr key={inv.id}
                      onClick={() => { setSelected(selected === inv.id ? null : inv.id); setShowDeleteConfirm(false); setAdjust(null); }}
                      className={`border-b border-rule last:border-0 cursor-pointer transition-colors ${selected === inv.id ? 'bg-success-bg/50' : 'hover:bg-tint'}`}>
                      <td className="px-4 py-3">
                        <p className="font-mono font-semibold text-ink text-xs">{inv.invoiceNumber}</p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-ink text-xs truncate max-w-[120px]">{inv.parentName}</p>
                        {(inv.students || []).length > 0 && (
                          <p className="text-xs text-muted truncate max-w-[120px]">{inv.students.map((s) => s.studentName).join(', ')}</p>
                        )}
                      </td>
                      {!selectedInv && (
                        <td className="px-4 py-3 text-right font-semibold text-ink text-xs whitespace-nowrap">
                          KES {(inv.amountDue || 0).toLocaleString()}
                        </td>
                      )}
                      {!selectedInv && (
                        <td className="px-4 py-3 text-right text-xs whitespace-nowrap">
                          <span className={inv.amountPaid > 0 ? 'text-forest font-semibold' : 'text-muted'}>
                            KES {(inv.amountPaid || 0).toLocaleString()}
                          </span>
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <InvoiceStatusBadge statusKey={inv._status} label={inv._statusLabel} />
                      </td>
                      {!selectedInv && (
                        <td className="px-4 py-3 text-xs text-muted whitespace-nowrap">
                          {inv.dueDate ? new Date(inv.dueDate).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
                        </td>
                      )}
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <button onClick={(e) => copyLink(inv, '-row', e)}
                          className="text-xs px-2 py-1 rounded border border-line text-muted hover:border-forest hover:text-forest transition-colors whitespace-nowrap">
                          {copied === inv.id + '-row' ? <FiCheck className="w-3.5 h-3.5" /> : <><FiLink className="w-3 h-3 mr-1" />Link</>}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </div>
        </div>

        {/* Detail panel */}
        {selectedInv && (
          <div className="min-w-0 lg:col-span-2">
            <div className="bg-card rounded-[24px] border border-line lg:sticky lg:top-8">

              <div className="px-5 py-4 border-b border-rule flex items-start justify-between">
                <div>
                  <p className="font-mono text-lg text-ink">{selectedInv.invoiceNumber}</p>
                  <p className="text-xs text-muted mt-0.5">
                    {selectedInv.createdAt
                      ? new Date(selectedInv.createdAt).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' })
                      : 'Date unknown'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <InvoiceStatusBadge statusKey={selectedInv._status} label={selectedInv._statusLabel} />
                  <button onClick={() => setSelected(null)} aria-label="Close invoice details" className="text-muted hover:text-muted p-0.5 rounded transition-colors"><FiX className="w-4 h-4" /></button>
                </div>
              </div>

              <div className="px-5 py-4 space-y-5">

                <div>
                  <p className="text-xs font-bold text-muted uppercase tracking-[0.14em] mb-2">Bill to</p>
                  <p className="font-semibold text-ink text-sm">{selectedInv.parentName}</p>
                  <p className="text-xs text-muted">{selectedInv.parentEmail}</p>
                  {selectedInv.parentPhone && <p className="text-xs text-muted">{selectedInv.parentPhone}</p>}
                  {(selectedInv.students || []).length > 0 && (
                    <p className="text-xs text-muted mt-1">
                      Student{selectedInv.students.length > 1 ? 's' : ''}: <strong>{selectedInv.students.map((s) => s.studentName).join(', ')}</strong>
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-xs font-bold text-muted uppercase tracking-[0.14em] mb-2">Breakdown</p>
                  <table className="w-full text-xs">
                    <tbody>
                      {(selectedInv.lineItems || []).map((item, i) => (
                        <tr key={i} className="border-b border-rule last:border-0">
                          <td className="py-2.5 text-ink">{item.description}</td>
                          <td className="py-2.5 text-right font-semibold text-ink whitespace-nowrap">KES {Number(item.amount).toLocaleString()}</td>
                        </tr>
                      ))}
                      {selectedInv.discountApplied > 0 && (
                        <tr>
                          <td className="py-2.5 text-forest">Discount</td>
                          <td className="py-2.5 text-right text-forest font-semibold">−KES {Number(selectedInv.discountApplied).toLocaleString()}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="bg-tint rounded-[14px] p-3 space-y-1.5 text-sm">
                  <div className="flex justify-between text-muted">
                    <span>Total due</span>
                    <span className="font-semibold text-ink">KES {(selectedInv.amountDue || 0).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-muted">
                    <span>Paid</span>
                    <span className={`font-semibold ${selectedInv.amountPaid > 0 ? 'text-forest' : 'text-muted'}`}>
                      KES {(selectedInv.amountPaid || 0).toLocaleString()}
                    </span>
                  </div>
                  {selectedInv.creditApplied > 0 && (
                    <div className="flex justify-between text-muted">
                      <span>Family credit applied</span>
                      <span className="font-semibold text-forest">KES {Number(selectedInv.creditApplied).toLocaleString()}</span>
                    </div>
                  )}
                  {selectedInv.creditedAmount > 0 && (
                    <div className="flex justify-between text-muted">
                      <span>Credit notes</span>
                      <span className="font-semibold text-forest">KES {Number(selectedInv.creditedAmount).toLocaleString()}</span>
                    </div>
                  )}
                  {(selectedInv.amountDue - (selectedInv.amountPaid || 0)) > 0 && selectedInv.status !== 'cancelled' && (
                    <div className="flex justify-between pt-1.5 border-t border-line">
                      <span className="font-semibold text-ink">Balance</span>
                      <span className="font-bold text-pending-fg">KES {(selectedInv.amountDue - (selectedInv.amountPaid || 0)).toLocaleString()}</span>
                    </div>
                  )}
                </div>

                <InvoiceDocuments inv={selectedInv} onOpen={(num) => {
                  const target = invoices.find((i) => i.invoiceNumber === num);
                  if (target) setSelected(target.id);
                }} />

                {selectedInv.dueDate && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted">Due date</span>
                    <span className={`font-medium ${selectedInv._status === 'overdue' ? 'text-failed-fg' : 'text-ink'}`}>
                      {new Date(selectedInv.dueDate).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' })}
                    </span>
                  </div>
                )}

                {selectedInv.receiptNumber && (
                  <div className="bg-success-bg/50 border border-success-bg rounded-[14px] px-4 py-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs text-forest font-semibold">M-Pesa Receipt</p>
                        <p className="font-mono font-bold text-success-fg text-sm">{selectedInv.receiptNumber}</p>
                      </div>
                      <a href={receiptLink(selectedInv)} target="_blank" rel="noreferrer"
                        className="text-xs px-3 py-1.5 bg-forest hover:bg-forest-2 text-lime font-semibold rounded-[14px] transition-colors whitespace-nowrap">
                        View receipt <FiExternalLink className="w-3 h-3 inline" />
                      </a>
                    </div>
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <p className="text-xs font-bold text-muted uppercase tracking-[0.14em] mb-2">Actions</p>

                  {/* Remind now (unpaid only) */}
                  {['sent', 'partial'].includes(selectedInv.status) && (selectedInv.amountDue - (selectedInv.amountPaid || 0)) > 0 && (
                    <div>
                      <RemindButtons user={user} invoice={selectedInv} showToast={showToast} size="lg" />
                      <ReminderLog invoiceId={selectedInv.id} />
                    </div>
                  )}

                  {/* Resend */}
                  <button onClick={(e) => resend(selectedInv, e)} disabled={resending === selectedInv.id}
                    className="w-full flex items-center justify-center gap-2 py-3 border border-line hover:border-forest text-ink hover:text-success-fg text-sm font-medium rounded-[14px] transition-colors disabled:opacity-50">
                    {resending === selectedInv.id ? 'Sending…' : <><FiMail className="w-4 h-4" />Resend invoice email</>}
                  </button>
                  {resendMsg?.id === selectedInv.id && (
                    <p className={`text-xs mt-1.5 text-center font-medium ${resendMsg.ok ? 'text-forest' : 'text-failed-fg'}`}>
                      {resendMsg.ok ? <FiCheck className="w-3.5 h-3.5 inline mr-1" /> : <FiAlertCircle className="w-3.5 h-3.5 inline mr-1" />}{resendMsg.text}
                    </p>
                  )}

                  {/* Copy payment link */}
                  {!['paid', 'cancelled'].includes(selectedInv._status) && (
                    <div>
                      <button onClick={() => copyLink(selectedInv, '-detail')}
                        className="w-full py-3 bg-forest hover:bg-forest-2 text-lime text-sm font-semibold rounded-[14px] transition-colors">
                        {copied === selectedInv.id + '-detail' ? <><FiCheck className="w-4 h-4 mr-1.5 inline" />Copied!</> : 'Copy payment link'}
                      </button>
                      <p className="text-xs text-muted text-center mt-1.5">Share with parent via WhatsApp or SMS</p>
                    </div>
                  )}

                  {/* Edit */}
                  <button onClick={() => { setShowEdit(true); setShowDeleteConfirm(false); }}
                    className="w-full flex items-center justify-center gap-2 py-3 border border-line hover:border-forest text-ink hover:text-forest text-sm font-medium rounded-[14px] transition-colors">
                    <FiEdit2 className="w-4 h-4" />Edit invoice
                  </button>

                  {/* Adjustments — credit note (reduce / cancel) and debit note (extra charges) */}
                  {selectedInv.status !== 'cancelled' && (
                    adjust ? (
                      <AdjustPanel user={user} invoice={selectedInv} mode={adjust}
                        onClose={() => setAdjust(null)}
                        onDone={(text) => { setAdjust(null); showToast(text); loadInvoices(); }} />
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button onClick={() => { setAdjust('credit'); setShowDeleteConfirm(false); }}
                          className="flex items-center justify-center gap-1.5 py-3 border border-line hover:border-pending-fg text-ink hover:text-pending-fg text-sm font-medium rounded-[14px] transition-colors">
                          Issue credit note
                        </button>
                        <button onClick={() => { setAdjust('debit'); setShowDeleteConfirm(false); }}
                          className="flex items-center justify-center gap-1.5 py-3 border border-line hover:border-forest text-ink hover:text-forest text-sm font-medium rounded-[14px] transition-colors">
                          Add charges
                        </button>
                        {(Number(selectedInv.amountPaid) > 0 || Number(selectedInv.creditApplied) > 0 || Number(selectedInv.creditedAmount) > 0) && (
                          <button onClick={() => { setAdjust('cancel'); setShowDeleteConfirm(false); }}
                            className="sm:col-span-2 flex items-center justify-center gap-1.5 py-3 border border-line hover:border-failed-fg text-muted hover:text-failed-fg text-sm font-medium rounded-[14px] transition-colors">
                            Cancel invoice (deferral / withdrawal)
                          </button>
                        )}
                      </div>
                    )
                  )}

                  {/* Delete — only invoices with no payment or credits (backend enforces too) */}
                  {!adjust && !['paid', 'cancelled'].includes(selectedInv.status) && !(Number(selectedInv.amountPaid) > 0)
                    && !(Number(selectedInv.creditApplied) > 0) && !(Number(selectedInv.creditedAmount) > 0) && (
                    !showDeleteConfirm ? (
                      <button onClick={() => setShowDeleteConfirm(true)}
                        className="w-full flex items-center justify-center gap-2 py-3 border border-line hover:border-failed-fg text-muted hover:text-failed-fg text-sm font-medium rounded-[14px] transition-colors">
                        <FiTrash2 className="w-4 h-4" />Delete invoice
                      </button>
                    ) : (
                      <ConfirmPanel title={<>Delete <span className="font-mono">{selectedInv.invoiceNumber}</span>?</>}
                        confirmLabel="Yes, delete" busyLabel="Deleting…" busy={deleting}
                        onConfirm={() => confirmDelete(selectedInv)} onCancel={() => setShowDeleteConfirm(false)}>
                        This can&apos;t be undone. Its QuickBooks copy will be voided.
                      </ConfirmPanel>
                    )
                  )}
                </div>

              </div>
            </div>
          </div>
        )}
      </div>

      <div ref={recurringRef} className="scroll-mt-6">
        <RecurringPanel user={user} showToast={showToast} openSignal={recurringSignal} />
      </div>
    </div>
  );
}

// Reminders already sent for an invoice (newest first).
function ReminderLog({ invoiceId }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    return watchReminders(invoiceId, setRows, () => setRows([])); // newest first
  }, [invoiceId]);
  if (!rows.length) return null;
  const label = { sent: 'Sent', skipped: 'Not sent', failed: 'Failed', sending: 'Sending' };
  const why = { opted_out: 'customer opted out', quota: 'monthly SMS limit reached', invalid_phone: 'phone number not valid' };
  return (
    <ul className="mt-2 space-y-1 text-xs text-muted" aria-label="Reminders sent">
      {rows.slice(0, 5).map((r) => {
        const Icon = r.channel === 'sms' ? SmsIcon : MailOutlineIcon;
        return (
          <li key={r.id} className="flex items-center gap-1.5">
            <Icon className="h-3.5 w-3.5" />
            <span className={r.status === 'sent' ? 'text-forest font-semibold' : r.status === 'failed' ? 'text-failed-fg font-semibold' : ''}>{label[r.status] || r.status}</span>
            <span>· {r.ruleName || 'Reminder'} · {fmtDate(r.day, { day: 'numeric', month: 'short' })}{why[r.reason] ? ` · ${why[r.reason]}` : ''}</span>
          </li>
        );
      })}
    </ul>
  );
}

// ── Create Invoice Modal ──────────────────────────────────────────────────────

function CreateInvoiceModal({ user, onClose, onCreated }) {
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [customers, setCustomers] = useState([]);
  const [send, setSend] = useState({ email: true, sms: false });

  const [form, setForm] = useState({
    parentName: '', parentEmail: '', parentPhone: '', reference: '',
    issueDate: todayYmd(), dueDate: '', partialPaymentAllowed: false, minimumPayment: '',
  });
  const [students,  setStudents]  = useState([{ studentName: '' }]);
  const [lineItems, setLineItems] = useState([{ description: '', amount: '' }]);

  // Existing customers, to fill in their details by name.
  useEffect(() => {
    fetchCustomers(user.uid)
      .then((rows) => setCustomers(rows.filter((c) => c.name)))
      .catch(() => {});
  }, [user]);

  function setF(field) {
    return (e) => {
      const value = e.target.value;
      setForm((f) => {
        const next = { ...f, [field]: value };
        if (field === 'parentName') {
          const match = customers.find((c) => c.name === value);
          if (match) { next.parentEmail = match.email || ''; next.parentPhone = match.phone || ''; }
        }
        return next;
      });
    };
  }
  function updateStudent(i, val)     { setStudents((s) => s.map((x, idx) => idx === i ? { studentName: val } : x)); }
  function addStudent()              { setStudents((s) => [...s, { studentName: '' }]); }
  function removeStudent(i)          { setStudents((s) => s.filter((_, idx) => idx !== i)); }
  function updateItem(i, field, val) { setLineItems((items) => items.map((x, idx) => idx === i ? { ...x, [field]: val } : x)); }
  function addItem()                 { setLineItems((items) => [...items, { description: '', amount: '' }]); }
  function removeItem(i)             { setLineItems((items) => items.filter((_, idx) => idx !== i)); }

  // Preview only: the server computes the real total from the line items.
  const total = lineItems.reduce((s, item) => s + (parseInt(String(item.amount).replace(/,/g, ''), 10) || 0), 0);

  async function submit() {
    setSaving(true); setError(''); setFieldErrors({});
    try {
      const data = await apiFetch(user, '/api/invoices/create', { method: 'POST', body: {
        businessId:   user.uid,
        parentName:   form.parentName,
        parentEmail:  form.parentEmail,
        parentPhone:  form.parentPhone,
        reference:    form.reference,
        issueDate:    form.issueDate || null,
        dueDate:      form.dueDate || null,
        partialPaymentAllowed: form.partialPaymentAllowed,
        minimumPayment: form.partialPaymentAllowed && form.minimumPayment ? form.minimumPayment : null,
        students:   students.filter((s) => s.studentName.trim()).map((s) => ({ studentName: s.studentName.trim() })),
        lineItems:  lineItems.map((i) => ({ description: i.description, amount: i.amount })),
        send,
      } });
      onCreated(data.message);
    } catch (e) {
      setError(e.message);
      setFieldErrors(e.fieldErrors || {});
      setSaving(false);
    }
  }

  const sending = [send.email && 'email', send.sms && 'SMS'].filter(Boolean).join(' & ');
  return (
    <Modal titleId="create-invoice-title" eyebrow="New invoice" title="Create invoice"
      subtitle="We work out the total and send it the way you choose." onClose={onClose} busy={saving}
      alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={<>
        <button type="button" onClick={onClose} disabled={saving} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={submit} disabled={saving} aria-busy={saving || undefined} className={ui.primary}>
          {saving ? <><Spinner />Creating…</> : sending ? `Create & send by ${sending}` : 'Create invoice'}
        </button>
      </>}>
      <datalist id="customer-names">{customers.map((c, i) => <option key={i} value={c.name} />)}</datalist>
      <InvoiceFormBody idp="create" datalistId="qb-products-create" nameList="customer-names" fieldErrors={fieldErrors}
        form={form} setF={setF} setForm={setForm}
        students={students} updateStudent={updateStudent} addStudent={addStudent} removeStudent={removeStudent}
        lineItems={lineItems} updateItem={updateItem} addItem={addItem} removeItem={removeItem} total={total} />
      <fieldset className="mt-8">
        <legend className={ui.section}>Send now</legend>
        <div className="mt-3 flex flex-wrap gap-5">
          <label className="flex min-h-11 items-center gap-2 text-[15px] text-ink">
            <input type="checkbox" checked={send.email} onChange={(e) => setSend((s) => ({ ...s, email: e.target.checked }))} className="h-5 w-5 accent-forest" />
            By email {!form.parentEmail.trim() && <span className="text-sm text-muted">(add an email)</span>}
          </label>
          <label className="flex min-h-11 items-center gap-2 text-[15px] text-ink">
            <input type="checkbox" checked={send.sms} onChange={(e) => setSend((s) => ({ ...s, sms: e.target.checked }))} className="h-5 w-5 accent-forest" />
            By SMS {!form.parentPhone.trim() && <span className="text-sm text-muted">(add a phone)</span>}
          </label>
        </div>
        <p className="mt-1 text-xs text-muted">Leave both off to save it without sending. The SMS carries a short M-Pesa payment link.</p>
      </fieldset>
    </Modal>
  );
}

// ── Invoice adjustments ───────────────────────────────────────────────────────

// Credit notes, debit notes and the invoice this one adjusts, if any.
function InvoiceDocuments({ inv, onOpen }) {
  const cns = inv.creditNotes || [];
  const dns = inv.debitNotes || [];
  if (!cns.length && !dns.length && !inv.relatedInvoiceNumber && !(inv.creditsApplied || []).length) return null;
  return (
    <div>
      <p className="text-xs font-bold text-muted uppercase tracking-[0.14em] mb-2">Adjustments</p>
      <div className="space-y-1 text-xs">
        {inv.relatedInvoiceNumber && (
          <p className="text-muted">Debit note on <button onClick={() => onOpen(inv.relatedInvoiceNumber)} className="font-mono text-forest hover:underline">{inv.relatedInvoiceNumber}</button></p>
        )}
        {cns.map((c) => (
          <p key={c.id} className="flex justify-between text-muted">
            <span>Credit note <span className="font-mono">{c.number}</span></span>
            <span className="font-semibold text-forest">−KES {Number(c.amount).toLocaleString()}</span>
          </p>
        ))}
        {(inv.creditsApplied || []).map((c, i) => (
          <p key={i} className="flex justify-between text-muted">
            <span>Family credit from <span className="font-mono">{c.creditNoteNumber}</span></span>
            <span className="font-semibold text-forest">−KES {Number(c.amount).toLocaleString()}</span>
          </p>
        ))}
        {dns.map((d) => (
          <p key={d.id} className="flex justify-between text-muted">
            <span>Debit note <button onClick={() => onOpen(d.number)} className="font-mono text-forest hover:underline">{d.number}</button></span>
            <span className="font-semibold text-ink">+KES {Number(d.amount).toLocaleString()}</span>
          </p>
        ))}
        {inv.refundedAmount > 0 && <p className="text-muted">KES {Number(inv.refundedAmount).toLocaleString()} to be refunded to the parent</p>}
        {inv.creditCarried > 0 && <p className="text-muted">KES {Number(inv.creditCarried).toLocaleString()} held as family credit</p>}
      </div>
    </div>
  );
}

// mode: 'credit' (reduce by an amount) | 'cancel' (credit the full value) | 'debit' (extra charges)
function AdjustPanel({ user, invoice, mode, onClose, onDone }) {
  const net     = (invoice.amountDue || 0) + (invoice.creditApplied || 0);
  const balance = Math.max(0, (invoice.amountDue || 0) - (invoice.amountPaid || 0));
  const [amount, setAmount]       = useState(mode === 'cancel' ? String(net) : '');
  const [reason, setReason]       = useState(mode === 'cancel' ? 'Student deferred to next term' : '');
  const [treatment, setTreatment] = useState('credit');
  const [items, setItems]         = useState([{ description: '', amount: '' }]);
  const [saving, setSaving]       = useState(false);
  const [error, setError]         = useState('');

  const amt     = Number(amount) || 0;
  const applied = Math.min(amt, balance);
  const excess  = Math.max(0, amt - balance);
  const debitTotal = items.reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const fmt = (n) => `KES ${Number(n).toLocaleString()}`;

  async function submit() {
    setError('');
    if (!reason.trim() && mode !== 'debit') { setError('Give a reason'); return; }
    if (mode !== 'debit' && (!(amt > 0) || amt > net)) { setError(`Amount must be between 1 and ${fmt(net)}`); return; }
    if (mode === 'debit' && items.some((i) => !i.description.trim() || !(Number(i.amount) > 0))) { setError('Each charge needs a description and amount'); return; }
    setSaving(true);
    try {
      const token = await getIdToken(user);
      const url   = `${API_URL}/api/invoices/${invoice.id}/${mode === 'debit' ? 'debit-note' : 'credit-note'}`;
      const body  = mode === 'debit'
        ? { lineItems: items.map((i) => ({ description: i.description.trim(), amount: Number(i.amount) })), reason: reason.trim() || undefined }
        : { amount: amt, reason: reason.trim(), excessTreatment: treatment };
      const res  = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
        body: JSON.stringify(body),
      });
      const data = await readJson(res);
      if (!data.success) throw new Error(data.error || (data.errors || []).map((e) => e.msg).join(', ') || 'Failed');
      onDone(mode === 'debit'
        ? `Debit note ${data.invoiceNumber} issued and emailed`
        : `Credit note ${data.creditNoteNumber} issued${data.invoiceStatus === 'cancelled' ? ' — invoice cancelled' : ''}`);
    } catch (e) { setError(e.message); setSaving(false); }
  }

  const input = ui.input;
  const idp = `adj-${invoice.id}`;
  const title = { credit: 'Issue credit note', cancel: 'Cancel invoice', debit: 'Add charges (debit note)' }[mode];

  return (
    <div role="group" aria-labelledby={`${idp}-title`} className="space-y-4 rounded-[18px] border border-line bg-tint p-4">
      <h3 id={`${idp}-title`} className="font-display text-lg font-extrabold text-ink">{title}</h3>

      {mode === 'debit' ? (
        <>
          <p className="text-sm text-muted">Issues a new invoice for the extra charges, linked to <span className="font-mono text-ink">{invoice.invoiceNumber}</span>. The original stays as it is.</p>
          <datalist id="qb-products-debit">{PRODUCT_OPTIONS.map((p) => <option key={p} value={p} />)}</datalist>
          {items.map((it, i) => (
            <div key={i} className="flex gap-2">
              <input list="qb-products-debit" aria-label={`Charge ${i + 1} description`} value={it.description} placeholder="e.g. Dance Wear"
                onChange={(e) => setItems((xs) => xs.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} className={`${input} min-w-0 flex-1`} />
              <input type="number" inputMode="numeric" min="1" aria-label={`Charge ${i + 1} amount in KES`} value={it.amount} placeholder="Amount"
                onChange={(e) => setItems((xs) => xs.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} className={`${input} w-28 shrink-0 text-right font-mono`} />
            </div>
          ))}
          <button type="button" onClick={() => setItems((xs) => [...xs, { description: '', amount: '' }])}
            className="-ml-3 inline-flex min-h-11 items-center rounded-[12px] px-3 text-sm font-bold text-forest transition-colors hover:bg-cream">+ Add charge</button>
          <div>
            <label htmlFor={`${idp}-reason`} className={ui.label}>Reason <span className="font-normal text-muted">(optional)</span></label>
            <input id={`${idp}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Exam re-sit fee" className={input} />
          </div>
          <p className="text-sm text-muted">Total <strong className="text-ink">{fmt(debitTotal)}</strong> · emailed to the parent · new invoice in QuickBooks.</p>
        </>
      ) : (
        <>
          <div>
            <label htmlFor={`${idp}-amount`} className={ui.label}>Amount <span className="font-normal text-muted">(max {fmt(net)})</span></label>
            <input id={`${idp}-amount`} type="number" inputMode="numeric" min="1" max={net} value={amount} readOnly={mode === 'cancel'}
              onChange={(e) => setAmount(e.target.value)} className={`${mode === 'cancel' ? input.replace('bg-card', 'bg-cream') : input} font-mono`} />
          </div>
          <div>
            <label htmlFor={`${idp}-reason`} className={ui.label}>Reason</label>
            <input id={`${idp}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Dropped Ballet Grade 3" className={input} />
          </div>
          {amt > 0 && (
            <div className="space-y-1 text-sm text-ink">
              {applied > 0 && <p>• Clears {fmt(applied)} of the unpaid balance.</p>}
              {excess > 0 && <p>• {fmt(excess)} has already been paid. What should happen to it?</p>}
            </div>
          )}
          {excess > 0 && (
            <div className="space-y-2" role="radiogroup" aria-label="What happens to the amount already paid">
              {[
                ['credit', 'Keep as family credit', 'Applied automatically to this family’s next invoice'],
                ['refund', 'Refund to the parent', 'You pay it back (M-Pesa / bank); recorded as a refund'],
              ].map(([v, label, sub]) => (
                <label key={v} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-[14px] border-[1.5px] bg-card p-3 transition-colors ${treatment === v ? 'border-forest' : 'border-line hover:border-field'}`}>
                  <input type="radio" name={`${idp}-treatment`} value={v} checked={treatment === v} onChange={() => setTreatment(v)} className="mt-0.5 h-5 w-5 shrink-0 accent-forest" />
                  <span><span className="block text-[15px] font-bold text-ink">{label}</span><span className="block text-sm text-muted">{sub}</span></span>
                </label>
              ))}
            </div>
          )}
          <p className="text-sm text-muted">
            QuickBooks: credit memo against the same products{excess > 0 ? (treatment === 'refund' ? ', plus a refund receipt' : '; the paid part stays as customer credit') : ''}. The parent is emailed.
          </p>
        </>
      )}

      <FormAlert>{error}</FormAlert>
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        <button type="button" onClick={onClose} disabled={saving} className={ui.secondary}>Back</button>
        <button type="button" onClick={submit} disabled={saving} aria-busy={saving || undefined} className={mode === 'cancel' ? ui.danger : ui.primary}>
          {saving ? <><Spinner />Saving…</> : mode === 'cancel' ? 'Cancel invoice' : 'Issue'}
        </button>
      </div>
    </div>
  );
}

// ── Edit Invoice Modal ────────────────────────────────────────────────────────

function EditInvoiceModal({ user, invoice, onClose, onSaved }) {
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState('');

  const [form, setForm] = useState({
    parentName:  invoice.parentName  || '',
    parentEmail: invoice.parentEmail || '',
    parentPhone: invoice.parentPhone || '',
    reference:   invoice.reference   || '',
    issueDate:   invoice.issueDate   || '',
    dueDate:     invoice.dueDate     || '',
    partialPaymentAllowed: invoice.partialPaymentAllowed || false,
    minimumPayment:        invoice.minimumPayment ? String(invoice.minimumPayment) : '',
  });
  const [students,  setStudents]  = useState(
    invoice.students?.length ? invoice.students : [{ studentName: '' }]
  );
  const [lineItems, setLineItems] = useState(
    invoice.lineItems?.length
      ? invoice.lineItems.map((i) => ({ description: i.description, amount: String(i.amount) }))
      : [{ description: '', amount: '' }]
  );

  function setF(field) { return (e) => setForm((f) => ({ ...f, [field]: e.target.value })); }
  function updateStudent(i, val)     { setStudents((s) => s.map((x, idx) => idx === i ? { studentName: val } : x)); }
  function addStudent()              { setStudents((s) => [...s, { studentName: '' }]); }
  function removeStudent(i)          { setStudents((s) => s.filter((_, idx) => idx !== i)); }
  function updateItem(i, field, val) { setLineItems((items) => items.map((x, idx) => idx === i ? { ...x, [field]: val } : x)); }
  function addItem()                 { setLineItems((items) => [...items, { description: '', amount: '' }]); }
  function removeItem(i)             { setLineItems((items) => items.filter((_, idx) => idx !== i)); }

  const total = lineItems.reduce((s, item) => s + (parseFloat(item.amount) || 0), 0);
  // Charges are fixed once money has moved against the invoice — adjust with a
  // credit note / debit note instead (backend enforces this too).
  const isPaid = invoice.status === 'paid' || invoice.status === 'cancelled'
    || Number(invoice.amountPaid) > 0 || Number(invoice.creditedAmount) > 0;

  async function submit() {
    if (!form.parentName.trim())  { setError('Parent name is required'); return; }
    if (!form.parentEmail.trim() && !form.parentPhone.trim()) { setError('Add an email or a phone number'); return; }
    if (lineItems.some((i) => !i.description.trim() || !i.amount)) { setError('All line items need a description and amount'); return; }

    setSaving(true); setError('');
    try {
      const token = await getIdToken(user);
      const res   = await fetch(`${API_URL}/api/invoices/${invoice.id}`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
        body: JSON.stringify({
          parentName:   form.parentName.trim(),
          parentEmail:  form.parentEmail.trim(),
          parentPhone:  form.parentPhone.trim() || null,
          reference:    form.reference.trim() || null,
          ...(form.issueDate ? { issueDate: form.issueDate } : {}),
          dueDate:      form.dueDate || null,
          partialPaymentAllowed: form.partialPaymentAllowed,
          minimumPayment: form.partialPaymentAllowed && form.minimumPayment ? Number(form.minimumPayment) : null,
          students:  students.filter((s) => s.studentName.trim()).map((s) => ({ studentName: s.studentName.trim() })),
          ...(!isPaid && { lineItems: lineItems.map((i) => ({ description: i.description.trim(), amount: Number(i.amount) })) }),
        }),
      });
      const data = await readJson(res);
      if (!data.success) throw new Error(data.error || 'Failed to update invoice');
      onSaved({
        id: invoice.id,
        parentName:  form.parentName.trim(),
        parentEmail: form.parentEmail.trim(),
        parentPhone: form.parentPhone.trim() || null,
        reference:   form.reference.trim() || null,
        issueDate:   form.issueDate || invoice.issueDate || null,
        dueDate:     form.dueDate || null,
        students:    students.filter((s) => s.studentName.trim()),
        ...(!isPaid && {
          lineItems: lineItems.map((i) => ({ description: i.description.trim(), amount: Number(i.amount) })),
        }),
      });
    } catch (e) { setError(e.message); setSaving(false); }
  }

  return (
    <Modal titleId="edit-invoice-title" eyebrow="Edit invoice" title={<span className="font-mono text-[22px] font-medium tracking-normal">{invoice.invoiceNumber}</span>}
      subtitle="Changes are saved to the invoice and QuickBooks." onClose={onClose} busy={saving}
      alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={<>
        <button type="button" onClick={onClose} disabled={saving} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={submit} disabled={saving} aria-busy={saving || undefined} className={ui.primary}>
          {saving ? <><Spinner />Saving…</> : 'Save changes'}
        </button>
      </>}>
      <InvoiceFormBody idp="edit" datalistId="qb-products-edit" feesLocked={isPaid}
        form={form} setF={setF} setForm={setForm}
        students={students} updateStudent={updateStudent} addStudent={addStudent} removeStudent={removeStudent}
        lineItems={lineItems} updateItem={updateItem} addItem={addItem} removeItem={removeItem} total={total} />
    </Modal>
  );
}

// ── Inline confirmation (delete invoice, replace/revoke keys) ────────────────

// Focus lands on Cancel when it opens, so the safe choice is the default.
function ConfirmPanel({ title, children, confirmLabel, busyLabel, busy = false, disabled = false, onConfirm, onCancel }) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className="rounded-[18px] border border-failed-bg bg-failed-bg/40 p-4">
      <div className="flex gap-3">
        <FiAlertCircle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-failed-fg" />
        <div className="min-w-0">
          <p id={titleId} className="font-bold text-failed-fg">{title}</p>
          <p className="mt-1 text-sm text-ink">{children}</p>
        </div>
      </div>
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row">
        <button type="button" autoFocus onClick={onCancel} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={onConfirm} disabled={busy || disabled} aria-busy={busy || undefined} className={ui.danger}>
          {busy ? <><Spinner />{busyLabel}</> : confirmLabel}
        </button>
      </div>
    </div>
  );
}

// ── Invoice form (shared by Create / Edit modals) ─────────────────────────────

function InvoiceFormBody({ idp, datalistId, nameList, fieldErrors = {}, feesLocked = false, form, setF, setForm,
  students, updateStudent, addStudent, removeStudent, lineItems, updateItem, addItem, removeItem, total }) {
  const req = <span className="text-failed-fg" aria-hidden="true"> *</span>;
  const opt = <span className="font-normal text-muted"> (optional)</span>;
  // Server-side validation messages under the field they belong to.
  const err = (k) => fieldErrors[k] && <p id={`${idp}-${k}-err`} className="mt-1.5 text-sm font-semibold text-failed-fg">{fieldErrors[k]}</p>;
  const aria = (k) => (fieldErrors[k] ? { 'aria-invalid': true, 'aria-describedby': `${idp}-${k}-err` } : {});
  const itemErr = Object.entries(fieldErrors).find(([k]) => k.startsWith('lineItems'))?.[1];
  return (
    <div className="space-y-8">
      <section aria-labelledby={`${idp}-parent-h`}>
        <h3 id={`${idp}-parent-h`} className={ui.section}>Parent / guardian</h3>
        <div className="mt-4 space-y-4">
          <div>
            <label htmlFor={`${idp}-name`} className={ui.label}>Name{req}</label>
            <input id={`${idp}-name`} aria-required="true" autoComplete="off" list={nameList} value={form.parentName} onChange={setF('parentName')}
              placeholder="Jane Mwangi" className={ui.input} {...aria('customerName')} />
            {err('customerName')}
          </div>
          <div>
            <label htmlFor={`${idp}-email`} className={ui.label}>Email</label>
            <input id={`${idp}-email`} type="email" inputMode="email" autoComplete="off" value={form.parentEmail}
              onChange={setF('parentEmail')} placeholder="jane@example.com" className={ui.input} {...aria('customerEmail')} />
            {err('customerEmail')}
          </div>
          <div>
            <label htmlFor={`${idp}-phone`} className={ui.label}>Phone</label>
            <input id={`${idp}-phone`} type="tel" inputMode="tel" autoComplete="off" value={form.parentPhone} onChange={setF('parentPhone')}
              placeholder="0712 345 678" className={`${ui.input} font-mono`} {...aria('customerPhone')} />
            {err('customerPhone')}
            <p className="mt-1.5 text-xs text-muted">Add an email, a phone, or both. We need one to send the invoice.</p>
          </div>
          {'reference' in form && (
            <div>
              <label htmlFor={`${idp}-ref`} className={ui.label}>For{opt}</label>
              <input id={`${idp}-ref`} autoComplete="off" maxLength={80} value={form.reference} onChange={setF('reference')}
                placeholder="e.g. Term 1 fees" className={ui.input} />
            </div>
          )}
        </div>
      </section>

      <section aria-labelledby={`${idp}-students-h`}>
        <div className="flex items-center justify-between gap-3">
          <h3 id={`${idp}-students-h`} className={ui.section}>Students</h3>
          <button type="button" onClick={addStudent} className={ui.addBtn}>+ Add student</button>
        </div>
        <div className="mt-3 space-y-2">
          {students.map((s, i) => (
            <div key={i} className="flex gap-2">
              <input aria-label={`Student ${i + 1} name`} autoComplete="off" value={s.studentName}
                onChange={(e) => updateStudent(i, e.target.value)} placeholder={`Student ${i + 1} name`} className={`${ui.input} min-w-0 flex-1`} />
              {students.length > 1 && (
                <button type="button" onClick={() => removeStudent(i)} aria-label={`Remove student ${i + 1}`} className={ui.iconBtn}>
                  <FiX className="h-5 w-5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby={`${idp}-fees-h`}>
        <div className="flex items-center justify-between gap-3">
          <h3 id={`${idp}-fees-h`} className={ui.section}>Fee breakdown</h3>
          {!feesLocked && <button type="button" onClick={addItem} className={ui.addBtn}>+ Add fee</button>}
        </div>
        {feesLocked ? (
          <p className="mt-3 rounded-[14px] bg-pending-bg px-4 py-3 text-sm text-pending-fg">
            Fees can&apos;t be changed once an invoice has a payment or credit note. Use <strong>Issue credit note</strong> to reduce it or <strong>Add charges</strong> for extra fees.
          </p>
        ) : (
          <>
            <datalist id={datalistId}>{PRODUCT_OPTIONS.map((p) => <option key={p} value={p} />)}</datalist>
            <div className="mt-3 space-y-2">
              {lineItems.map((item, i) => (
                <div key={i} className="flex gap-2">
                  <input list={datalistId} aria-label={`Fee ${i + 1} description`} autoComplete="off" value={item.description}
                    onChange={(e) => updateItem(i, 'description', e.target.value)} placeholder="Select or type a fee" className={`${ui.input} min-w-0 flex-1`} />
                  <input type="number" inputMode="numeric" min="0" aria-label={`Fee ${i + 1} amount in KES`} value={item.amount}
                    onChange={(e) => updateItem(i, 'amount', e.target.value)} placeholder="0" step="1" className={`${ui.input} w-28 shrink-0 text-right font-mono sm:w-32`} />
                  {lineItems.length > 1 && (
                    <button type="button" onClick={() => removeItem(i)} aria-label={`Remove fee ${i + 1}`} className={ui.iconBtn}>
                      <FiX className="h-5 w-5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {itemErr && <p role="alert" className="mt-2 text-sm font-semibold text-failed-fg">{itemErr}</p>}
            {total > 0 && (
              <div className="mt-4 flex items-center justify-between gap-4 rounded-[18px] bg-forest px-5 py-4" aria-live="polite">
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-white/80">Total</span>
                <span className="font-display text-[26px] font-extrabold leading-none text-lime">
                  <span className="mr-1.5 text-sm text-white">KES</span>{total.toLocaleString()}
                </span>
              </div>
            )}
          </>
        )}
      </section>

      <section aria-labelledby={`${idp}-terms-h`}>
        <h3 id={`${idp}-terms-h`} className={ui.section}>Payment terms</h3>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end">
          {'issueDate' in form && (
            <div>
              <label htmlFor={`${idp}-issue`} className={ui.label}>Issue date</label>
              <input id={`${idp}-issue`} type="date" value={form.issueDate} onChange={setF('issueDate')} className={ui.input} {...aria('issueDate')} />
              {err('issueDate')}
            </div>
          )}
          <div>
            <label htmlFor={`${idp}-due`} className={ui.label}>Due date{opt}</label>
            <input id={`${idp}-due`} type="date" min={form.issueDate || undefined} value={form.dueDate} onChange={setF('dueDate')} className={ui.input} {...aria('dueDate')} />
            {err('dueDate')}
          </div>
          <label htmlFor={`${idp}-partial`} className="sm:col-span-2 flex min-h-12 cursor-pointer items-center gap-3 text-[15px] text-ink">
            <input id={`${idp}-partial`} type="checkbox" checked={form.partialPaymentAllowed}
              onChange={(e) => setForm((f) => ({ ...f, partialPaymentAllowed: e.target.checked }))}
              className="h-5 w-5 shrink-0 cursor-pointer accent-forest" />
            Allow partial payments
          </label>
        </div>
        {form.partialPaymentAllowed && (
          <div className="mt-4">
            <label htmlFor={`${idp}-min`} className={ui.label}>Minimum payment (KES){opt}</label>
            <input id={`${idp}-min`} type="number" inputMode="numeric" min="1" value={form.minimumPayment} onChange={setF('minimumPayment')}
              placeholder="e.g. 15000" className={`${ui.input} font-mono`} />
          </div>
        )}
      </section>

    </div>
  );
}

// ── Helper components ─────────────────────────────────────────────────────────

function SummaryCard({ label, value, color, dark = false }) {
  return (
    <div className={`rounded-[24px] p-6 min-w-0 ${dark ? 'bg-forest' : 'bg-card border border-line'}`}>
      <p className={`text-xs font-bold uppercase tracking-[0.14em] ${dark ? 'text-white/80' : 'text-muted'}`}>{label}</p>
      <p className={`font-display font-extrabold text-[28px] leading-tight mt-2 break-words ${dark ? 'text-lime' : color}`}>{value}</p>
    </div>
  );
}

// Icon + text, never colour alone.
const INVOICE_STATUS = {
  paid:      { cls: 'bg-success-bg text-success-fg', Icon: CheckIcon },
  partial:   { cls: 'bg-pending-bg text-pending-fg', Icon: PendingIcon },
  sent:      { cls: 'bg-[#E4ECF4] text-[#1D3F66]',  Icon: SendIcon },
  soon:      { cls: 'bg-pending-bg text-pending-fg', Icon: PendingIcon },
  overdue:   { cls: 'bg-failed-bg text-failed-fg',   Icon: AlertIcon },
  cancelled: { cls: 'bg-cream text-ink border border-line', Icon: BanIcon },
};

function InvoiceStatusBadge({ statusKey, label }) {
  const { cls, Icon } = INVOICE_STATUS[statusKey] || INVOICE_STATUS.sent;
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold whitespace-nowrap ${cls}`}>
      <Icon className="w-3.5 h-3.5" />{label}
    </span>
  );
}

// ── Overview tab ──────────────────────────────────────────────────────────────

function OverviewTab({ user, biz, txns: liveTxns, showToast, onOpenInvoices, onOpenTab }) {
  const paymentUrl   = user ? `${BASE_URL}/pay?businessId=${user.uid}` : '';
  const [retryingId, setRetryingId] = useState(null);
  const [txFilter, setTxFilter] = useState('all');
  // Payment dialogs: { kind: 'archive' | 'number' | 'details', tx }.
  const [dialog, setDialog] = useState(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState(null);
  const [restoringId, setRestoringId] = useState(null);
  // Hidden at once after archiving, before the live list catches up.
  const [hiddenIds, setHiddenIds] = useState(() => new Set());
  // Bumped after every archive / restore: reloads the charts and the Archived list.
  const [archiveVersion, setArchiveVersion] = useState(0);

  // A payment confirmed by M-Pesa after it was archived is a normal payment again.
  const txns = liveTxns.filter((t) => !(hiddenIds.has(t.id) && t.status !== 'success') && !isArchivedTx(t));
  const refreshKey = `${txns.map((t) => `${t.id}:${t.status}`).join('|')}#${archiveVersion}`;
  const findTx = (id) => liveTxns.find((t) => t.id === id) || null;

  const openDialog = (kind, tx) => { setDialogError(null); setDialog({ kind, tx }); };
  const closeDialog = () => { if (!dialogBusy) setDialog(null); };

  // Re-sends the M-Pesa prompt for a failed payment (a new, linked attempt).
  // A timed-out one is checked with M-Pesa first (server side).
  async function retry(tx, phone = null) {
    if (!tx?.id || retryingId) return false;
    setRetryingId(tx.id);
    try {
      await apiFetch(user, `/api/payments/${encodeURIComponent(tx.id)}/retry`, { method: 'POST', body: phone ? { phone } : {} });
      showToast(phone ? 'M-Pesa prompt sent to the new number' : 'M-Pesa prompt sent again. Ask the customer to check their phone');
      return true;
    } catch (err) {
      if (phone) setDialogError(err.message || 'Couldn’t send the prompt');
      else showToast(err.message || 'Couldn’t send the prompt', 'error');
      return false;
    } finally { setRetryingId(null); }
  }

  async function retryNewNumber(phone) {
    setDialogBusy(true);
    const ok = await retry(dialog.tx, phone);
    setDialogBusy(false);
    if (ok) setDialog(null);
  }

  async function archive(reason) {
    const tx = dialog?.tx;
    if (!tx?.id) return;
    setDialogBusy(true); setDialogError(null);
    try {
      await apiFetch(user, `/api/payments/${encodeURIComponent(tx.id)}/archive`, { method: 'PATCH', body: { reason } });
      setHiddenIds((prev) => new Set(prev).add(tx.id));
      setArchiveVersion((n) => n + 1);
      setDialog(null);
      showToast('Payment archived. Find it under Archived');
    } catch (err) {
      setDialogError(err.message || 'Couldn’t archive the payment');
    } finally { setDialogBusy(false); }
  }

  async function restore(p) {
    if (!p?.id || restoringId) return;
    setRestoringId(p.id);
    try {
      await apiFetch(user, `/api/payments/${encodeURIComponent(p.id)}/restore`, { method: 'PATCH' });
      setHiddenIds((prev) => { const next = new Set(prev); next.delete(p.id); return next; });
      setArchiveVersion((n) => n + 1);
      if (dialog?.tx?.id === p.id) setDialog(null);
      showToast('Payment restored to your dashboard');
    } catch (err) {
      showToast(err.message || 'Couldn’t restore the payment', 'error');
    } finally { setRestoringId(null); }
  }

  const actions = {
    findTx,
    onRetryNewNumber: (tx) => openDialog('number', tx),
    onArchive: (tx) => openDialog('archive', tx),
    onDetails: (tx) => openDialog('details', tx),
    onOpenSettings: () => onOpenTab('settings'),
    onShowArchived: () => {
      setTxFilter('archived');
      document.getElementById('transactions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  };

  // Footer buttons for the details dialog.
  function detailActions(tx) {
    if (tx.archivedView || isArchivedTx(tx)) {
      return <button type="button" onClick={() => restore(tx)} disabled={restoringId === tx.id} className={ui.primary}>{restoringId === tx.id ? 'Restoring…' : 'Restore'}</button>;
    }
    return (<>
      {isArchivableTx(tx) && <button type="button" onClick={() => openDialog('archive', tx)} className={ui.secondary}>Archive</button>}
      {canRetry(tx) && (
        <button type="button" disabled={retryingId === tx.id} className={ui.primary}
          onClick={async () => { if (await retry(tx)) setDialog(null); }}>
          {retryingId === tx.id ? 'Sending…' : 'Retry'}
        </button>
      )}
    </>);
  }
  // One page that scrolls as a whole: analytics (cards + charts, one range
  // selector) first, then payment setup, invoices and the transactions table.
  return (
    <div className="space-y-8">
      <AnalyticsOverview user={user} refreshKey={refreshKey} attentionActions={actions}
        onRetry={(tx) => retry(tx)} retryingId={retryingId}
        onOpenOverdue={() => onOpenInvoices('overdue')} onOpenExpenses={() => onOpenTab('expenses')} />

      <div className="flex flex-wrap gap-6 min-w-0">
        <PaymentLinkCard url={paymentUrl} onCopied={() => showToast('Payment link copied to clipboard')} />
        <MpesaSetupCard type={biz?.accountType} shortcode={biz?.shortcode} accountNumber={biz?.accountNumber} />
        <ScanToPayCard biz={biz} paymentUrl={paymentUrl} onOpen={() => onOpenTab('links')} showToast={showToast} />
      </div>

      <div className="grid gap-6 grid-cols-1 xl:grid-cols-2 items-start min-w-0">
        <InvoicesRemindersCard user={user} showToast={showToast} onOpen={onOpenInvoices} />
        <ReconciliationCard user={user} showToast={showToast} onOpen={() => onOpenTab('reports')} refreshKey={refreshKey} />
      </div>

      <div className="min-w-0">
        <TransactionTable txns={txns} filter={txFilter} onFilter={setTxFilter} retryingId={retryingId}
          onRetry={(tx) => retry(tx)} onRetryNewNumber={actions.onRetryNewNumber} onArchive={actions.onArchive} onDetails={actions.onDetails}
          archivedPanel={<ArchivedTransactions user={user} version={archiveVersion} restoringId={restoringId} onRestore={restore} onDetails={actions.onDetails} />} />
      </div>

      {dialog?.kind === 'archive' && (
        <ArchiveDialog tx={dialog.tx} busy={dialogBusy} error={dialogError} onConfirm={archive} onClose={closeDialog} />
      )}
      {dialog?.kind === 'number' && (
        <NewNumberDialog tx={dialog.tx} busy={dialogBusy} error={dialogError} onConfirm={retryNewNumber} onClose={closeDialog} />
      )}
      {dialog?.kind === 'details' && (
        <TxDetailsDialog tx={dialog.tx} onClose={closeDialog} actions={detailActions(dialog.tx)} />
      )}
    </div>
  );
}

// ── Settings tab (sidebar layout) ─────────────────────────────────────────────

const SETTINGS_SECTIONS = [
  { id: 'profile',      label: 'Business Information' },
  { id: 'email',        label: 'Email Configuration' },
  { id: 'payment',      label: 'Payment Settings' },
  { id: 'reminders',    label: 'Reminder Settings' },
  { id: 'terms',        label: 'School Terms' },
  { id: 'integrations', label: 'Integrations' },
];

function SettingsTab({ user, biz, onBizUpdate }) {
  const [section, setSection] = useState('profile');

  return (
    <div className="flex flex-col lg:flex-row gap-6">
      {/* Section nav — a scrolling row on small screens, a column from lg */}
      <aside className="lg:w-56 shrink-0">
        <nav aria-label="Settings sections" className="bg-card rounded-[24px] border border-line p-2 lg:sticky lg:top-8 flex lg:flex-col gap-1 overflow-x-auto">
          {SETTINGS_SECTIONS.map(({ id, label }) => (
            <button key={id} onClick={() => setSection(id)} aria-current={section === id ? 'page' : undefined}
              className={`text-left min-h-11 px-4 rounded-[14px] text-sm font-medium whitespace-nowrap transition-colors ${
                section === id ? 'bg-forest text-lime font-bold' : 'text-ink hover:bg-tint'
              }`}>
              {label}
            </button>
          ))}
        </nav>
      </aside>

      {/* Content */}
      <div className="flex-1 min-w-0">
        {section === 'profile'      && <ProfileSection      user={user} biz={biz} onBizUpdate={onBizUpdate} />}
        {section === 'email'        && <EmailConfigSection  user={user} biz={biz} />}
        {section === 'payment'      && <><PaymentOptions user={user} biz={biz} /><CardPaymentsOption user={user} biz={biz} /><PaymentSection user={user} biz={biz} /></>}
        {section === 'reminders'    && <ReminderRules user={user} />}
        {section === 'terms'        && <SchoolTermsSection user={user} showToast={null} />}
        {section === 'integrations' && <IntegrationsSection user={user} biz={biz} />}
      </div>
    </div>
  );
}

// ── Settings sections ─────────────────────────────────────────────────────────

// Resize + compress a logo image client-side using Canvas before uploading.
// Converts any format to WebP, caps dimensions, and drops file size to ~20-60 KB.
function resizeLogo(file, maxW, maxH, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let { width, height } = img;
      const ratio = Math.min(1, maxW / width, maxH / height);
      width  = Math.round(width  * ratio);
      height = Math.round(height * ratio);
      const canvas = document.createElement('canvas');
      canvas.width  = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => blob ? resolve(blob) : reject(new Error('Canvas conversion failed')),
        'image/webp',
        quality,
      );
    };
    img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Could not read image')); };
    img.src = objectUrl;
  });
}

const INVOICE_LAYOUTS = [
  { id: 'modern',  label: 'Modern',  desc: 'Green header, clean & contemporary', color: '#16a34a' },
  { id: 'classic', label: 'Classic', desc: 'Dark navy, traditional & formal',     color: '#1e3a5f' },
  { id: 'minimal', label: 'Minimal', desc: 'No fills, clean typography only',     color: '#111827' },
];

function ProfileSection({ user, biz, onBizUpdate }) {
  const fileInputRef = useRef(null);
  const [form, setForm] = useState({
    name:          biz?.name          || '',
    phone:         biz?.phone         || '',
    address:       biz?.address       || '',
    country:       biz?.country       || 'Kenya',
    state:         biz?.state         || '',
    city:          biz?.city          || '',
    zip:           biz?.zip           || '',
    website:       biz?.website       || '',
    kraPin:        biz?.kraPin        || '',
    logoUrl:       biz?.logoUrl       || '',
    invoiceLayout: biz?.invoiceLayout || 'modern',
  });
  const [saving,      setSaving]      = useState(false);
  const [uploading,   setUploading]   = useState(false);
  const [uploadErr,   setUploadErr]   = useState('');
  const [msg,         setMsg]         = useState(null);

  function setF(field) { return (e) => setForm((f) => ({ ...f, [field]: e.target.value })); }

  async function handleLogoFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setUploadErr('Image must be under 10 MB'); return; }
    setUploading(true); setUploadErr('');
    try {
      const compressed = await resizeLogo(file, 500, 250, 0.85);
      const path = `${user.uid}/logo.webp`;
      const { error: upErr } = await supabase().storage.from('logos')
        .upload(path, compressed, { contentType: 'image/webp', upsert: true });
      if (upErr) throw upErr;
      // Same path every time: the ?v= makes browsers and the CDN fetch the new image.
      const url = `${supabase().storage.from('logos').getPublicUrl(path).data.publicUrl}?v=${Date.now()}`;
      // Persist immediately so the logo survives a page reload
      await updateBusiness(user.uid, { logoUrl: url });
      setForm((f) => ({ ...f, logoUrl: url }));
      onBizUpdate?.((prev) => ({ ...prev, logoUrl: url }));
    } catch (err) { setUploadErr('Upload failed: ' + err.message); }
    finally { setUploading(false); }
  }

  async function save() {
    if (!form.name.trim()) { setMsg({ ok: false, text: 'Business name is required' }); return; }
    setSaving(true); setMsg(null);
    try {
      const updates = {
        name:          form.name.trim(),
        phone:         form.phone.trim()   || null,
        address:       form.address.trim() || null,
        country:       form.country        || null,
        state:         form.state.trim()   || null,
        city:          form.city.trim()    || null,
        zip:           form.zip.trim()     || null,
        website:       form.website.trim() || null,
        kraPin:        form.kraPin.trim()  || null,
        logoUrl:       form.logoUrl.trim() || null,
        invoiceLayout: form.invoiceLayout  || 'modern',
      };
      await updateBusiness(user.uid, updates);
      onBizUpdate?.((prev) => ({ ...prev, ...updates }));
      setMsg({ ok: true, text: 'Saved successfully' });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    finally { setSaving(false); }
  }

  return (
    <div className="bg-card rounded-[24px] border border-line p-6 sm:p-7">
      <h2 className="font-display font-extrabold text-2xl text-ink mb-1">Business Information</h2>
      <p className="text-xs text-muted mb-6">Appears on invoices, receipts and emails sent to parents.</p>

      {/* Logo upload */}
      <div className="mb-6 pb-6 border-b border-rule">
        <label className="block text-xs font-medium text-muted mb-3">Business Logo</label>
        <div className="flex items-start gap-4">
          <div className="w-24 h-24 border-2 border-dashed border-line rounded-[20px] flex items-center justify-center bg-tint shrink-0 overflow-hidden">
            {form.logoUrl
              ? <img src={form.logoUrl} alt="Logo" className="w-full h-full object-contain p-2" />
              : <MdSchool className="w-10 h-10 text-muted" />
            }
          </div>
          <div className="flex-1 space-y-2">
            <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp"
              className="hidden" onChange={handleLogoFile} />
            <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading}
              className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium border border-line rounded-[14px] hover:bg-tint transition-colors text-ink disabled:opacity-50">
              {uploading
                ? <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-field border-t-forest rounded-full" /> Uploading…</>
                : <>{form.logoUrl ? <><FiUpload className="w-3.5 h-3.5" />Replace logo</> : <><FiUpload className="w-3.5 h-3.5" />Upload logo</>}</>
              }
            </button>
            <p className="text-xs text-muted">Any image up to 10 MB — automatically resized &amp; compressed before upload</p>
            {uploadErr && <p className="text-xs text-failed-fg">{uploadErr}</p>}
            {form.logoUrl && !uploading && (
              <button type="button" onClick={() => setForm((f) => ({ ...f, logoUrl: '' }))}
                className="text-xs text-failed-fg hover:underline">Remove logo</button>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-muted mb-1">Business Name <span className="text-failed-fg">*</span></label>
          <input value={form.name} onChange={setF('name')} placeholder="Greenfield Academy"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">Phone No</label>
          <input value={form.phone} onChange={setF('phone')} placeholder="+254 700 000 000"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">KRA PIN</label>
          <input value={form.kraPin} onChange={setF('kraPin')} placeholder="P000000000A"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-muted mb-1">Address</label>
          <input value={form.address} onChange={setF('address')} placeholder="123 Ngong Road"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">Country</label>
          <select value={form.country} onChange={setF('country')}
            className="w-full px-3 py-3 text-sm text-ink border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none bg-white">
            {['Kenya', 'Uganda', 'Tanzania', 'Rwanda', 'Ethiopia', 'Nigeria', 'Ghana', 'South Africa'].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">State / County</label>
          <input value={form.state} onChange={setF('state')} placeholder="Nairobi County"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">City</label>
          <input value={form.city} onChange={setF('city')} placeholder="Nairobi"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">Zip / Postal Code</label>
          <input value={form.zip} onChange={setF('zip')} placeholder="00100"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-muted mb-1">Website</label>
          <input value={form.website} onChange={setF('website')} placeholder="https://yourbusiness.com"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
      </div>

      {/* Invoice layout picker */}
      <div className="mt-6 pt-6 border-t border-rule">
        <label className="block text-xs font-medium text-muted mb-1">Invoice Layout</label>
        <p className="text-xs text-muted mb-3">Applies to PDF invoices sent to parents and the receipt page.</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {INVOICE_LAYOUTS.map((layout) => {
            const selected = form.invoiceLayout === layout.id;
            return (
              <button key={layout.id} type="button"
                onClick={() => setForm((f) => ({ ...f, invoiceLayout: layout.id }))}
                className={`relative text-left p-3 rounded-[20px] border-2 transition-all ${
                  selected ? 'border-forest bg-success-bg/50' : 'border-line hover:border-field bg-white'
                }`}>
                {/* Color swatch + mini PDF preview */}
                <div className="rounded-[14px] overflow-hidden mb-2 h-16 flex flex-col">
                  <div className="h-6 w-full flex items-center px-2 gap-1.5"
                    style={{ background: layout.color }}>
                    <div className="w-3 h-3 rounded-full bg-white opacity-40" />
                    <div className="h-1.5 rounded bg-white opacity-40 flex-1" />
                  </div>
                  <div className="flex-1 bg-tint px-2 py-1.5 space-y-1">
                    <div className="h-1 rounded bg-sand w-3/4" />
                    <div className="h-1 rounded bg-sand w-1/2" />
                    <div className="h-1 rounded bg-cream w-full" />
                  </div>
                </div>
                <p className="text-xs font-semibold text-ink">{layout.label}</p>
                <p className="text-[10px] text-muted mt-0.5 leading-tight">{layout.desc}</p>
                {selected && (
                  <span className="absolute top-2 right-2 w-4 h-4 bg-forest rounded-full flex items-center justify-center">
                    <FiCheck className="w-2.5 h-2.5 text-white" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-3 mt-6 pt-5 border-t border-rule">
        <button onClick={save} disabled={saving}
          className="px-5 py-3 bg-forest hover:bg-forest-2 disabled:opacity-60 text-lime text-sm font-semibold rounded-[14px] transition-colors">
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        {msg && <span className={`text-sm font-medium ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>{msg.ok && <FiCheck className="w-4 h-4 inline mr-1" />}{msg.text}</span>}
      </div>
    </div>
  );
}

function EmailConfigSection({ user, biz }) {
  const [form, setForm] = useState({
    emailFromName: biz?.emailFromName || biz?.name || '',
    replyToEmail:  biz?.replyToEmail  || biz?.email || '',
  });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg]       = useState(null);

  async function save() {
    setSaving(true); setMsg(null);
    try {
      await updateBusiness(user.uid, {
        emailFromName: form.emailFromName.trim() || null,
        replyToEmail:  form.replyToEmail.trim()  || null,
        email:         form.replyToEmail.trim()  || null,
      });
      setMsg({ ok: true, text: 'Saved' });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    finally { setSaving(false); }
  }

  return (
    <div className="bg-card rounded-[24px] border border-line p-6 sm:p-7">
      <h2 className="font-display font-extrabold text-2xl text-ink mb-1">Email Configuration</h2>
      <p className="text-xs text-muted mb-6">Customise how your emails appear to parents.</p>

      <div className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-muted mb-1">From Name</label>
          <input value={form.emailFromName} onChange={(e) => setForm((f) => ({ ...f, emailFromName: e.target.value }))}
            placeholder="Greenfield Academy"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
          <p className="text-xs text-muted mt-1">Displayed as the sender name on all emails</p>
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">Reply-to Email</label>
          <input type="email" value={form.replyToEmail} onChange={(e) => setForm((f) => ({ ...f, replyToEmail: e.target.value }))}
            placeholder="billing@yourbusiness.com"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
          <p className="text-xs text-muted mt-1">When parents reply to emails, replies go to this address</p>
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">From Email (system)</label>
          <input disabled defaultValue="via BiloPay (managed)"
            className="w-full px-3 py-3 text-sm border border-line rounded-[14px] bg-tint text-muted outline-none cursor-not-allowed" />
          <p className="text-xs text-muted mt-1">Emails are sent via BiloPay&apos;s infrastructure on your behalf</p>
        </div>
      </div>

      <div className="flex items-center gap-3 mt-6 pt-5 border-t border-rule">
        <button onClick={() => setMsg(null)}
          className="px-5 py-3 border border-line text-muted text-sm font-medium rounded-[14px] hover:bg-tint transition-colors">Cancel</button>
        <button onClick={save} disabled={saving}
          className="px-5 py-3 bg-forest hover:bg-forest-2 disabled:opacity-60 text-lime text-sm font-semibold rounded-[14px] transition-colors">
          {saving ? 'Saving…' : 'Save'}
        </button>
        {msg && <span className={`text-sm font-medium ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

// Business-wide payment options (separate save from the Daraja credentials).
function PaymentOptions({ user, biz }) {
  const [allow, setAllow]   = useState(!!biz?.allowPartialPayments);
  const [min, setMin]       = useState(biz?.minimumPartialPayment ? String(biz.minimumPartialPayment) : '');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg]       = useState(null);

  async function save() {
    setSaving(true); setMsg(null);
    try {
      await updateBusiness(user.uid, {
        allowPartialPayments:  allow,
        minimumPartialPayment: allow && Number(min) > 0 ? Number(min) : null,
      });
      setMsg({ ok: true, text: 'Saved' });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    finally { setSaving(false); }
  }

  return (
    <div className="bg-card rounded-[24px] border border-line p-6 sm:p-7 mb-6">
      <h2 className="font-display font-extrabold text-2xl text-ink mb-1">Partial Payments</h2>
      <p className="text-xs text-muted mb-5">Let parents pay an invoice in instalments. They can never pay more than the balance owed.</p>
      <label className="flex items-center gap-3 cursor-pointer">
        <button type="button" role="switch" aria-checked={allow} onClick={() => setAllow((a) => !a)}
          className={`relative w-10 h-6 rounded-full transition-colors ${allow ? 'bg-forest' : 'bg-sand'}`}>
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${allow ? 'translate-x-4' : ''}`} />
        </button>
        <span className="text-sm text-ink">Allow partial payments on all invoices</span>
      </label>
      {allow && (
        <div className="mt-4 max-w-xs">
          <label className="block text-xs font-medium text-muted mb-1">Minimum payment (KES) <span className="text-muted font-normal">(optional)</span></label>
          <input type="number" min="1" value={min} onChange={(e) => setMin(e.target.value)} placeholder="No minimum"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
          <p className="text-xs text-muted mt-1">If the balance is below this, the parent pays the balance.</p>
        </div>
      )}
      <div className="flex items-center gap-3 mt-5">
        <button onClick={save} disabled={saving}
          className="px-5 py-3 bg-forest hover:bg-forest-2 disabled:opacity-60 text-lime text-sm font-semibold rounded-[14px] transition-colors">
          {saving ? 'Saving…' : 'Save'}
        </button>
        {msg && <span className={`text-sm font-medium ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

// Card & bank payments via Pesapal. Off by default; the switch only works once
// BiloPay has Pesapal set up on the server (live keys in production). The server
// also refuses card payments for schools that haven't switched this on.
function CardPaymentsOption({ user, biz }) {
  const [available, setAvailable] = useState(null);   // null = checking
  const [enabled, setEnabled]     = useState(biz?.cardPaymentsEnabled === true);
  const [saving, setSaving]       = useState(false);
  const [msg, setMsg]             = useState(null);

  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    fetch(`${API_URL}/api/payment/config/${user.uid}`, { headers: { 'ngrok-skip-browser-warning': 'true' } })
      .then((r) => r.json())
      .then((d) => { if (alive) setAvailable(!!d.cardPaymentsAvailable); })
      .catch(() => { if (alive) setAvailable(false); });
    return () => { alive = false; };
  }, [user]);

  async function save(next) {
    setSaving(true); setMsg(null);
    try {
      await updateBusiness(user.uid, { cardPaymentsEnabled: next });
      setEnabled(next);
      setMsg({ ok: true, text: next ? 'Card payments are on' : 'Card payments are off' });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    finally { setSaving(false); }
  }

  const locked = available !== true;
  return (
    <div className="bg-card rounded-[24px] border border-line p-6 sm:p-7 mb-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display font-extrabold text-2xl text-ink mb-1">Card &amp; Bank Payments</h2>
          <p className="text-xs text-muted">Let parents pay by card or bank transfer through Pesapal, alongside M-Pesa.</p>
        </div>
        {available === false && <span className="text-xs bg-cream text-muted px-2.5 py-1 rounded-full font-medium shrink-0">Coming soon</span>}
      </div>
      <label className={`flex items-center gap-3 mt-5 ${locked ? 'opacity-60' : 'cursor-pointer'}`}>
        <button type="button" role="switch" aria-checked={enabled} disabled={locked || saving} onClick={() => save(!enabled)}
          className={`relative w-10 h-6 rounded-full transition-colors ${enabled && !locked ? 'bg-forest' : 'bg-sand'} disabled:cursor-not-allowed`}>
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${enabled && !locked ? 'translate-x-4' : ''}`} />
        </button>
        <span className="text-sm text-ink">Offer card and bank payments on the pay page</span>
      </label>
      {available === false && (
        <p className="text-xs text-muted mt-3">Not available yet. BiloPay will turn this on once Pesapal is set up for your school.</p>
      )}
      {msg && <p className={`text-sm font-medium mt-3 ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>{msg.text}</p>}
    </div>
  );
}

function PaymentSection({ user, biz }) {
  const [form, setForm] = useState({
    shortcode:     biz?.shortcode     || '',
    passkey:       '',
    accountType:   biz?.accountType   || 'paybill',
    accountNumber: biz?.accountNumber || '',
    storeNumber:   biz?.storeNumber   || '',
    ghlLocationId: biz?.ghlLocationId || '',
  });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg]       = useState(null);
  // A passkey is stored (encrypted) server-side; it is never sent back.
  const [passkeySaved, setPasskeySaved] = useState(!!(biz?.mpesaPasskeySet || biz?.passkey));

  async function save() {
    if (!form.shortcode.trim() || (!passkeySaved && !form.passkey.trim())) {
      setMsg({ ok: false, text: 'Shortcode and passkey are required' }); return;
    }
    setSaving(true); setMsg(null);
    try {
      // Credentials go through the backend (passkey encrypted, change audited).
      await saveMpesaSettings(user, {
        shortcode:     form.shortcode.trim(),
        passkey:       form.passkey.trim() || undefined,
        accountType:   form.accountType,
        accountNumber: form.accountNumber.trim() || null,
        storeNumber:   form.storeNumber.trim() || null,
      });
      await updateBusiness(user.uid, {
        ghlLocationId: form.ghlLocationId.trim() || null,
      });
      setPasskeySaved(true);
      setForm((f) => ({ ...f, passkey: '' }));
      setMsg({ ok: true, text: 'Payment settings saved' });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    finally { setSaving(false); }
  }

  return (
    <div className="bg-card rounded-[24px] border border-line p-6 sm:p-7">
      <h2 className="font-display font-extrabold text-2xl text-ink mb-1">Payment Settings</h2>
      <p className="text-xs text-muted mb-6">M-Pesa Daraja credentials for your business.</p>

      <div className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-muted mb-2">Account Type</label>
          <div className="flex gap-4">
            {['paybill', 'till'].map((t) => (
              <label key={t} className="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="accountType" value={t} checked={form.accountType === t}
                  onChange={() => setForm((f) => ({ ...f, accountType: t }))} className="accent-[#0D2B22]" />
                <span className="text-sm text-ink capitalize">{t === 'till' ? 'Till Number' : 'Paybill'}</span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="mpesa-shortcode" className="block text-xs font-medium text-muted mb-1">{form.accountType === 'till' ? 'Till number' : 'Paybill number'} <span className="text-failed-fg">*</span></label>
          <input id="mpesa-shortcode" inputMode="numeric" value={form.shortcode} onChange={(e) => setForm((f) => ({ ...f, shortcode: e.target.value }))} placeholder="e.g. 600000"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none font-mono" />
        </div>
        {form.accountType === 'till' && (
          <div>
            <label htmlFor="mpesa-store" className="block text-xs font-medium text-muted mb-1">Store number <span className="text-muted font-normal">(optional)</span></label>
            <input id="mpesa-store" inputMode="numeric" value={form.storeNumber} onChange={(e) => setForm((f) => ({ ...f, storeNumber: e.target.value }))} placeholder="Head office number"
              className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none font-mono" />
            <p className="text-xs text-muted mt-1">The store (head office) number your Daraja passkey was issued for. Leave blank if it’s the same as your Till number.</p>
          </div>
        )}
        {form.accountType === 'paybill' && (
          <div>
            <label htmlFor="mpesa-account" className="block text-xs font-medium text-muted mb-1">Account Number <span className="text-muted font-normal">(optional)</span></label>
            <input id="mpesa-account" value={form.accountNumber} onChange={(e) => setForm((f) => ({ ...f, accountNumber: e.target.value }))} placeholder="STUDENT’S FULL NAME"
              className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
            <p className="text-xs text-muted mt-1">Leave blank: the Account No. is then the STUDENT’S FULL NAME from each invoice (M-Pesa keeps the first 12 characters). Fill in only if every payment goes to one account, like a bank account.</p>
          </div>
        )}
        <div>
          <label htmlFor="mpesa-passkey" className="block text-xs font-medium text-muted mb-1">Passkey {!passkeySaved && <span className="text-failed-fg">*</span>}</label>
          <input id="mpesa-passkey" type="password" autoComplete="off" value={form.passkey} onChange={(e) => setForm((f) => ({ ...f, passkey: e.target.value }))}
            placeholder={passkeySaved ? 'Saved and encrypted. Leave blank to keep it' : '••••••••'}
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none font-mono" />
          <p className="text-xs text-muted mt-1">{passkeySaved ? 'Your passkey is stored encrypted and is never shown again. Type a new one only to replace it.' : 'Found in your Safaricom Daraja dashboard'}</p>
        </div>
        <div>
          <label className="block text-xs font-medium text-muted mb-1">GHL Location ID <span className="text-muted font-normal">(optional)</span></label>
          <input value={form.ghlLocationId} onChange={(e) => setForm((f) => ({ ...f, ghlLocationId: e.target.value }))} placeholder="GoHighLevel location ID"
            className="w-full px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none font-mono" />
        </div>
      </div>

      <div className="flex items-center gap-3 mt-6 pt-5 border-t border-rule">
        <button onClick={save} disabled={saving}
          className="px-5 py-3 bg-forest hover:bg-forest-2 disabled:opacity-60 text-lime text-sm font-semibold rounded-[14px] transition-colors">
          {saving ? 'Saving…' : 'Save settings'}
        </button>
        {msg && <span className={`text-sm font-medium ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

function IntegrationsSection({ user }) {
  const [qbStatus,     setQbStatus]     = useState(null);
  const [qbLoading,    setQbLoading]    = useState(true);
  const [qbConnecting, setQbConnecting] = useState(false);
  const [qbError,      setQbError]      = useState(null);

  // QuickBooks connection status. State is set only after the request settles
  // (never synchronously in the effect), and ignored if the section unmounted.
  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    getIdToken(user)
      .then((token) => fetch(`${API_URL}/api/quickbooks/status`, {
        signal: ctrl.signal,
        headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
      }))
      .then((res) => res.json())
      .then((data) => { if (alive) setQbStatus(data); })
      .catch(() => { if (alive) setQbStatus({ connected: false }); })
      .finally(() => { clearTimeout(t); if (alive) setQbLoading(false); });
    return () => { alive = false; ctrl.abort(); clearTimeout(t); };
  }, [user]);

  async function connectQuickBooks() {
    setQbConnecting(true); setQbError(null);
    try {
      const token = await getIdToken(user);
      const res   = await fetch(`${API_URL}/api/quickbooks/auth-url`, {
        headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
      });
      const data = await readJson(res);
      if (!res.ok || !data.url) throw new Error(data?.error || `Server error ${res.status}`);
      window.location.href = data.url;
    } catch (err) { setQbError(err.message || 'Failed to connect'); setQbConnecting(false); }
  }

  return (
    <div className="bg-card rounded-[24px] border border-line p-6 sm:p-7">
      <h2 className="font-display font-extrabold text-2xl text-ink mb-1">Integrations</h2>
      <p className="text-xs text-muted mb-6">Connect third-party tools to extend BiloPay.</p>

      <div className="flex items-start justify-between gap-4 p-5 border border-line rounded-[20px]">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[14px] bg-[#2CA01C] flex items-center justify-center shrink-0">
            <span className="text-white font-bold text-sm">QB</span>
          </div>
          <div>
            <p className="font-semibold text-ink text-sm">QuickBooks</p>
            <p className="text-xs text-muted mt-0.5">Auto-record M-Pesa payments</p>
          </div>
        </div>
        {qbLoading
          ? <div className="animate-spin rounded-full h-5 w-5 border-2 border-forest border-t-transparent mt-1 shrink-0" />
          : qbStatus?.connected
            ? <span className="text-xs bg-success-bg text-success-fg px-2.5 py-1 rounded-full font-medium shrink-0">Connected</span>
            : <span className="text-xs bg-cream text-muted px-2.5 py-1 rounded-full font-medium shrink-0">Not connected</span>}
      </div>

      {!qbLoading && (
        <div className="mt-4 px-5">
          {qbStatus?.connected
            ? <p className="text-xs text-muted">Payments are automatically recorded in QuickBooks when customers include their email at checkout.</p>
            : <>
                <p className="text-xs text-muted mb-3">Connect QuickBooks to auto-record M-Pesa payments.</p>
                {qbError && <p className="text-xs text-failed-fg mb-2">{qbError}</p>}
                <button onClick={connectQuickBooks} disabled={qbConnecting}
                  className="px-4 py-2.5 bg-[#2CA01C] hover:bg-[#248016] disabled:opacity-60 text-white text-sm font-semibold rounded-[14px] transition-colors">
                  {qbConnecting ? 'Redirecting…' : 'Connect QuickBooks'}
                </button>
              </>}
        </div>
      )}

      <AcuemevoIntegration user={user} />
    </div>
  );
}

// ── Acuemevo (school management system) ───────────────────────────────────────
// The school's Acuemevo admin connects here: they get an API key (shown once),
// save the URL where BiloPay should send payment notifications, and can fire
// a signed test event. All calls are scoped to the signed-in business.

function CopyField({ label, value, mono = true, secret = false }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { /* clipboard blocked — the value is selectable */ }
  }
  return (
    <div>
      <p className="text-xs font-medium text-muted mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code className={`flex-1 min-w-0 px-3 py-2.5 text-xs bg-tint border border-line rounded-[14px] break-all select-all ${mono ? 'font-mono' : ''} ${secret ? 'text-ink' : 'text-ink'}`}>{value}</code>
        <button type="button" onClick={copy} className="px-3 py-2.5 text-xs font-semibold text-success-fg hover:bg-success-bg/50 rounded-[14px] shrink-0">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

function AcuemevoIntegration({ user }) {
  const [cfg, setCfg]           = useState(null);
  const [loadErr, setLoadErr]   = useState(null);
  const [busy, setBusy]         = useState(null);   // which action is running
  const [msg, setMsg]           = useState(null);   // { ok, text }
  const [newKey, setNewKey]     = useState(null);   // shown once
  const [secret, setSecret]     = useState(null);   // revealed signing secret
  const [confirm, setConfirm]   = useState(null);   // 'rotateKey' | 'revokeKey' | 'rotateSecret'
  const [urlInput, setUrlInput] = useState('');

  const call = useCallback(async (method, path, body) => {
    const token = await getIdToken(user);
    const res = await fetch(`${API_URL}/api/integrations/acuemevo${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': 'true' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.error || `Server error ${res.status}`);
    return data;
  }, [user]);

  const load = useCallback(async () => {
    try {
      const data = await call('GET', '');
      setCfg(data); setUrlInput(data.callbackUrl || ''); setLoadErr(null);
    } catch (e) { setLoadErr(e.message); }
  }, [call]);

  // Initial load: state is set in the promise callbacks (not synchronously in
  // the effect), and ignored if the component unmounted meanwhile.
  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    call('GET', '')
      .then((data) => { if (alive) { setCfg(data); setUrlInput(data.callbackUrl || ''); } })
      .catch((e) => { if (alive) setLoadErr(e.message); });
    return () => { alive = false; };
  }, [user, call]);

  async function run(name, fn) {
    setBusy(name); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(null); setConfirm(null); }
  }

  const issueKey = () => run('key', async () => {
    const d = await call('POST', '/key');
    setNewKey(d.apiKey);
    await load();
  });
  const revokeKey = () => run('revoke', async () => {
    await call('DELETE', '/key');
    setNewKey(null);
    setMsg({ ok: true, text: 'API key revoked. Acuemevo can no longer create invoices until you issue a new key.' });
    await load();
  });
  const saveUrl = () => run('url', async () => {
    await call('PUT', '/callback-url', { callbackUrl: urlInput.trim() });
    setMsg({ ok: true, text: urlInput.trim() ? 'Callback URL saved' : 'Callback URL removed' });
    await load();
  });
  const revealSecret = (rotate) => run('secret', async () => {
    const d = await call('POST', '/signing-secret', rotate ? { rotate: true } : {});
    setSecret(d.signingSecret);
    if (rotate) setMsg({ ok: true, text: 'Signing secret replaced. Give the new one to Acuemevo; the old one no longer matches.' });
    await load();
  });
  const sendTest = () => run('test', async () => {
    const d = await call('POST', '/test');
    setMsg(d.delivered
      ? { ok: true, text: `Test event delivered (HTTP ${d.status})` }
      : { ok: false, text: `Test event not delivered: ${d.status ? `Acuemevo answered HTTP ${d.status}` : d.error}` });
    await load();
  });

  const RESULT_TEXT = {
    delivered: { ok: true,  text: 'delivered' },
    pending:   { ok: false, text: 'still not accepted by Acuemevo; BiloPay will keep retrying' },
    failed:    { ok: false, text: 'still not accepted by Acuemevo' },
    skipped:   { ok: false, text: 'not sent: no notification URL is saved' },
    busy:      { ok: true,  text: 'already being sent right now' },
  };
  const resendOne = (n) => run(`resend:${n.id}`, async () => {
    const d = await call('POST', `/notifications/${encodeURIComponent(n.id)}/resend`);
    const r = RESULT_TEXT[d.result] || { ok: false, text: d.result };
    setMsg({ ok: r.ok, text: `${n.invoiceNumber || 'Notification'}: ${r.text}` });
    await load();
  });
  const resendAll = () => run('resendAll', async () => {
    const d = await call('POST', '/notifications/resend-all');
    const stillDown = d.pending + d.failed > 0;
    setMsg(stillDown
      ? { ok: false, text: `Acuemevo is still not accepting notifications${d.delivered ? ` (${d.delivered} got through before it failed)` : ''}. Try again later.` }
      : { ok: true, text: `${d.delivered} notification${d.delivered === 1 ? '' : 's'} delivered.` });
    await load();
  });

  const fmt = (iso) => (iso ? new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const btn = 'inline-flex min-h-11 items-center justify-center gap-2 px-4 text-sm font-bold rounded-[14px] transition-colors disabled:opacity-60';
  const connected = cfg?.hasKey && cfg?.callbackUrl;

  return (
    <div className="mt-6 border border-line rounded-[20px]">
      <div className="flex items-start justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[14px] bg-indigo-600 flex items-center justify-center shrink-0">
            <span className="text-white font-bold text-sm">AC</span>
          </div>
          <div>
            <p className="font-semibold text-ink text-sm">Acuemevo</p>
            <p className="text-xs text-muted mt-0.5">Receive invoices from Acuemevo and send back payment updates</p>
          </div>
        </div>
        {!cfg
          ? (loadErr ? null : <div className="animate-spin rounded-full h-5 w-5 border-2 border-forest border-t-transparent mt-1 shrink-0" />)
          : connected
            ? <span className="text-xs bg-success-bg text-success-fg px-2.5 py-1 rounded-full font-medium shrink-0">Connected</span>
            : <span className="text-xs bg-cream text-muted px-2.5 py-1 rounded-full font-medium shrink-0">Setup incomplete</span>}
      </div>

      {loadErr && <p className="px-5 pb-5 text-xs text-failed-fg">Couldn&apos;t load Acuemevo settings: {loadErr}</p>}

      {cfg && (
        <div className="px-5 pb-5 space-y-6 border-t border-rule pt-5">
          {msg && <p className={`text-sm font-medium ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>{msg.text}</p>}

          {/* 1. Details Acuemevo needs */}
          <div className="space-y-3">
            <p className="text-sm font-semibold text-ink">1. Give these to Acuemevo</p>
            {cfg.apiBaseUrl && <CopyField label="BiloPay API URL" value={cfg.apiBaseUrl} />}
            <CopyField label="Business ID" value={cfg.businessId} />
          </div>

          {/* 2. API key */}
          <div className="space-y-3">
            <p className="text-sm font-semibold text-ink">2. API key</p>
            <p className="text-xs text-muted">Acuemevo sends this with every request as <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>. It only works for your school.</p>

            {newKey && (
              <div className="p-4 bg-pending-bg/50 border border-pending-bg rounded-[14px] space-y-3">
                <p className="text-xs font-semibold text-pending-fg">Copy this key now. For security it won&apos;t be shown again.</p>
                <CopyField label="New API key" value={newKey} secret />
                <button type="button" onClick={() => setNewKey(null)} className="text-xs font-semibold text-pending-fg hover:underline">I&apos;ve saved it</button>
              </div>
            )}

            {cfg.hasKey
              ? <p className="text-sm text-ink">Active key ending <code className="font-mono">…{cfg.keyLast4}</code>{cfg.keyCreatedAt ? <span className="text-muted"> · created {fmt(cfg.keyCreatedAt)}</span> : null}</p>
              : <p className="text-sm text-muted">No API key yet.</p>}

            {confirm === 'rotateKey' || confirm === 'revokeKey' ? (
              <ConfirmPanel title={confirm === 'rotateKey' ? 'Replace the API key?' : 'Revoke the API key?'}
                confirmLabel={confirm === 'rotateKey' ? 'Replace key' : 'Revoke key'}
                busyLabel={confirm === 'rotateKey' ? 'Replacing…' : 'Revoking…'}
                busy={busy === 'key' || busy === 'revoke'} disabled={!!busy}
                onConfirm={confirm === 'rotateKey' ? issueKey : revokeKey} onCancel={() => setConfirm(null)}>
                {confirm === 'rotateKey'
                  ? 'The current key stops working immediately. Acuemevo must switch to the new key.'
                  : 'Acuemevo will no longer be able to create or update invoices.'}
              </ConfirmPanel>
            ) : (
              <div className="flex flex-wrap gap-2">
                {cfg.hasKey
                  ? <>
                      <button type="button" disabled={!!busy} onClick={() => setConfirm('rotateKey')} className={`${btn} border border-line text-ink hover:bg-tint`}>Replace key</button>
                      <button type="button" disabled={!!busy} onClick={() => setConfirm('revokeKey')} className={`${btn} text-failed-fg hover:bg-failed-bg/50`}>Revoke</button>
                    </>
                  : <button type="button" disabled={!!busy} onClick={issueKey} className={`${btn} bg-forest hover:bg-forest-2 text-lime`}>{busy === 'key' ? 'Creating…' : 'Create API key'}</button>}
              </div>
            )}
          </div>

          {/* 3. Callback URL */}
          <div className="space-y-3">
            <p className="text-sm font-semibold text-ink">3. Payment notification URL</p>
            <p className="text-xs text-muted">Where BiloPay sends a notification each time a parent pays an Acuemevo invoice.</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input id="acuemevo-callback-url" type="url" value={urlInput} onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://acuemevo.example.com/webhooks/bilohub"
                className="flex-1 min-w-0 px-3 py-3 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none font-mono" />
              <button type="button" disabled={!!busy || urlInput.trim() === (cfg.callbackUrl || '')} onClick={saveUrl}
                className={`${btn} bg-forest hover:bg-forest-2 text-lime shrink-0`}>{busy === 'url' ? 'Saving…' : 'Save URL'}</button>
            </div>
          </div>

          {/* 4. Signing secret */}
          <div className="space-y-3">
            <p className="text-sm font-semibold text-ink">4. Signing secret</p>
            <p className="text-xs text-muted">
              Every notification carries <code className="font-mono">X-BiloHub-Signature</code>. Acuemevo uses this secret to check it really came from BiloPay.
            </p>
            {secret
              ? <CopyField label="Signing secret" value={secret} secret />
              : cfg.hasSigningSecret
                ? <p className="text-sm text-ink">Secret ending <code className="font-mono">…{cfg.signingSecretLast4}</code></p>
                : <p className="text-sm text-muted">Created when you save a URL or create a key.</p>}
            {confirm === 'rotateSecret' ? (
              <ConfirmPanel title="Replace the signing secret?" confirmLabel="Replace secret" busyLabel="Replacing…"
                busy={busy === 'secret'} disabled={!!busy}
                onConfirm={() => revealSecret(true)} onCancel={() => setConfirm(null)}>
                Notifications will be signed with a new secret straight away. Acuemevo must update theirs, or they&apos;ll reject our notifications.
              </ConfirmPanel>
            ) : (
              <div className="flex flex-wrap gap-2">
                {!secret && <button type="button" disabled={!!busy} onClick={() => revealSecret(false)} className={`${btn} border border-line text-ink hover:bg-tint`}>{busy === 'secret' ? 'Loading…' : 'Show secret'}</button>}
                {cfg.hasSigningSecret && <button type="button" disabled={!!busy} onClick={() => setConfirm('rotateSecret')} className={`${btn} text-failed-fg hover:bg-failed-bg/50`}>Replace secret</button>}
              </div>
            )}
          </div>

          {/* 5. Test */}
          <div className="space-y-3">
            <p className="text-sm font-semibold text-ink">5. Test the connection</p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" disabled={!!busy || !cfg.callbackUrl} onClick={sendTest}
                className={`${btn} border border-line text-ink hover:bg-tint`}>{busy === 'test' ? 'Sending…' : 'Send test event'}</button>
              {!cfg.callbackUrl && <span className="text-xs text-muted">Save a notification URL first.</span>}
            </div>
            {cfg.lastDelivery && (
              <p className="text-xs text-muted">
                Last notification: <span className="font-mono">{cfg.lastDelivery.event}</span>{' '}
                {cfg.lastDelivery.ok
                  ? <span className="text-forest font-medium">delivered (HTTP {cfg.lastDelivery.status})</span>
                  : <span className="text-failed-fg font-medium">failed ({cfg.lastDelivery.status ? `HTTP ${cfg.lastDelivery.status}` : cfg.lastDelivery.error})</span>}
                {cfg.lastDelivery.at ? <> · {fmt(cfg.lastDelivery.at)}</> : null}
              </p>
            )}
          </div>

          {/* 6. Notifications that haven't gone through */}
          {cfg.undelivered?.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink">
                  Payment notifications not yet received by Acuemevo
                  <span className="ml-2 text-xs bg-failed-bg text-failed-fg px-2 py-0.5 rounded-full font-medium">{cfg.undelivered.length}</span>
                </p>
                {cfg.undelivered.length > 1 && (
                  <button type="button" disabled={!!busy} onClick={resendAll}
                    className={`${btn} border border-line text-ink hover:bg-tint`}>{busy === 'resendAll' ? 'Resending…' : 'Resend all'}</button>
                )}
              </div>
              <p className="text-xs text-muted">
                BiloPay keeps retrying for about 2 days, then stops. Once Acuemevo is back up, resend them here.
                Payments themselves are safe: they&apos;re already recorded on the invoices.
              </p>
              <ul className="divide-y divide-rule border border-rule rounded-[14px]">
                {cfg.undelivered.map((n) => (
                  <li key={n.id} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 p-3">
                    <div className="flex-1 min-w-0 text-xs space-y-0.5">
                      <p className="text-sm text-ink">
                        <span className="font-medium">{n.invoiceNumber || 'Invoice'}</span>
                        {n.amountPaid != null && <span className="text-muted"> · {n.currency} {Number(n.amountPaid).toLocaleString('en-KE')}</span>}
                        {n.receiptNumber && <span className="text-muted font-mono"> · {n.receiptNumber}</span>}
                      </p>
                      <p className="text-muted">
                        {n.status === 'failed'
                          ? <span className="text-failed-fg font-medium">Stopped retrying</span>
                          : <span className="text-pending-fg font-medium">Retrying{n.nextAttemptAt ? ` · next try ${fmt(n.nextAttemptAt)}` : ''}</span>}
                        {' · '}{n.attempts} attempt{n.attempts === 1 ? '' : 's'}
                        {n.lastError ? <> · last error: <span className="font-mono">{n.lastError}</span></> : null}
                      </p>
                      {n.createdAt && <p className="text-muted">Paid {fmt(n.createdAt)}</p>}
                    </div>
                    <button type="button" disabled={!!busy} onClick={() => resendOne(n)}
                      className={`${btn} border border-line text-ink hover:bg-tint shrink-0 self-start sm:self-center`}>
                      {busy === `resend:${n.id}` ? 'Sending…' : 'Resend'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Shared ────────────────────────────────────────────────────────────────────

// ── Toast notification ────────────────────────────────────────────────────────

const TOAST_STYLES = {
  success: { bg: 'bg-forest', icon: <FiCheck className="w-4 h-4 text-lime shrink-0" /> },
  error:   { bg: 'bg-failed-fg',  icon: <FiAlertCircle className="w-4 h-4 text-white shrink-0" /> },
  info:    { bg: 'bg-forest-2', icon: <FiLink className="w-4 h-4 text-lime shrink-0" /> },
};

function Toast({ message, type = 'success' }) {
  const { bg, icon } = TOAST_STYLES[type] || TOAST_STYLES.success;
  return (
    <>
      <style>{`
        @keyframes toastSlideUp {
          from { opacity: 0; transform: translate(-50%, 14px) scale(0.96); }
          to   { opacity: 1; transform: translate(-50%, 0)   scale(1);    }
        }
        .toast-anim { animation: toastSlideUp 0.2s cubic-bezier(0.16,1,0.3,1) forwards; }
      `}</style>
      <div className={`toast-anim fixed bottom-6 left-1/2 z-[9999] flex items-center gap-2.5 px-4 py-3 ${bg} text-white text-sm font-medium rounded-[16px] shadow-2xl pointer-events-none select-none`}>
        {icon}
        {message}
      </div>
    </>
  );
}
