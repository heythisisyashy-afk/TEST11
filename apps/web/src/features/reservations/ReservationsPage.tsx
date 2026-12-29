import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Armchair, BellRing, CalendarClock, CalendarDays, Check, ChevronLeft, ChevronRight, CircleAlert, CircleX, Clock,
  Hourglass, ListOrdered, Pencil, Phone, Plus, RefreshCw, Search, Timer, UserCheck, Users, Utensils, X,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Select, Skeleton, StatCard, Table, Textarea, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, relativeTime, timeOnly } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ember';
type TabId = 'reservations' | 'waitlist';

interface BranchLite { id: string; code: string; name: string }

interface Reservation {
  id: string; branchId: string; branchName: string | null; branchCode: string | null; customerId: string | null;
  customerName: string | null; name: string; phone: string; guests: number; reservedAt: string; durationMinutes: number;
  status: string; tableId: string | null; tableCode: string | null; tableLabel: string | null; notes: string | null;
  source: string; createdAt: string;
}
interface WaitlistEntry {
  id: string; branchId: string; branchName: string | null; name: string; phone: string; guests: number; status: string;
  estimatedMinutes: number | null; estimatedWaitMinutes: number | null; notifiedAt: string | null; seatedAt: string | null;
  createdAt: string; waitingMinutes: number;
}
interface WaitlistNotifyResult extends WaitlistEntry {
  message: string; notificationIds: string[]; deliveries: { status: string; count: number }[];
}
interface TableLite { id: string; code: string; label: string | null; seats: number; section: string | null; status: string }

/* --------------------------------- helpers -------------------------------- */
const RES_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  confirmed: { label: 'Confirmed', tone: 'info' },
  seated: { label: 'Seated', tone: 'success' },
  completed: { label: 'Completed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
  no_show: { label: 'No-show', tone: 'warning' },
};
const WAIT_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  waiting: { label: 'Waiting', tone: 'ember' },
  notified: { label: 'Notified', tone: 'info' },
  seated: { label: 'Seated', tone: 'success' },
  cancelled: { label: 'Left', tone: 'danger' },
};
const SOURCE_LABEL: Record<string, string> = { online: 'Online', phone: 'Phone', walk_in: 'Walk-in', staff: 'Staff' };

function localDateStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function datePlus(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localDateStr(d);
}
function splitLocal(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  return { date: localDateStr(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` };
}
function combineLocal(date: string, time: string): Date | null {
  if (!date || !time) return null;
  const d = new Date(`${date}T${time}`);
  return Number.isNaN(d.getTime()) ? null : d;
}
function errMessage(error: unknown, fallback = 'Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function resStatus(status: string) {
  return RES_STATUS[status] ?? { label: status, tone: 'neutral' as BadgeTone };
}
function waitStatus(status: string) {
  return WAIT_STATUS[status] ?? { label: status, tone: 'neutral' as BadgeTone };
}
function prettyDate(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
}
function waitLabel(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '—';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/* ================================== page ================================== */
export default function ReservationsPage() {
  const { hasPerm, branches, activeBranchId } = useAuth();
  const canRead = hasPerm('waiter.access', 'table.manage', 'order.view', 'report.view', 'restaurant.manage');
  const canManage = hasPerm('waiter.access', 'table.manage', 'restaurant.manage');
  const [tab, setTab] = useState<TabId>('reservations');
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';

  if (!canRead) {
    return (
      <>
        <PageHeader title="Reservations" subtitle="Table bookings and walk-in waitlist." />
        <Card><EmptyState icon={<CalendarClock className="h-5 w-5" />} title="Reservations are restricted" description="Your role doesn't include reservation access. Ask an owner or manager to grant it." /></Card>
      </>
    );
  }

  const tabs: { id: TabId; label: string; icon: ReactNode }[] = [
    { id: 'reservations', label: 'Reservations', icon: <CalendarDays className="h-4 w-4" /> },
    { id: 'waitlist', label: 'Walk-in waitlist', icon: <ListOrdered className="h-4 w-4" /> },
  ];

  return (
    <>
      <PageHeader
        title="Reservations & Waitlist"
        subtitle={`Table bookings, seating and the live walk-in queue for ${branchName}.`}
        actions={!canManage ? <Badge tone="neutral">View only</Badge> : undefined}
      />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>
      {tab === 'reservations'
        ? <ReservationsTab canManage={canManage} branches={branches} activeBranchId={activeBranchId} />
        : <WaitlistTab canManage={canManage} />}
    </>
  );
}

/* ------------------------------ reservations ------------------------------ */
function ReservationsTab({ canManage, branches, activeBranchId }: { canManage: boolean; branches: BranchLite[]; activeBranchId: string | null }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [date, setDate] = useState<string>(localDateStr());
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Reservation | null>(null);
  const [seating, setSeating] = useState<Reservation | null>(null);
  const [cancelling, setCancelling] = useState<Reservation | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);

  const query = useQuery<Reservation[]>({
    queryKey: ['reservations', date, status],
    queryFn: () => {
      const params = new URLSearchParams();
      if (date) params.set('date', date);
      if (status) params.set('status', status);
      const qs = params.toString();
      return api(`/api/reservations/reservations${qs ? `?${qs}` : ''}`);
    },
  });

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = query.data ?? [];
    if (!term) return all;
    return all.filter((r) => r.name.toLowerCase().includes(term) || r.phone.toLowerCase().includes(term) || (r.tableCode ?? '').toLowerCase().includes(term));
  }, [query.data, search]);

  const stats = useMemo(() => {
    const all = query.data ?? [];
    const active = all.filter((r) => r.status !== 'cancelled' && r.status !== 'no_show');
    return {
      bookings: all.length,
      covers: active.reduce((sum, r) => sum + r.guests, 0),
      confirmed: all.filter((r) => r.status === 'confirmed').length,
      seated: all.filter((r) => r.status === 'seated').length,
    };
  }, [query.data]);

  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['reservations'] }); void queryClient.invalidateQueries({ queryKey: ['res-tables'] }); };

  const complete = async (r: Reservation) => {
    setCompletingId(r.id);
    try {
      await api(`/api/reservations/reservations/${r.id}`, { method: 'PATCH', body: { status: 'completed' } });
      toast('Reservation completed', `${r.name}'s visit has been closed.`);
      refresh();
    } catch (error) { toast('Could not complete reservation', errMessage(error), 'error'); }
    finally { setCompletingId(null); }
  };

  const dateChips = [
    { label: 'Today', value: localDateStr() },
    { label: 'Tomorrow', value: datePlus(1) },
    { label: 'All dates', value: '' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Bookings" value={stats.bookings} delta={date ? prettyDate(date) : 'All dates'} icon={<CalendarClock className="h-5 w-5" />} tone="ember" />
        <StatCard label="Covers" value={stats.covers} delta="Guests expected (excluding cancelled)" icon={<Users className="h-5 w-5" />} tone="sky" />
        <StatCard label="Awaiting arrival" value={stats.confirmed} delta="Confirmed reservations" icon={<UserCheck className="h-5 w-5" />} tone="mint" />
        <StatCard label="Seated now" value={stats.seated} delta="Tables currently occupied" icon={<Armchair className="h-5 w-5" />} tone="rose" />
      </div>

      <Card className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-1 flex-wrap items-end gap-2">
          <Field label="Date" className="w-40">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <div className="flex gap-1.5 pb-0.5">
            {dateChips.map((chip) => (
              <button key={chip.label} type="button" onClick={() => setDate(chip.value)} className={cx('rounded-xl border px-3 py-2 text-xs font-bold transition', date === chip.value ? 'border-ink-900 bg-ink-900 text-white dark:border-white dark:bg-white dark:text-ink-900' : 'border-ink-200 text-ink-500 hover:border-ink-300 dark:border-ink-700')}>{chip.label}</button>
            ))}
          </div>
          <Field label="Status" className="w-40">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {Object.entries(RES_STATUS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Search" className="min-w-[180px] flex-1 sm:max-w-xs">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, phone or table…" className="pl-9" />
            </div>
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
          {canManage && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setEditing(null); setFormOpen(true); }}>New reservation</Button>}
        </div>
      </Card>

      {query.isPending ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : query.isError ? (
        <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load reservations" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CalendarClock className="h-5 w-5" />}
            title={search || status ? 'No reservations match these filters' : date ? `No reservations for ${prettyDate(date)}` : 'No reservations yet'}
            description={search || status ? 'Try clearing the search or choosing another status.' : 'Take a booking by phone or at the host desk — guests can also reserve online from your public page.'}
            action={canManage && !search && !status ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => { setEditing(null); setFormOpen(true); }}>New reservation</Button> : undefined}
          />
        </Card>
      ) : (
        <Card className="p-0 sm:p-0">
          <Table headers={['Guest', 'When', 'Party', 'Table', 'Status', 'Source', 'Notes', '']}>
            {rows.map((r) => {
              const meta = resStatus(r.status);
              const busy = completingId === r.id;
              return (
                <tr key={r.id}>
                  <td className="px-3 py-3">
                    <p className="text-sm font-bold">{r.name}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-400"><Phone className="h-3 w-3" />{r.phone}{r.branchCode ? ` · ${r.branchCode}` : ''}{r.customerId ? ' · Guest profile' : ''}</p>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
                    <p className="text-sm font-extrabold">{timeOnly(r.reservedAt)}</p>
                    <p className="text-[11px] text-ink-400">{new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(r.reservedAt))} · {r.durationMinutes} min</p>
                  </td>
                  <td className="px-3 py-3"><span className="inline-flex items-center gap-1.5 text-sm font-bold"><Users className="h-3.5 w-3.5 text-ink-400" />{r.guests}</span></td>
                  <td className="px-3 py-3">
                    {r.tableCode ? <span className="rounded-lg bg-ink-100 px-2 py-1 text-xs font-bold dark:bg-ink-800">{r.tableLabel || r.tableCode}</span> : <span className="text-xs text-ink-400">Unassigned</span>}
                  </td>
                  <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                  <td className="px-3 py-3 text-xs text-ink-500">{SOURCE_LABEL[r.source] ?? r.source}</td>
                  <td className="max-w-[200px] px-3 py-3"><p className="line-clamp-2 text-xs text-ink-500" title={r.notes ?? undefined}>{r.notes || <span className="text-ink-400">—</span>}</p></td>
                  <td className="px-3 py-3">
                    {canManage && (
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        {r.status === 'confirmed' && <Button size="sm" onClick={() => setSeating(r)}>Seat</Button>}
                        {r.status === 'seated' && <Button size="sm" variant="outline" loading={busy} onClick={() => void complete(r)}>Complete</Button>}
                        {(r.status === 'confirmed' || r.status === 'seated') && (
                          <>
                            {r.status === 'confirmed' && <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { setEditing(r); setFormOpen(true); }} aria-label="Edit reservation" />}
                            <Button size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20" icon={<X className="h-3.5 w-3.5" />} onClick={() => setCancelling(r)} aria-label="Cancel reservation" />
                          </>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
          <p className="border-t border-ink-100 px-4 py-3 text-[11px] text-ink-400 dark:border-ink-800">Seating a reservation assigns a table and marks it occupied. Completing closes the visit. Cancelling notifies the guest in-app.</p>
        </Card>
      )}

      {formOpen && (
        <ReservationFormModal
          reservation={editing}
          branches={branches}
          activeBranchId={activeBranchId}
          onClose={() => { setFormOpen(false); setEditing(null); }}
          onSaved={(message) => { setFormOpen(false); setEditing(null); refresh(); toast(editing ? 'Reservation updated' : 'Reservation created', message); }}
        />
      )}
      {seating && (
        <SeatModal
          reservation={seating}
          onClose={() => setSeating(null)}
          onDone={(message) => { setSeating(null); refresh(); toast('Guest seated', message); }}
        />
      )}
      {cancelling && (
        <CancelModal
          reservation={cancelling}
          onClose={() => setCancelling(null)}
          onDone={(message) => { setCancelling(null); refresh(); toast('Reservation cancelled', message); }}
        />
      )}
    </div>
  );
}

function useBranchTables(branchId: string | null) {
  return useQuery<TableLite[]>({
    queryKey: ['res-tables', branchId],
    enabled: Boolean(branchId),
    queryFn: () => api(`/api/restaurant/tables?branchId=${branchId}`),
  });
}

function ReservationFormModal({ reservation, branches, activeBranchId, onClose, onSaved }: {
  reservation: Reservation | null; branches: BranchLite[]; activeBranchId: string | null;
  onClose: () => void; onSaved: (message: string) => void;
}) {
  const { toast } = useToast();
  const isEdit = Boolean(reservation);
  const defaultBranch = reservation?.branchId ?? activeBranchId ?? branches[0]?.id ?? '';
  const initial = reservation ? splitLocal(reservation.reservedAt) : { date: localDateStr(), time: '19:30' };

  const [branchId, setBranchId] = useState(defaultBranch);
  const [name, setName] = useState(reservation?.name ?? '');
  const [phone, setPhone] = useState(reservation?.phone ?? '');
  const [email, setEmail] = useState('');
  const [guests, setGuests] = useState(String(reservation?.guests ?? 2));
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [duration, setDuration] = useState(String(reservation?.durationMinutes ?? 90));
  const [tableId, setTableId] = useState(reservation?.tableId ?? '');
  const [notes, setNotes] = useState(reservation?.notes ?? '');
  const [source, setSource] = useState<'phone' | 'walk_in' | 'staff'>('phone');
  const [saving, setSaving] = useState(false);

  const tables = useBranchTables(branchId || null);
  const branchTables = tables.data ?? [];

  const save = async () => {
    if (!branchId) { toast('Branch is required', 'Select which outlet this booking is for.', 'error'); return; }
    if (name.trim().length < 2) { toast('Guest name is required', 'Enter the name on the reservation.', 'error'); return; }
    if (phone.trim().length < 8) { toast('Phone number is required', 'Enter a valid contact number for the guest.', 'error'); return; }
    const g = Number(guests);
    if (!Number.isFinite(g) || !Number.isInteger(g) || g < 1 || g > 100) { toast('Invalid party size', 'Guests must be a whole number between 1 and 100.', 'error'); return; }
    const when = combineLocal(date, time);
    if (!when) { toast('Date and time required', 'Pick the reservation date and time.', 'error'); return; }
    const dur = Number(duration);
    if (!Number.isFinite(dur) || dur < 30 || dur > 480) { toast('Invalid duration', 'Duration must be between 30 and 480 minutes.', 'error'); return; }
    const trimmedEmail = email.trim().toLowerCase();
    if (!isEdit && trimmedEmail && !/^\S+@\S+\.\S+$/.test(trimmedEmail)) { toast('Invalid email', 'Enter a valid email or leave it blank.', 'error'); return; }

    const body: Record<string, unknown> = {
      name: name.trim(), phone: phone.trim(), guests: g, reservedAt: when.toISOString(), durationMinutes: dur,
      tableId: tableId || null, notes: notes.trim() || null,
    };
    if (!isEdit) {
      body.branchId = branchId;
      body.source = source;
      if (trimmedEmail) body.email = trimmedEmail;
    }
    setSaving(true);
    try {
      if (reservation) {
        await api(`/api/reservations/reservations/${reservation.id}`, { method: 'PATCH', body });
        onSaved(`${body.name as string} · ${g} guest${g === 1 ? '' : 's'} on ${prettyDate(date)} at ${time}.`);
      } else {
        await api('/api/reservations/reservations', { method: 'POST', body });
        onSaved(`${body.name as string} booked for ${g} guest${g === 1 ? '' : 's'} on ${prettyDate(date)} at ${time}.`);
      }
    } catch (error) { toast(isEdit ? 'Could not update reservation' : 'Could not create reservation', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  const selectedTable = branchTables.find((t) => t.id === tableId);

  return (
    <Modal
      open onClose={onClose} title={isEdit ? 'Edit reservation' : 'New reservation'} size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>{isEdit ? 'Save changes' : 'Create reservation'}</Button></div>}
    >
      <div className="space-y-4">
        {!isEdit && branches.length > 0 && (
          <Field label="Outlet" hint={branches.length === 1 ? 'Bookings are created at your only outlet.' : 'Choose which outlet is taking this booking.'}>
            <Select value={branchId} onChange={(e) => { setBranchId(e.target.value); setTableId(''); }} disabled={branches.length === 1}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
            </Select>
          </Field>
        )}
        {isEdit && reservation?.branchName && (
          <div className="flex items-center justify-between rounded-2xl bg-ink-50 px-3 py-2 text-xs dark:bg-ink-950">
            <span className="text-ink-400">Outlet</span><span className="font-bold">{reservation.branchName}</span>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Guest name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rohan Mehta" maxLength={120} autoFocus /></Field>
          <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+9198…" inputMode="tel" maxLength={20} /></Field>
        </div>
        {!isEdit && <Field label="Email (optional)" hint="A customer profile is created or matched by phone, so future visits are recognised automatically."><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="guest@email.com" maxLength={160} /></Field>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Guests"><Input type="number" min={1} max={100} step={1} inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value)} /></Field>
          <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Time"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
          <Field label="Duration">
            <Select value={duration} onChange={(e) => setDuration(e.target.value)}>
              {[60, 90, 120, 150, 180, 240].map((m) => <option key={m} value={m}>{m} min</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Assign a table (optional)" hint={selectedTable && selectedTable.seats < Number(guests) ? `Heads up: ${selectedTable.label || selectedTable.code} seats ${selectedTable.seats}, fewer than the party size.` : 'Leave unassigned to decide at seating time.'}>
          <Select value={tableId} onChange={(e) => setTableId(e.target.value)}>
            <option value="">Unassigned — choose when seating</option>
            {branchTables.map((t) => (
              <option key={t.id} value={t.id}>{t.code}{t.label ? ` · ${t.label}` : ''} · {t.seats} seats{t.section ? ` · ${t.section}` : ''}{t.status === 'occupied' ? ' (occupied)' : ''}</option>
            ))}
          </Select>
        </Field>
        <Field label="Notes (optional)"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Window table, birthday cake, wheelchair access" maxLength={1000} /></Field>
        {!isEdit && (
          <Field label="Booking source">
            <div className="flex flex-wrap gap-2">
              {(['phone', 'walk_in', 'staff'] as const).map((s) => (
                <button key={s} type="button" onClick={() => setSource(s)} className={cx('rounded-full border px-3 py-1.5 text-xs font-bold transition', source === s ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-200 text-ink-500 hover:border-ember-300 dark:border-ink-700')}>{SOURCE_LABEL[s]}</button>
              ))}
            </div>
          </Field>
        )}
        {isEdit && reservation && <p className="text-[11px] text-ink-400">Created {dateTime(reservation.createdAt)} · source {SOURCE_LABEL[reservation.source] ?? reservation.source}</p>}
      </div>
    </Modal>
  );
}

function SeatModal({ reservation, onClose, onDone }: { reservation: Reservation; onClose: () => void; onDone: (message: string) => void }) {
  const { toast } = useToast();
  const tables = useBranchTables(reservation.branchId);
  const [tableId, setTableId] = useState(reservation.tableId ?? '');
  const [saving, setSaving] = useState(false);
  const all = tables.data ?? [];

  // Default to the smallest free table that fits the party.
  useEffect(() => {
    if (reservation.tableId || tableId || all.length === 0) return;
    const fit = all.filter((t) => t.status !== 'occupied' && t.seats >= reservation.guests).sort((a, b) => a.seats - b.seats || a.code.localeCompare(b.code))[0];
    if (fit) setTableId(fit.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all]);

  const selected = all.find((t) => t.id === tableId);

  const seat = async () => {
    setSaving(true);
    try {
      const result = await api<Reservation>(`/api/reservations/reservations/${reservation.id}/seat`, { method: 'POST', body: { tableId: tableId || null } });
      const label = result.tableLabel || result.tableCode;
      onDone(label ? `${reservation.name} is seated at ${label}.` : `${reservation.name} has been marked as seated.`);
    } catch (error) { toast('Could not seat reservation', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Seat ${reservation.name}`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Armchair className="h-4 w-4" />} onClick={() => void seat()}>Seat guest{selected ? ` at ${selected.code}` : ''}</Button></div>}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-ink-50 p-3 text-sm dark:bg-ink-950">
          <div><p className="font-bold">{reservation.name} · {reservation.guests} guest{reservation.guests === 1 ? '' : 's'}</p><p className="text-xs text-ink-400">{dateTime(reservation.reservedAt)} · {reservation.phone}</p></div>
          <Badge tone="info">{timeOnly(reservation.reservedAt)}</Badge>
        </div>
        {/* quick pick grid */}
        <div>
          <p className="label">Pick a table</p>
          {tables.isPending ? <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
            : tables.isError ? <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-900/20 dark:text-rose-300">{errMessage(tables.error)}</p>
              : all.length === 0 ? <p className="rounded-xl bg-ink-50 p-3 text-xs text-ink-500 dark:bg-ink-950">No active tables in this outlet yet. You can still mark the guest as seated — the table will stay unassigned.</p>
                : (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {all.map((t) => {
                      const occupied = t.status === 'occupied';
                      const tooSmall = t.seats < reservation.guests;
                      const active = tableId === t.id;
                      return (
                        <button
                          key={t.id} type="button" onClick={() => setTableId(t.id)}
                          className={cx('rounded-xl border p-2.5 text-left transition', active ? 'border-ember-500 bg-ember-50 ring-2 ring-ember-500/30 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700', occupied && !active && 'opacity-70')}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-sm font-extrabold">{t.code}</span>
                            <span className="rounded-md bg-ink-100 px-1.5 py-0.5 text-[10px] font-bold text-ink-500 dark:bg-ink-800">{t.seats} seats</span>
                          </div>
                          <p className="mt-0.5 truncate text-[10px] text-ink-400">{t.label || t.section || 'Table'}</p>
                          <p className={cx('mt-1 text-[10px] font-bold', occupied ? 'text-amber-600' : tooSmall ? 'text-rose-500' : 'text-mint-600')}>{occupied ? 'Occupied' : tooSmall ? 'Too small' : 'Available'}</p>
                        </button>
                      );
                    })}
                  </div>
                )}
          {reservation.tableId && tableId && tableId !== reservation.tableId && <p className="mt-2 text-[11px] text-ink-500">Changing the table from {reservation.tableLabel || reservation.tableCode} to {selected?.label || selected?.code}.</p>}
          {!reservation.tableId && selected && selected.status === 'occupied' && <p className="mt-2 rounded-xl bg-amber-50 p-2.5 text-[11px] text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">This table is currently occupied — seating the guest here may double-book it. Pick an available table instead.</p>}
        </div>
      </div>
    </Modal>
  );
}

function CancelModal({ reservation, onClose, onDone }: { reservation: Reservation; onClose: () => void; onDone: (message: string) => void }) {
  const { toast } = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const cancelReservation = async () => {
    setSaving(true);
    try {
      await api(`/api/reservations/reservations/${reservation.id}/cancel`, { method: 'POST', body: reason.trim() ? { reason: reason.trim() } : {} });
      onDone(`${reservation.name}'s reservation was cancelled and the guest has been notified.`);
    } catch (error) { toast('Could not cancel reservation', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="Cancel reservation?" size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Keep reservation</Button><Button variant="danger" loading={saving} icon={<CircleX className="h-4 w-4" />} onClick={() => void cancelReservation()}>Cancel reservation</Button></div>}
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-600 dark:text-ink-300">This cancels <span className="font-bold">{reservation.name}</span>'s booking for {reservation.guests} guest{reservation.guests === 1 ? '' : 's'} on {dateTime(reservation.reservedAt)}. The guest receives an in-app notification and the slot is freed for other bookings.</p>
        <Field label="Reason (optional)" hint="Appended to the reservation notes and shared with the guest.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Guest requested to reschedule" maxLength={500} />
        </Field>
      </div>
    </Modal>
  );
}

/* --------------------------------- waitlist ------------------------------- */
function WaitlistTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<WaitlistEntry | null>(null);

  const query = useQuery<WaitlistEntry[]>({
    queryKey: ['waitlist', status],
    queryFn: () => api(`/api/reservations/waitlist${status ? `?status=${status}` : ''}`),
  });

  const rows = query.data ?? [];
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['waitlist'] }); };
  const inQueue = rows.filter((w) => w.status === 'waiting' || w.status === 'notified');
  const waitingGuests = inQueue.reduce((sum, w) => sum + w.guests, 0);
  const notifiedCount = rows.filter((w) => w.status === 'notified').length;
  const longestWait = inQueue.reduce((max, w) => Math.max(max, w.waitingMinutes), 0);
  const nextInLine = inQueue.find((w) => w.status === 'waiting');

  const act = async (w: WaitlistEntry, patch: { status?: string; estimatedMinutes?: number | null; guests?: number }, successTitle: string) => {
    setBusyId(w.id);
    try {
      await api(`/api/reservations/waitlist/${w.id}`, { method: 'PATCH', body: patch });
      toast(successTitle, `${w.name} · party of ${patch.guests ?? w.guests}`);
      refresh();
    } catch (error) { toast('Could not update waitlist', errMessage(error), 'error'); }
    finally { setBusyId(null); }
  };

  const notify = async (w: WaitlistEntry) => {
    setBusyId(w.id);
    try {
      const result = await api<WaitlistNotifyResult>(`/api/reservations/waitlist/${w.id}/notify`, { method: 'POST', body: {} });
      const sent = result.deliveries.filter((d) => d.status !== 'failed').reduce((n, d) => n + d.count, 0);
      const failed = result.deliveries.filter((d) => d.status === 'failed').reduce((n, d) => n + d.count, 0);
      toast(`Table-ready alert sent to ${w.name}`, `${sent} delivered${failed ? ` · ${failed} failed (connect WhatsApp in Settings for external delivery)` : ''} · ${result.message}`, failed && !sent ? 'error' : 'success');
      refresh();
    } catch (error) { toast('Could not notify guest', errMessage(error), 'error'); }
    finally { setBusyId(null); }
  };

  const filters: { id: string; label: string }[] = [
    { id: '', label: 'In queue' },
    { id: 'notified', label: 'Notified' },
    { id: 'seated', label: 'Seated' },
    { id: 'cancelled', label: 'Left' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Parties in queue" value={inQueue.length} delta={`${waitingGuests} guest${waitingGuests === 1 ? '' : 's'} waiting`} icon={<ListOrdered className="h-5 w-5" />} tone="ember" />
        <StatCard label="Longest wait" value={longestWait > 0 ? waitLabel(longestWait) : '—'} delta="Time since joining the queue" icon={<Hourglass className="h-5 w-5" />} tone="rose" />
        <StatCard label="Notified" value={notifiedCount} delta="Guests told their table is ready" icon={<BellRing className="h-5 w-5" />} tone="sky" />
        <StatCard label="Next up" value={nextInLine ? nextInLine.name : '—'} delta={nextInLine ? `Party of ${nextInLine.guests} · waiting ${waitLabel(nextInLine.waitingMinutes)}` : 'Nobody waiting right now'} icon={<UserCheck className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Walk-in queue</p>
          <p className="mt-1 text-xs text-ink-500">Add walk-in parties, give accurate wait estimates and send a table-ready alert when their table frees up. Estimates update as you seat guests.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-36" aria-label="Filter queue">
            {filters.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </Select>
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
          {canManage && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>Add to waitlist</Button>}
        </div>
      </Card>

      {query.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-52 w-full" />)}</div>
      ) : query.isError ? (
        <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load the waitlist" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<ListOrdered className="h-5 w-5" />}
            title={status === '' ? 'The queue is empty' : `No ${waitStatus(status).label.toLowerCase()} parties`}
            description={status === '' ? 'When a walk-in party arrives without a booking, add them here so the host team can manage the wait fairly.' : 'Try another filter to see the rest of the waitlist history.'}
            action={canManage && status === '' ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>Add to waitlist</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((w, index) => {
            const meta = waitStatus(w.status);
            const busy = busyId === w.id;
            const isQueue = w.status === 'waiting' || w.status === 'notified';
            const overdue = isQueue && w.estimatedMinutes !== null && w.waitingMinutes > w.estimatedMinutes;
            return (
              <Card key={w.id} className={cx('flex flex-col', w.status === 'seated' || w.status === 'cancelled' ? 'opacity-80' : undefined)}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-3">
                    <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-2xl font-display text-base font-black', isQueue ? 'bg-ember-100 text-ember-700 dark:bg-ember-900/40 dark:text-ember-300' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>{isQueue ? `#${index + 1}` : <Check className="h-5 w-5" />}</span>
                    <div>
                      <p className="font-display text-base font-extrabold leading-tight">{w.name}</p>
                      <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-400"><Phone className="h-3 w-3" />{w.phone}{w.branchName ? ` · ${w.branchName}` : ''}</p>
                    </div>
                  </div>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-lg font-extrabold">{w.guests}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Guests</p></div>
                  <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className={cx('tabular font-display text-lg font-extrabold', overdue ? 'text-rose-600' : undefined)}>{waitLabel(w.waitingMinutes)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Waited</p></div>
                  <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className={cx('tabular font-display text-lg font-extrabold', overdue ? 'text-rose-600' : 'text-ember-600')}>{waitLabel(w.estimatedWaitMinutes)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Quoted</p></div>
                </div>

                <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-400">
                  <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />Joined {relativeTime(w.createdAt)}</span>
                  {w.notifiedAt && <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400"><BellRing className="h-3 w-3" />Alerted {relativeTime(w.notifiedAt)}</span>}
                  {w.seatedAt && <span className="inline-flex items-center gap-1 text-mint-600"><Armchair className="h-3 w-3" />Seated {relativeTime(w.seatedAt)}</span>}
                </div>
                {overdue && isQueue && <p className="mt-2 rounded-xl bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-900/20 dark:text-rose-300">Running {w.waitingMinutes - (w.estimatedMinutes ?? 0)} min past the quoted wait — consider a quick update or a complimentary gesture.</p>}

                {canManage && isQueue && (
                  <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800">
                    {w.status === 'waiting' && <Button size="sm" variant="outline" loading={busy} icon={<BellRing className="h-3.5 w-3.5" />} onClick={() => void notify(w)}>Notify</Button>}
                    {w.status === 'notified' && <Button size="sm" variant="outline" loading={busy} icon={<BellRing className="h-3.5 w-3.5" />} onClick={() => void notify(w)}>Notify again</Button>}
                    <Button size="sm" loading={busy} icon={<Armchair className="h-3.5 w-3.5" />} onClick={() => void act(w, { status: 'seated' }, 'Guest seated')}>Seat</Button>
                    <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(w)} aria-label="Edit wait time" />
                    <Button size="sm" variant="ghost" className="ml-auto text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20" icon={<X className="h-3.5 w-3.5" />} onClick={() => void act(w, { status: 'cancelled' }, 'Guest removed from queue')} aria-label="Remove from waitlist" />
                  </div>
                )}
                {canManage && w.status === 'notified' && <p className="mt-2 text-[11px] text-ink-400">Waiting for the guest to arrive — seat them when they walk in, or remove them if they left.</p>}
              </Card>
            );
          })}
        </div>
      )}

      {addOpen && (
        <WaitlistFormModal
          onClose={() => setAddOpen(false)}
          onSaved={(message) => { setAddOpen(false); refresh(); toast('Added to waitlist', message); }}
        />
      )}
      {editing && (
        <WaitlistEditModal
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => { setEditing(null); refresh(); toast('Waitlist updated', message); }}
        />
      )}
    </div>
  );
}

function WaitlistFormModal({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const { toast } = useToast();
  const { branches, activeBranchId } = useAuth();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [guests, setGuests] = useState('2');
  const [estimate, setEstimate] = useState('');
  const [saving, setSaving] = useState(false);
  const branchName = branches.find((b) => b.id === activeBranchId)?.name;

  const save = async () => {
    if (name.trim().length < 2) { toast('Guest name is required', 'Enter the name for the waitlist.', 'error'); return; }
    if (phone.trim().length < 8) { toast('Phone number is required', 'We use the phone number to send the table-ready alert.', 'error'); return; }
    const g = Number(guests);
    if (!Number.isFinite(g) || !Number.isInteger(g) || g < 1 || g > 100) { toast('Invalid party size', 'Guests must be a whole number between 1 and 100.', 'error'); return; }
    let estimated: number | null = null;
    if (estimate.trim() !== '') {
      const e = Number(estimate);
      if (!Number.isFinite(e) || !Number.isInteger(e) || e < 0 || e > 600) { toast('Invalid estimate', 'Enter a wait estimate between 0 and 600 minutes, or leave it blank to auto-calculate.', 'error'); return; }
      estimated = e;
    }
    setSaving(true);
    try {
      const created = await api<WaitlistEntry>('/api/reservations/waitlist', { method: 'POST', body: { name: name.trim(), phone: phone.trim(), guests: g, ...(estimated === null ? {} : { estimatedMinutes: estimated }) } });
      onSaved(`${created.name} · party of ${created.guests}${created.estimatedWaitMinutes !== null ? ` · quoted ~${created.estimatedWaitMinutes} min` : ''}.`);
    } catch (error) { toast('Could not add to waitlist', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="Add walk-in to waitlist" size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Plus className="h-4 w-4" />} onClick={() => void save()}>Add to waitlist</Button></div>}
    >
      <div className="space-y-4">
        {branchName && <p className="rounded-2xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">Queueing at <span className="font-bold text-ink-700 dark:text-ink-200">{branchName}</span></p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Guest name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ananya Rao" maxLength={120} autoFocus /></Field>
          <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+9198…" inputMode="tel" maxLength={20} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Party size"><Input type="number" min={1} max={100} step={1} inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value)} /></Field>
          <Field label="Quoted wait (min, optional)" hint="Leave blank to auto-quote from the queue ahead."><Input type="number" min={0} max={600} step={5} inputMode="numeric" value={estimate} onChange={(e) => setEstimate(e.target.value)} placeholder="Auto" /></Field>
        </div>
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Guests added to the waitlist appear in queue order. Use <strong>Notify</strong> to send a table-ready message when their table is free — it goes out on WhatsApp and in-app.</p>
      </div>
    </Modal>
  );
}

function WaitlistEditModal({ entry, onClose, onSaved }: { entry: WaitlistEntry; onClose: () => void; onSaved: (message: string) => void }) {
  const { toast } = useToast();
  const [guests, setGuests] = useState(String(entry.guests));
  const [estimate, setEstimate] = useState(entry.estimatedMinutes === null ? '' : String(entry.estimatedMinutes));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const g = Number(guests);
    if (!Number.isFinite(g) || !Number.isInteger(g) || g < 1 || g > 100) { toast('Invalid party size', 'Guests must be a whole number between 1 and 100.', 'error'); return; }
    let estimated: number | null = null;
    if (estimate.trim() !== '') {
      const e = Number(estimate);
      if (!Number.isFinite(e) || !Number.isInteger(e) || e < 0 || e > 600) { toast('Invalid estimate', 'Enter a wait estimate between 0 and 600 minutes, or leave it blank.', 'error'); return; }
      estimated = e;
    }
    setSaving(true);
    try {
      await api(`/api/reservations/waitlist/${entry.id}`, { method: 'PATCH', body: { guests: g, estimatedMinutes: estimated } });
      onSaved(`${entry.name} · party of ${g}${estimated !== null ? ` · quoted ~${estimated} min` : ''}.`);
    } catch (error) { toast('Could not update waitlist entry', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Edit ${entry.name}`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>Save changes</Button></div>}
    >
      <div className="space-y-4">
        <p className="rounded-2xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">Already waited <span className="font-bold text-ink-700 dark:text-ink-200">{waitLabel(entry.waitingMinutes)}</span> · quoted <span className="font-bold text-ink-700 dark:text-ink-200">{waitLabel(entry.estimatedMinutes)}</span></p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Party size"><Input type="number" min={1} max={100} step={1} inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value)} autoFocus /></Field>
          <Field label="Quoted wait (min)" hint="Leave blank to clear the quote."><Input type="number" min={0} max={600} step={5} inputMode="numeric" value={estimate} onChange={(e) => setEstimate(e.target.value)} placeholder="e.g. 25" /></Field>
        </div>
      </div>
    </Modal>
  );
}
