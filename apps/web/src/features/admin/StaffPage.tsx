import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BadgeCheck, Briefcase, Clock3, Copy, IndianRupee, KeyRound, Mail, Phone, Plus, RefreshCw,
  Search, ShieldCheck, Timer, UserCog, Users,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, EmptyState, Field, Input, Modal, Select, Skeleton, StatCard, Table, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, relativeTime } from '../../lib/format';

interface StaffRow {
  id: string; employee_code: string; designation: string | null; status: string; branch_id: string | null;
  joined_at: string; user_id: string; name: string; email: string | null; phone: string | null; roles: string[];
}
interface ShiftRow {
  id: string; employeeCode: string | null; designation: string | null; staffName: string; staffEmail: string | null;
  startedAt: string; endedAt: string | null; active: boolean; hours: number; salesTotal: number; orderCount: number; salesPerHour: number;
}
interface CashierRow { userId: string; name: string; email: string | null; orders: number; sales: number; discounts: number; avgOrderValue: number; cancelledOrders: number; refunds: number }

const ROLE_LABELS: Record<string, string> = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier', waiter: 'Captain / Waiter', chef: 'Chef', inventory: 'Inventory manager', super_admin: 'Super admin' };
const ROLE_DESCRIPTIONS: Record<string, string> = {
  owner: 'Full access to everything including reports, staff, settings and AI insights.',
  manager: 'Runs day-to-day operations: menu, tables, staff, inventory, CRM, reports and refunds.',
  cashier: 'POS billing, payments, invoices and order management.',
  waiter: 'Captain app, guest requests, tables and taking orders.',
  chef: 'Kitchen display, dish availability and kitchen analytics.',
  inventory: 'Stock levels, recipes, purchase orders and suppliers.',
};
const STATUS_TONE: Record<string, 'success' | 'warning' | 'neutral'> = { active: 'success', on_leave: 'warning', inactive: 'neutral' };

function randomPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint32Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 10; i += 1) out += chars[bytes[i]! % chars.length];
  return `${out.slice(0, 5)}@${out.slice(5)}1`;
}

export default function StaffPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { hasPerm, branches, activeBranchId, user } = useAuth();
  const canManage = hasPerm('staff.manage');
  const [tab, setTab] = useState<'team' | 'shifts' | 'performance'>('team');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<StaffRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [createdLogin, setCreatedLogin] = useState<{ name: string; email: string; password: string } | null>(null);
  const [draft, setDraft] = useState({ name: '', email: '', phone: '', password: '', role: 'waiter', branchId: '', designation: '', status: 'active' });

  const staff = useQuery<StaffRow[]>({
    queryKey: ['admin-staff'],
    queryFn: () => api('/api/restaurant/staff'),
  });
  const shifts = useQuery<ShiftRow[]>({
    queryKey: ['admin-shifts', activeBranchId],
    enabled: Boolean(activeBranchId) && tab === 'shifts',
    queryFn: () => api('/api/reports/shifts?from=' + new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10)),
  });
  const performance = useQuery<CashierRow[]>({
    queryKey: ['admin-cashier-performance', activeBranchId],
    enabled: Boolean(activeBranchId) && tab === 'performance',
    queryFn: () => api('/api/reports/cashier-performance?from=' + new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)),
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['admin-staff'] });
  const list = staff.data ?? [];
  const branchName = (id: string | null) => (id ? branches.find((b) => b.id === id)?.name ?? 'Other outlet' : 'All outlets');
  const filtered = useMemo(() => list.filter((m) =>
    (roleFilter === 'all' || m.roles.includes(roleFilter)) &&
    (statusFilter === 'all' || m.status === statusFilter) &&
    (!search.trim() || [m.name, m.email ?? '', m.phone ?? '', m.employee_code].some((v) => v.toLowerCase().includes(search.trim().toLowerCase()))),
  ), [list, roleFilter, statusFilter, search]);

  const openNew = () => {
    setEditTarget(null);
    setDraft({ name: '', email: '', phone: '', password: randomPassword(), role: 'waiter', branchId: activeBranchId ?? branches[0]?.id ?? '', designation: '', status: 'active' });
    setModalOpen(true);
  };
  const openEdit = (m: StaffRow) => {
    setEditTarget(m);
    setDraft({ name: m.name, email: m.email ?? '', phone: m.phone ?? '', password: '', role: m.roles[0] ?? 'waiter', branchId: m.branch_id ?? '', designation: m.designation ?? '', status: m.status });
    setModalOpen(true);
  };

  const createStaff = async () => {
    if (draft.name.trim().length < 2) { toast('Name is required', 'Enter the team member’s full name.', 'error'); return; }
    if (!/^\S+@\S+\.\S+$/.test(draft.email.trim())) { toast('Valid email required', 'They will use this to sign in.', 'error'); return; }
    if (draft.phone.replace(/\D/g, '').length < 10) { toast('Valid phone required', 'Enter a 10-digit or international number.', 'error'); return; }
    if (draft.password.length < 8) { toast('Password too short', 'Use at least 8 characters.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/restaurant/staff', {
        method: 'POST',
        body: {
          name: draft.name.trim(), email: draft.email.trim().toLowerCase(), phone: draft.phone.trim(), password: draft.password,
          role: draft.role, branchId: draft.branchId || null, designation: draft.designation.trim() || ROLE_LABELS[draft.role],
        },
      });
      setModalOpen(false);
      setCreatedLogin({ name: draft.name.trim(), email: draft.email.trim().toLowerCase(), password: draft.password });
      invalidate();
    } catch (error) { toast('Could not add team member', error instanceof Error ? error.message : 'This email or phone may already be registered.', 'error'); }
    finally { setSaving(false); }
  };

  const updateStaff = async () => {
    if (!editTarget) return;
    setSaving(true);
    try {
      await api(`/api/restaurant/staff/${editTarget.id}`, { method: 'PATCH', body: { status: draft.status, designation: draft.designation.trim() || undefined, branchId: draft.branchId || null } });
      toast('Team member updated', editTarget.name);
      setModalOpen(false); invalidate();
    } catch (error) { toast('Could not update team member', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSaving(false); }
  };

  const copyLogin = async () => {
    if (!createdLogin) return;
    try {
      await navigator.clipboard.writeText(`RestroOS login\nURL: ${window.location.origin}/login\nEmail: ${createdLogin.email}\nPassword: ${createdLogin.password}`);
      toast('Login details copied', 'Share them securely with your team member.');
    } catch { toast('Copy failed', 'Select and copy the details manually.', 'info'); }
  };

  const activeCount = list.filter((m) => m.status === 'active').length;
  const rolesPresent = new Set(list.flatMap((m) => m.roles)).size;

  return (
    <>
      <PageHeader title="Staff & shifts" subtitle="Your team, their roles and what they sold — add captains, chefs and cashiers in seconds."
        actions={<div className="flex gap-2">
          <Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', staff.isFetching && 'animate-spin')} />} onClick={() => { void staff.refetch(); if (tab === 'shifts') void shifts.refetch(); if (tab === 'performance') void performance.refetch(); }}>Refresh</Button>
          {canManage && <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add team member</Button>}
        </div>} />

      <div className="mb-4 grid grid-cols-3 gap-3">
        <Card className="flex items-center gap-3 py-3.5"><span className="grid h-10 w-10 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Users className="h-5 w-5" /></span><div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Team members</p><p className="tabular font-display text-2xl font-extrabold">{list.length}</p></div></Card>
        <Card className="flex items-center gap-3 py-3.5"><span className="grid h-10 w-10 place-items-center rounded-xl bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300"><BadgeCheck className="h-5 w-5" /></span><div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Active now</p><p className="tabular font-display text-2xl font-extrabold">{activeCount}</p></div></Card>
        <Card className="flex items-center gap-3 py-3.5"><span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><ShieldCheck className="h-5 w-5" /></span><div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Roles in use</p><p className="tabular font-display text-2xl font-extrabold">{rolesPresent}</p></div></Card>
      </div>

      <div className="mb-4 grid grid-cols-3 gap-1.5 rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {[{ id: 'team', label: 'Team', icon: <Users className="h-4 w-4" /> }, { id: 'shifts', label: 'Shifts & attendance', icon: <Clock3 className="h-4 w-4" /> }, { id: 'performance', label: 'Sales performance', icon: <IndianRupee className="h-4 w-4" /> }].map((t) => (
          <button key={t.id} onClick={() => setTab(t.id as typeof tab)} className={cx('flex items-center justify-center gap-2 rounded-xl px-2 py-2.5 text-xs font-bold transition sm:text-sm', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>{t.icon}<span className="truncate">{t.label}</span></button>
        ))}
      </div>

      {/* --------------------------------- team -------------------------------- */}
      {tab === 'team' && (
        <>
          <Card className="mb-4">
            <div className="flex flex-col gap-3 lg:flex-row">
              <div className="relative flex-1"><Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" /><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email, phone or employee code…" className="pl-10" /></div>
              <div className="flex gap-2">
                <Select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="min-w-[140px]">
                  <option value="all">All roles</option>
                  {Object.entries(ROLE_LABELS).filter(([k]) => k !== 'super_admin').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="min-w-[130px]">
                  <option value="all">Any status</option><option value="active">Active</option><option value="on_leave">On leave</option><option value="inactive">Inactive</option>
                </Select>
              </div>
            </div>
          </Card>
          <Card className="p-0 sm:p-0">
            {staff.isPending ? <div className="space-y-2 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
              : staff.isError ? <div className="p-5"><EmptyState icon={<Users className="h-5 w-5" />} title="Could not load team" description={(staff.error as Error)?.message ?? 'You may not have permission to view staff.'} action={<Button onClick={() => void staff.refetch()}>Retry</Button>} /></div>
                : filtered.length === 0 ? <div className="p-5"><EmptyState icon={<Users className="h-5 w-5" />} title={list.length === 0 ? 'No team members yet' : 'No one matches these filters'} description={list.length === 0 ? 'Add your first team member to get them working on RestroOS.' : 'Try another search or clear the filters.'} action={canManage && list.length === 0 ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add team member</Button> : undefined} /></div>
                  : (
                    <Table headers={['Team member', 'Role', 'Outlet', 'Contact', 'Status', 'Joined', '']}>
                      {filtered.map((m) => (
                        <tr key={m.id}>
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-3">
                              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-ember-100 to-amber-100 font-display text-sm font-black text-ember-700 dark:from-ember-900/50 dark:to-ink-800 dark:text-ember-300">{m.name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()}</span>
                              <div><p className="text-sm font-bold text-ink-900 dark:text-white">{m.name}{m.user_id === user?.id && <Badge tone="ember" className="ml-2">You</Badge>}</p><p className="text-[11px] font-semibold text-ink-400">{m.employee_code}{m.designation ? ` · ${m.designation}` : ''}</p></div>
                            </div>
                          </td>
                          <td className="px-3 py-3"><div className="flex flex-wrap gap-1">{m.roles.length ? m.roles.map((r) => <Badge key={r} tone={r === 'owner' ? 'ember' : r === 'manager' ? 'info' : 'neutral'}>{ROLE_LABELS[r] ?? r}</Badge>) : <Badge tone="neutral">No role</Badge>}</div></td>
                          <td className="px-3 py-3 text-sm text-ink-600 dark:text-ink-300">{branchName(m.branch_id)}</td>
                          <td className="px-3 py-3 text-xs text-ink-500"><p className="flex items-center gap-1.5"><Mail className="h-3 w-3" />{m.email || '—'}</p><p className="mt-0.5 flex items-center gap-1.5"><Phone className="h-3 w-3" />{m.phone || '—'}</p></td>
                          <td className="px-3 py-3"><Badge tone={STATUS_TONE[m.status] ?? 'neutral'}>{m.status.replace('_', ' ')}</Badge></td>
                          <td className="px-3 py-3 text-xs text-ink-500">{relativeTime(m.joined_at)}</td>
                          <td className="px-3 py-3 text-right">{canManage && <Button size="sm" variant="outline" icon={<UserCog className="h-3.5 w-3.5" />} onClick={() => openEdit(m)}>Manage</Button>}</td>
                        </tr>
                      ))}
                    </Table>
                  )}
          </Card>
        </>
      )}

      {/* -------------------------------- shifts ------------------------------- */}
      {tab === 'shifts' && (
        <Card className="p-0 sm:p-0">
          <div className="flex items-center justify-between gap-2 p-5 pb-3">
            <div><p className="font-display text-base font-extrabold">Shifts &amp; attendance · last 14 days</p><p className="text-xs text-ink-400">Staff check in and out from the Captain app. Sales are linked to their orders.</p></div>
            <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', shifts.isFetching && 'animate-spin')} />} onClick={() => void shifts.refetch()}>Refresh</Button>
          </div>
          {shifts.isPending ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            : shifts.isError ? <div className="p-5"><EmptyState icon={<Clock3 className="h-5 w-5" />} title="Could not load shifts" description={(shifts.error as Error)?.message ?? 'Please try again.'} /></div>
              : (shifts.data ?? []).length === 0 ? <div className="p-5"><EmptyState icon={<Clock3 className="h-5 w-5" />} title="No shifts recorded yet" description="When staff check in from the Captain app, their shifts and sales appear here." /></div>
                : (
                  <Table headers={['Team member', 'Started', 'Ended', 'Hours', 'Orders', 'Sales', 'Sales / hour']}>
                    {(shifts.data ?? []).map((s) => (
                      <tr key={s.id}>
                        <td className="px-3 py-3"><p className="text-sm font-bold text-ink-900 dark:text-white">{s.staffName}{s.active && <Badge tone="success" className="ml-2">On shift</Badge>}</p><p className="text-[11px] text-ink-400">{s.employeeCode ?? '—'}{s.designation ? ` · ${s.designation}` : ''}</p></td>
                        <td className="px-3 py-3 text-xs text-ink-500">{dateTime(s.startedAt)}</td>
                        <td className="px-3 py-3 text-xs text-ink-500">{s.endedAt ? dateTime(s.endedAt) : <span className="font-bold text-mint-600">In progress</span>}</td>
                        <td className="tabular px-3 py-3 text-sm">{Number(s.hours).toFixed(1)} h</td>
                        <td className="tabular px-3 py-3 text-sm">{s.orderCount}</td>
                        <td className="tabular px-3 py-3 text-sm font-extrabold">{money(s.salesTotal)}</td>
                        <td className="tabular px-3 py-3 text-sm text-ink-500">{money(s.salesPerHour)}</td>
                      </tr>
                    ))}
                  </Table>
                )}
        </Card>
      )}

      {/* ----------------------------- performance ----------------------------- */}
      {tab === 'performance' && (
        <Card className="p-0 sm:p-0">
          <div className="flex items-center justify-between gap-2 p-5 pb-3">
            <div><p className="font-display text-base font-extrabold">Sales performance · last 30 days</p><p className="text-xs text-ink-400">Orders, discounts, cancellations and refunds handled by each team member at this outlet.</p></div>
            <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', performance.isFetching && 'animate-spin')} />} onClick={() => void performance.refetch()}>Refresh</Button>
          </div>
          {performance.isPending ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            : performance.isError ? <div className="p-5"><EmptyState icon={<IndianRupee className="h-5 w-5" />} title="Could not load performance" description={(performance.error as Error)?.message ?? 'Please try again.'} /></div>
              : (performance.data ?? []).length === 0 ? <div className="p-5"><EmptyState icon={<IndianRupee className="h-5 w-5" />} title="No sales in the last 30 days" description="Performance appears here once orders are billed by your team." /></div>
                : (
                  <Table headers={['Team member', 'Orders', 'Sales', 'Avg order', 'Discounts given', 'Cancelled', 'Refunds']}>
                    {(performance.data ?? []).map((p) => (
                      <tr key={p.userId}>
                        <td className="px-3 py-3"><p className="text-sm font-bold text-ink-900 dark:text-white">{p.name}</p><p className="text-[11px] text-ink-400">{p.email ?? '—'}</p></td>
                        <td className="tabular px-3 py-3 text-sm">{p.orders}</td>
                        <td className="tabular px-3 py-3 text-sm font-extrabold">{money(p.sales)}</td>
                        <td className="tabular px-3 py-3 text-sm text-ink-500">{money(p.avgOrderValue)}</td>
                        <td className="tabular px-3 py-3 text-sm text-amber-600 dark:text-amber-300">{money(p.discounts)}</td>
                        <td className="tabular px-3 py-3 text-sm">{p.cancelledOrders}</td>
                        <td className="tabular px-3 py-3 text-sm text-rose-600 dark:text-rose-300">{money(p.refunds)}</td>
                      </tr>
                    ))}
                  </Table>
                )}
        </Card>
      )}

      {/* ------------------------------ staff modal ----------------------------- */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editTarget ? `Manage ${editTarget.name}` : 'Add a team member'} size="lg"
        footer={<><Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>{editTarget
          ? <Button loading={saving} onClick={() => void updateStaff()}>Save changes</Button>
          : <Button loading={saving} icon={<Plus className="h-4 w-4" />} onClick={() => void createStaff()}>Create account</Button>}</>}>
        {editTarget ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-ember-100 font-display text-lg font-black text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{editTarget.name.slice(0, 1).toUpperCase()}</span>
              <div><p className="font-display text-lg font-extrabold">{editTarget.name}</p><p className="text-xs font-semibold text-ink-400">{editTarget.employee_code} · {editTarget.email} · {editTarget.phone ?? 'No phone'}</p></div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Employment status">
                <Select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
                  <option value="active">Active</option><option value="on_leave">On leave</option><option value="inactive">Inactive (cannot sign in)</option>
                </Select>
              </Field>
              <Field label="Primary outlet">
                <Select value={draft.branchId} onChange={(e) => setDraft({ ...draft, branchId: e.target.value })}>
                  <option value="">All outlets</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Designation"><Input value={draft.designation} onChange={(e) => setDraft({ ...draft, designation: e.target.value })} placeholder="e.g. Senior Captain" maxLength={60} /></Field>
            <div className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">
              <p className="font-bold text-ink-600 dark:text-ink-300">Role: {editTarget.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ') || 'None'}</p>
              <p className="mt-0.5">Roles control what a person can see and do. To change someone’s role, create a new account with the right role and deactivate this one.</p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Rohan Mehta" autoComplete="off" /></Field>
              <Field label="Work email"><Input type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} placeholder="rohan@restaurant.com" autoComplete="off" /></Field>
              <Field label="Phone"><Input type="tel" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} placeholder="+9198…" autoComplete="off" /></Field>
              <Field label="Designation (optional)"><Input value={draft.designation} onChange={(e) => setDraft({ ...draft, designation: e.target.value })} placeholder="e.g. Senior Captain" maxLength={60} /></Field>
            </div>
            <Field label="Role">
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.keys(ROLE_DESCRIPTIONS).map((role) => (
                  <button key={role} type="button" onClick={() => setDraft({ ...draft, role })} className={cx('rounded-xl border-2 p-3 text-left transition', draft.role === role ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                    <p className="flex items-center gap-2 text-sm font-extrabold"><Briefcase className="h-3.5 w-3.5 text-ember-500" />{ROLE_LABELS[role]}</p>
                    <p className="mt-1 text-[11px] leading-snug text-ink-500">{ROLE_DESCRIPTIONS[role]}</p>
                  </button>
                ))}
              </div>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Primary outlet">
                <Select value={draft.branchId} onChange={(e) => setDraft({ ...draft, branchId: e.target.value })}>
                  <option value="">All outlets</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
              <Field label="Temporary password" hint="Share securely — they can change it later from Settings.">
                <div className="flex gap-2">
                  <Input value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} className="font-mono" minLength={8} />
                  <Button type="button" variant="outline" icon={<KeyRound className="h-4 w-4" />} onClick={() => setDraft({ ...draft, password: randomPassword() })}>New</Button>
                </div>
              </Field>
            </div>
            <p className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">They sign in at <span className="font-mono text-ink-700 dark:text-ink-200">{window.location.origin}/login</span> with this email and password. Each role sees its own tailored workspace.</p>
          </div>
        )}
      </Modal>

      {/* --------------------------- created login modal ------------------------- */}
      <Modal open={Boolean(createdLogin)} onClose={() => setCreatedLogin(null)} title="Team member added!" size="md"
        footer={<><Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => void copyLogin()}>Copy login details</Button><Button onClick={() => setCreatedLogin(null)}>Done</Button></>}>
        {createdLogin && (
          <div className="space-y-4 text-center">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300"><BadgeCheck className="h-7 w-7" /></span>
            <p className="text-sm text-ink-500"><strong className="text-ink-800 dark:text-ink-100">{createdLogin.name}</strong> can now sign in. For security, this password is shown only once.</p>
            <div className="space-y-2 rounded-2xl bg-ink-50 p-4 text-left text-sm dark:bg-ink-950">
              <div className="flex justify-between gap-2"><span className="text-ink-400">Login URL</span><span className="select-all font-mono text-xs text-ink-700 dark:text-ink-200">{window.location.origin}/login</span></div>
              <div className="flex justify-between gap-2"><span className="text-ink-400">Email</span><span className="select-all font-mono text-xs font-bold text-ink-800 dark:text-ink-100">{createdLogin.email}</span></div>
              <div className="flex justify-between gap-2"><span className="text-ink-400">Password</span><span className="select-all font-mono text-xs font-bold text-ember-600 dark:text-ember-300">{createdLogin.password}</span></div>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
