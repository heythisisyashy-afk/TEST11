import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BellRing, Check, CheckCheck, Clock3, ConciergeBell, HandPlatter, Plus, Receipt, RefreshCw, UserRound, Volume2, VolumeX,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, EmptyState, Field, Modal, Select, Skeleton, Textarea, useToast } from '../../components/ui';
import { api, tokens } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, relativeTime, timeOnly } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface RequestRow {
  id: string; restaurant_id: string; branch_id: string; table_id: string | null; order_id: string | null;
  request_type: string; note: string | null; guest_id: string | null; status: string; assigned_to: string | null;
  created_by: string | null; created_at: string; accepted_at: string | null; resolved_at: string | null;
  table_code: string | null; table_label: string | null; assignee_name: string | null;
}
interface MiniTable { id: string; code: string; label: string | null; seats: number; section: string | null; status: string }

const TYPE_META: Record<string, { label: string; icon: React.ReactNode; tone: 'ember' | 'info' | 'warning' | 'success' | 'neutral' }> = {
  waiter: { label: 'Call waiter', icon: <ConciergeBell className="h-4 w-4" />, tone: 'ember' },
  bill: { label: 'Bill requested', icon: <Receipt className="h-4 w-4" />, tone: 'info' },
  assistance: { label: 'Assistance', icon: <HandPlatter className="h-4 w-4" />, tone: 'warning' },
  water: { label: 'Water', icon: <HandPlatter className="h-4 w-4" />, tone: 'info' },
  cutlery: { label: 'Cutlery', icon: <HandPlatter className="h-4 w-4" />, tone: 'neutral' },
};
const typeMeta = (type: string) => TYPE_META[type] ?? { label: type.replace(/_/g, ' '), icon: <BellRing className="h-4 w-4" />, tone: 'neutral' as const };
const TABS = [
  { id: 'pending', label: 'Waiting' }, { id: 'accepted', label: 'In progress' }, { id: 'resolved', label: 'Resolved' }, { id: 'all', label: 'All requests' },
];

function waitMinutes(createdAt: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 60_000));
}

export default function RequestsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId, user, hasPerm } = useAuth();
  const canTake = hasPerm('waiter.access', 'table.manage');
  const [status, setStatus] = useState('pending');
  const [busy, setBusy] = useState<string | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistTableId, setAssistTableId] = useState('');
  const [assistNote, setAssistNote] = useState('');
  const [soundOn, setSoundOn] = useState(() => { try { return window.localStorage.getItem('restro_requests_sound') !== 'off'; } catch { return true; } });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { setStatus('pending'); }, [activeBranchId]);

  const requests = useQuery<RequestRow[]>({
    queryKey: ['waiter-requests', activeBranchId, status],
    enabled: Boolean(activeBranchId),
    queryFn: () => api(`/api/waiter/requests${status === 'all' ? '' : `?status=${status}`}`),
    refetchInterval: 15_000,
  });
  const allPending = useQuery<RequestRow[]>({
    queryKey: ['waiter-requests', activeBranchId, 'pending'],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/waiter/requests?status=pending'),
    refetchInterval: 15_000,
  });
  const allAccepted = useQuery<RequestRow[]>({
    queryKey: ['waiter-requests', activeBranchId, 'accepted'],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/waiter/requests?status=accepted'),
  });
  const tables = useQuery<MiniTable[]>({
    queryKey: ['waiter-all-tables', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/restaurant/tables'),
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['waiter-requests'] });

  useRealtime(tokens.getAccess(), activeBranchId ? [`branch:${activeBranchId}`] : [], (event) => {
    if (event === 'waiter.request') {
      if (soundOn) playChime();
      invalidate();
    }
  });

  const playChime = () => {
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      const now = ctx.currentTime;
      [1046, 1318].forEach((freq, i) => {
        const osc = ctx.createOscillator(); const gain = ctx.createGain();
        osc.frequency.value = freq; osc.type = 'sine';
        gain.gain.setValueAtTime(0.0001, now + i * 0.18);
        gain.gain.exponentialRampToValueAtTime(0.2, now + i * 0.18 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.16);
        osc.connect(gain).connect(ctx.destination); osc.start(now + i * 0.18); osc.stop(now + i * 0.18 + 0.18);
      });
      window.setTimeout(() => void ctx.close().catch(() => undefined), 800);
    } catch { /* ignore */ }
  };

  const act = async (row: RequestRow, action: 'accept' | 'resolve') => {
    setBusy(`${action}-${row.id}`);
    try {
      await api(`/api/waiter/requests/${row.id}/${action}`, { method: 'POST' });
      toast(action === 'accept' ? 'Request accepted' : 'Request resolved', action === 'accept' ? 'The guest knows you are on the way.' : `${row.table_code ? `Table ${row.table_code}` : 'Guest'} · ${typeMeta(row.request_type).label.toLowerCase()} completed.`);
      invalidate();
    } catch (error) {
      toast('Could not update request', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally { setBusy(null); }
  };

  const submitAssistance = async () => {
    if (!assistNote.trim()) { toast('Add a note', 'Describe what assistance is needed.', 'error'); return; }
    setBusy('assist');
    try {
      await api('/api/waiter/assistance', { method: 'POST', body: { tableId: assistTableId || null, note: assistNote.trim() } });
      toast('Manager notified', 'An assistance request has been raised.');
      setAssistOpen(false); setAssistNote(''); setAssistTableId('');
      invalidate();
    } catch (error) { toast('Could not raise request', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusy(null); }
  };

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      try { window.localStorage.setItem('restro_requests_sound', next ? 'on' : 'off'); } catch { /* ignore */ }
      if (next) playChime();
      return next;
    });
  };

  const rows = requests.data ?? [];
  const pendingCount = (allPending.data ?? []).length;
  const acceptedCount = (allAccepted.data ?? []).length;
  const tabCount = (id: string) => (id === 'pending' ? pendingCount : id === 'accepted' ? acceptedCount : undefined);

  return (
    <>
      <PageHeader title="Guest requests" subtitle="Calls for a waiter, bill requests and assistance from tables — in real time."
        actions={<div className="flex items-center gap-2">
          <Button variant={soundOn ? 'outline' : 'ghost'} icon={soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />} onClick={toggleSound}>{soundOn ? 'Sound on' : 'Muted'}</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAssistOpen(true)}>Request assistance</Button>
          <Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', requests.isFetching && 'animate-spin')} />} onClick={() => { invalidate(); void allAccepted.refetch(); }}>Refresh</Button>
        </div>} />

      <div className="mb-4 grid grid-cols-3 gap-3">
        <Card className="flex items-center gap-3 py-3.5">
          <span className={cx('grid h-10 w-10 place-items-center rounded-xl', pendingCount ? 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300' : 'bg-ink-100 text-ink-400 dark:bg-ink-800')}><BellRing className="h-5 w-5" /></span>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Waiting</p><p className="tabular font-display text-2xl font-extrabold">{pendingCount}</p></div>
        </Card>
        <Card className="flex items-center gap-3 py-3.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><Clock3 className="h-5 w-5" /></span>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">In progress</p><p className="tabular font-display text-2xl font-extrabold">{acceptedCount}</p></div>
        </Card>
        <Card className="flex items-center gap-3 py-3.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300"><CheckCheck className="h-5 w-5" /></span>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Assigned to you</p><p className="tabular font-display text-2xl font-extrabold">{[...(allPending.data ?? []), ...(allAccepted.data ?? [])].filter((r) => r.assigned_to === user?.id).length}</p></div>
        </Card>
      </div>

      <Card className="mb-4 p-1.5">
        <div className="no-scrollbar flex gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const count = tabCount(tab.id);
            return (
              <button key={tab.id} onClick={() => setStatus(tab.id)} className={cx('flex flex-1 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition', status === tab.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
                {tab.label}
                {typeof count === 'number' && count > 0 && <span className={cx('tabular rounded-full px-1.5 py-0.5 text-[10px] font-black', status === tab.id ? 'bg-white/20' : tab.id === 'pending' ? 'bg-ember-500 text-white' : 'bg-ink-200 text-ink-600 dark:bg-ink-700 dark:text-ink-200')}>{count}</span>}
              </button>
            );
          })}
        </div>
      </Card>

      {requests.isPending ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
      ) : requests.isError ? (
        <Card><EmptyState icon={<BellRing className="h-5 w-5" />} title="Could not load requests" description={(requests.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void requests.refetch()}>Retry</Button>} /></Card>
      ) : rows.length === 0 ? (
        <Card className="py-8">
          <EmptyState icon={<CheckCheck className="h-6 w-6" />} title={status === 'pending' ? 'No guests waiting' : status === 'accepted' ? 'Nothing in progress' : 'No requests yet'}
            description={status === 'pending' ? 'When a guest taps “Call waiter” or requests the bill from their table, it appears here instantly.' : 'Requests will show up here as they come in.'} />
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {rows.map((row) => {
            const meta = typeMeta(row.request_type);
            const minutes = waitMinutes(row.created_at);
            const urgent = row.status === 'pending' && minutes >= 5;
            const mine = row.assigned_to === user?.id;
            const tableName = row.table_label || (row.table_code ? `Table ${row.table_code}` : 'General');
            return (
              <article key={row.id} className={cx('rounded-3xl border-2 bg-white p-4 dark:bg-ink-900', row.status === 'resolved' ? 'border-ink-200/70 opacity-75 dark:border-ink-800' : urgent ? 'border-rose-400 dark:border-rose-800' : row.status === 'accepted' ? 'border-sky-300 dark:border-sky-800' : 'border-ember-300 dark:border-ember-800')}>
                <div className="flex items-start gap-3">
                  <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-2xl',
                    meta.tone === 'ember' ? 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300'
                      : meta.tone === 'info' ? 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300'
                        : meta.tone === 'warning' ? 'bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300'
                          : 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300')}>{meta.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-lg font-extrabold leading-tight text-ink-900 dark:text-white">{tableName}</h3>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      {row.status === 'pending' && <Badge tone={urgent ? 'danger' : 'warning'}>{minutes} min waiting</Badge>}
                      {row.status === 'accepted' && <Badge tone="info">In progress</Badge>}
                      {row.status === 'resolved' && <Badge tone="success">Resolved</Badge>}
                      {row.status === 'cancelled' && <Badge tone="neutral">Cancelled</Badge>}
                    </div>
                    <p className="mt-1 text-xs font-medium text-ink-400">Raised {relativeTime(row.created_at)} at {timeOnly(row.created_at)}{row.table_label && row.table_code ? ` · Code ${row.table_code}` : ''}</p>
                    {row.note && <p className="mt-2 rounded-xl bg-ink-50 px-3 py-2 text-sm text-ink-700 dark:bg-ink-950 dark:text-ink-200">“{row.note}”</p>}
                    {(row.assignee_name || row.accepted_at || row.resolved_at) && (
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold text-ink-400">
                        {row.assignee_name && <span className="inline-flex items-center gap-1"><UserRound className="h-3 w-3" />{row.assignee_name}{mine ? ' (you)' : ''}</span>}
                        {row.accepted_at && <span>Accepted {timeOnly(row.accepted_at)}</span>}
                        {row.resolved_at && <span>Resolved {timeOnly(row.resolved_at)}</span>}
                      </div>
                    )}
                  </div>
                </div>
                {(row.status === 'pending' || row.status === 'accepted') && canTake && (
                  <div className="mt-4 flex gap-2">
                    {row.status === 'pending' && (
                      <Button full variant="primary" loading={busy === `accept-${row.id}`} icon={<Check className="h-4 w-4" />} onClick={() => void act(row, 'accept')}>{row.assigned_to && !mine ? 'Take over' : 'Accept'}</Button>
                    )}
                    <Button full variant={row.status === 'accepted' ? 'success' : 'outline'} loading={busy === `resolve-${row.id}`} icon={<CheckCheck className="h-4 w-4" />} onClick={() => void act(row, 'resolve')}>{row.status === 'accepted' ? 'Mark resolved' : 'Resolve directly'}</Button>
                  </div>
                )}
                {row.order_id && row.status === 'pending' && row.request_type === 'bill' && (
                  <p className="mt-3 text-[11px] font-semibold text-sky-600 dark:text-sky-300">Tip: open this table in the Captain app or POS to settle the bill.</p>
                )}
              </article>
            );
          })}
        </div>
      )}

      <Modal open={assistOpen} onClose={() => setAssistOpen(false)} title="Request manager assistance" size="md"
        footer={<><Button variant="ghost" onClick={() => setAssistOpen(false)}>Cancel</Button><Button loading={busy === 'assist'} icon={<BellRing className="h-4 w-4" />} onClick={() => void submitAssistance()}>Send request</Button></>}>
        <div className="space-y-4">
          <p className="text-sm text-ink-500">The manager on duty gets an instant alert. Use it for guest complaints, discounts, voids or anything needing approval.</p>
          <Field label="Table (optional)">
            <Select value={assistTableId} onChange={(e) => setAssistTableId(e.target.value)}>
              <option value="">Not table-specific</option>
              {(tables.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.label ?? `Table ${t.code}`}{t.section ? ` · ${t.section}` : ''}</option>)}
            </Select>
          </Field>
          <Field label="What do you need?"><Textarea rows={3} value={assistNote} onChange={(e) => setAssistNote(e.target.value)} maxLength={1000} placeholder="e.g. Guest at table 4 wants to split the bill three ways by card" /></Field>
        </div>
      </Modal>
    </>
  );
}
