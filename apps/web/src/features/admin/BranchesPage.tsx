import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2, Check, Edit3, IndianRupee, MapPin, Phone, Plus, Power, RefreshCw, Store, Table2, TrendingUp, Users,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Select, Skeleton, StatCard, Toggle, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, money } from '../../lib/format';

interface Branch {
  id: string; code: string; name: string; address: { line1?: string; city?: string; state?: string; pincode?: string } | null;
  phone: string | null; tax_configuration: { taxBps?: number; serviceChargeBps?: number; roundOff?: boolean } | null;
  is_active: boolean; timezone: string | null; today_orders: number; today_sales: number; table_count: number;
}

interface Draft {
  id?: string; code: string; name: string; line1: string; city: string; state: string; pincode: string;
  phone: string; timezone: string; taxPercent: string; servicePercent: string; roundOff: boolean; isActive: boolean;
}

const emptyDraft = (): Draft => ({ code: '', name: '', line1: '', city: '', state: '', pincode: '', phone: '', timezone: 'Asia/Kolkata', taxPercent: '5', servicePercent: '0', roundOff: true, isActive: true });
const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney'];

export default function BranchesPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { hasPerm, setBranch, activeBranchId } = useAuth();
  const canManage = hasPerm('branch.manage');
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [saving, setSaving] = useState(false);

  const branches = useQuery<Branch[]>({
    queryKey: ['admin-branches'],
    queryFn: () => api('/api/restaurant/branches'),
  });
  const list = branches.data ?? [];
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin-branches'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
  };

  const openNew = () => { setDraft(emptyDraft()); setModalOpen(true); };
  const openEdit = (b: Branch) => {
    const tax = b.tax_configuration ?? {};
    setDraft({
      id: b.id, code: b.code, name: b.name, line1: b.address?.line1 ?? '', city: b.address?.city ?? '', state: b.address?.state ?? '', pincode: b.address?.pincode ?? '',
      phone: b.phone ?? '', timezone: b.timezone ?? 'Asia/Kolkata', taxPercent: String((tax.taxBps ?? 500) / 100), servicePercent: String((tax.serviceChargeBps ?? 0) / 100), roundOff: tax.roundOff !== false, isActive: b.is_active,
    });
    setModalOpen(true);
  };

  const save = async () => {
    const code = draft.code.trim().toUpperCase();
    const name = draft.name.trim();
    if (!draft.id && !/^[A-Z0-9]{2,12}$/.test(code)) { toast('Invalid outlet code', 'Use 2–12 uppercase letters or numbers, e.g. MAIN or HARB.', 'error'); return; }
    if (name.length < 2) { toast('Outlet name is required', 'Give this location a clear name.', 'error'); return; }
    const taxBps = Math.round((Number(draft.taxPercent) || 0) * 100);
    const serviceChargeBps = Math.round((Number(draft.servicePercent) || 0) * 100);
    if (taxBps < 0 || taxBps > 5000) { toast('Invalid tax rate', 'Tax must be between 0% and 50%.', 'error'); return; }
    if (serviceChargeBps < 0 || serviceChargeBps > 2000) { toast('Invalid service charge', 'Service charge must be between 0% and 20%.', 'error'); return; }
    const address = Object.fromEntries(Object.entries({ line1: draft.line1.trim(), city: draft.city.trim(), state: draft.state.trim(), pincode: draft.pincode.trim() }).filter(([, v]) => v));
    const taxConfiguration = { taxBps, serviceChargeBps, roundOff: draft.roundOff };
    setSaving(true);
    try {
      if (draft.id) {
        await api(`/api/restaurant/branches/${draft.id}`, { method: 'PATCH', body: { name, address, phone: draft.phone.trim() || null, taxConfiguration, timezone: draft.timezone, isActive: draft.isActive } });
        toast('Outlet updated', `${name} saved.`);
      } else {
        await api('/api/restaurant/branches', { method: 'POST', body: { code, name, address, phone: draft.phone.trim() || undefined, taxConfiguration } });
        toast('Outlet added', `${name} is live. Add tables and staff to get started.`);
      }
      setModalOpen(false); invalidate();
      if (!draft.id) void queryClient.invalidateQueries({ queryKey: ['me'] });
    } catch (error) { toast('Could not save outlet', error instanceof Error ? error.message : 'A branch with this code may already exist.', 'error'); }
    finally { setSaving(false); }
  };

  const toggleActive = async (b: Branch) => {
    if (b.is_active && !window.confirm(`Deactivate ${b.name}? Guests will no longer be able to order from this outlet.`)) return;
    try {
      if (b.is_active) await api(`/api/restaurant/branches/${b.id}`, { method: 'DELETE' });
      else await api(`/api/restaurant/branches/${b.id}`, { method: 'PATCH', body: { isActive: true } });
      toast(b.is_active ? 'Outlet deactivated' : 'Outlet reactivated', b.name);
      invalidate();
    } catch (error) { toast('Could not update outlet', error instanceof Error ? error.message : 'Try again.', 'error'); }
  };

  const totalSales = list.reduce((sum, b) => sum + Number(b.today_sales ?? 0), 0);
  const totalOrders = list.reduce((sum, b) => sum + Number(b.today_orders ?? 0), 0);
  const totalTables = list.reduce((sum, b) => sum + Number(b.table_count ?? 0), 0);

  return (
    <>
      <PageHeader title="Outlets" subtitle="Manage every location, taxes, service charge and contact details — each with its own menu, tables, staff and stock."
        actions={canManage ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add outlet</Button> : undefined} />

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active outlets" value={list.filter((b) => b.is_active).length} icon={<Store className="h-5 w-5" />} tone="ember" delta={`${list.length} total`} />
        <StatCard label="Sales today" value={money(totalSales)} icon={<IndianRupee className="h-5 w-5" />} tone="mint" delta="Across all outlets" />
        <StatCard label="Orders today" value={totalOrders} icon={<TrendingUp className="h-5 w-5" />} tone="sky" delta="All channels" />
        <StatCard label="Dining tables" value={totalTables} icon={<Table2 className="h-5 w-5" />} tone="rose" delta="Across all outlets" />
      </div>

      {branches.isPending ? (
        <div className="grid gap-4 lg:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-64 w-full" />)}</div>
      ) : branches.isError ? (
        <Card><EmptyState icon={<Building2 className="h-5 w-5" />} title="Could not load outlets" description={(branches.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void branches.refetch()}>Retry</Button>} /></Card>
      ) : list.length === 0 ? (
        <Card><EmptyState icon={<Store className="h-5 w-5" />} title="No outlets yet" description="Add your first outlet to start configuring tables, menu and staff." action={canManage ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add outlet</Button> : undefined} /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.map((b) => {
            const tax = b.tax_configuration ?? {};
            const address = [b.address?.line1, b.address?.city, b.address?.state, b.address?.pincode].filter(Boolean).join(', ');
            const isCurrent = b.id === activeBranchId;
            return (
              <Card key={b.id} className={cx('flex flex-col p-5', !b.is_active && 'opacity-65')}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-ember-500 to-ember-700 font-display text-xl font-black text-white">{b.name.slice(0, 1)}</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-xl font-extrabold leading-tight text-ink-900 dark:text-white">{b.name}</h3>
                        <Badge tone="neutral">{b.code}</Badge>
                        {isCurrent && <Badge tone="ember">Viewing</Badge>}
                      </div>
                      <div className="mt-1 space-y-0.5 text-xs font-medium text-ink-500">
                        {address ? <p className="flex items-start gap-1.5"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />{address}</p> : <p className="text-ink-400">No address added yet</p>}
                        <p className="flex items-center gap-1.5"><Phone className="h-3.5 w-3.5" />{b.phone || 'No phone number'}{b.timezone ? ` · ${b.timezone}` : ''}</p>
                      </div>
                    </div>
                  </div>
                  <Badge tone={b.is_active ? 'success' : 'neutral'}>{b.is_active ? 'Active' : 'Inactive'}</Badge>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Today sales</p><p className="tabular mt-0.5 font-display text-lg font-extrabold">{money(Number(b.today_sales ?? 0))}</p></div>
                  <div className="rounded-xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Orders today</p><p className="tabular mt-0.5 font-display text-lg font-extrabold">{b.today_orders ?? 0}</p></div>
                  <div className="rounded-xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Tables</p><p className="tabular mt-0.5 font-display text-lg font-extrabold">{b.table_count ?? 0}</p></div>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] font-bold text-ink-500">
                  <span className="rounded-full bg-ink-100 px-2.5 py-1 dark:bg-ink-800">GST {((tax.taxBps ?? 500) / 100).toFixed(2).replace(/\.00$/, '')}%</span>
                  <span className="rounded-full bg-ink-100 px-2.5 py-1 dark:bg-ink-800">Service charge {((tax.serviceChargeBps ?? 0) / 100).toFixed(2).replace(/\.00$/, '')}%</span>
                  <span className="rounded-full bg-ink-100 px-2.5 py-1 dark:bg-ink-800">Bill rounding {tax.roundOff === false ? 'off' : 'on'}</span>
                </div>

                <div className="mt-auto flex flex-wrap gap-2 pt-4">
                  {canManage && <Button size="sm" variant="outline" icon={<Edit3 className="h-3.5 w-3.5" />} onClick={() => openEdit(b)}>Edit outlet</Button>}
                  {b.is_active && !isCurrent && <Button size="sm" variant="outline" icon={<Check className="h-3.5 w-3.5" />} onClick={() => { setBranch(b.id); toast('Switched outlet', `Now viewing ${b.name}.`); }}>Switch to outlet</Button>}
                  {canManage && <Button size="sm" variant="ghost" className={b.is_active ? 'text-rose-600 dark:text-rose-300' : 'text-mint-700 dark:text-mint-300'} icon={<Power className="h-3.5 w-3.5" />} onClick={() => void toggleActive(b)}>{b.is_active ? 'Deactivate' : 'Reactivate'}</Button>}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={draft.id ? `Edit ${draft.name}` : 'Add a new outlet'} size="lg"
        footer={<><Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button><Button loading={saving} icon={<Store className="h-4 w-4" />} onClick={() => void save()}>{draft.id ? 'Save outlet' : 'Create outlet'}</Button></>}>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[140px_1fr]">
            <Field label="Outlet code" hint="Short unique code."><Input value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} disabled={Boolean(draft.id)} className="font-mono font-bold uppercase" maxLength={12} placeholder="e.g. HARB" /></Field>
            <Field label="Outlet name"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={100} placeholder="e.g. Bandra West" /></Field>
          </div>
          <Field label="Street address"><Input value={draft.line1} onChange={(e) => setDraft({ ...draft, line1: e.target.value })} placeholder="Shop / building, street" /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="City"><Input value={draft.city} onChange={(e) => setDraft({ ...draft, city: e.target.value })} /></Field>
            <Field label="State"><Input value={draft.state} onChange={(e) => setDraft({ ...draft, state: e.target.value })} /></Field>
            <Field label="PIN code"><Input value={draft.pincode} onChange={(e) => setDraft({ ...draft, pincode: e.target.value })} maxLength={10} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Phone"><Input value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} type="tel" placeholder="+91…" /></Field>
            <Field label="Timezone">
              <Select value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}>{TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}</Select>
            </Field>
          </div>

          <div className="rounded-2xl border border-ink-200/70 p-4 dark:border-ink-800">
            <p className="font-display text-sm font-extrabold">Taxes &amp; charges</p>
            <p className="text-xs text-ink-400">Applied to every new order at this outlet. Existing orders keep their original totals.</p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Field label="GST rate (%)" hint="Typical restaurant GST is 5%."><Input type="number" min={0} max={50} step="0.01" value={draft.taxPercent} onChange={(e) => setDraft({ ...draft, taxPercent: e.target.value })} /></Field>
              <Field label="Service charge (%)" hint="Optional. Set 0 to disable."><Input type="number" min={0} max={20} step="0.01" value={draft.servicePercent} onChange={(e) => setDraft({ ...draft, servicePercent: e.target.value })} /></Field>
            </div>
            <div className="mt-3"><Toggle checked={draft.roundOff} onChange={(v) => setDraft({ ...draft, roundOff: v })} label="Round off bill total to the nearest rupee" description="Standard for cash-friendly billing." /></div>
          </div>

          {draft.id && <Toggle checked={draft.isActive} onChange={(v) => setDraft({ ...draft, isActive: v })} label="Outlet is active" description="Inactive outlets stop accepting QR, kiosk and online orders." />}
        </div>
      </Modal>
    </>
  );
}
