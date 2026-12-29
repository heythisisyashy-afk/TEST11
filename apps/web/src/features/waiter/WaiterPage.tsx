import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrderView } from '@restro/shared';
import {
  ArrowLeftRight, BellRing, CalendarClock, Check, ChevronRight, Clock3, Combine, Eraser, IndianRupee,
  Layers, LogIn, LogOut, Merge, Play, RefreshCw, Split, Timer, TrendingUp, UserRound, UtensilsCrossed, Users, Wallet,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, Input, Select, Skeleton, StatusPill, Table, Textarea, useToast } from '../../components/ui';
import { api, tokens } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, money, relativeTime, statusLabel } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface FloorOrder { id: string; orderNo: string; status: string; total: number }
interface FloorTable {
  id: string; code: string; label: string | null; seats: number; section: string | null; status: string;
  active_orders: number; order_total: number; orders: FloorOrder[]; guests: string[];
}
interface SplitRow { id: string; split_no: number; amount: number; status: string }
interface SplitResult { orderId: string; source: string; splits: SplitRow[] }
interface WaiterSales { rangeDays: number; waiters: { user_id: string; waiter_name: string; orders: number; sales_minor: number }[] }
interface ShopTable { id: string; code: string; label: string | null; seats: number; section: string | null; status: string }

const STATUS_META: Record<string, { label: string; ring: string; bg: string; text: string; dot: string }> = {
  available: { label: 'Available', ring: 'border-mint-300 dark:border-mint-800', bg: 'bg-mint-50 dark:bg-mint-950/30', text: 'text-mint-700 dark:text-mint-300', dot: 'bg-mint-500' },
  occupied: { label: 'Occupied', ring: 'border-ember-400 dark:border-ember-700', bg: 'bg-ember-50 dark:bg-ember-950/30', text: 'text-ember-700 dark:text-ember-300', dot: 'bg-ember-500' },
  reserved: { label: 'Reserved', ring: 'border-sky-300 dark:border-sky-800', bg: 'bg-sky-50 dark:bg-sky-950/30', text: 'text-sky-700 dark:text-sky-300', dot: 'bg-sky-500' },
  cleaning: { label: 'Needs cleaning', ring: 'border-amber-300 dark:border-amber-800', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-300', dot: 'bg-amber-500' },
  disabled: { label: 'Disabled', ring: 'border-ink-300 dark:border-ink-700', bg: 'bg-ink-100 dark:bg-ink-800', text: 'text-ink-500', dot: 'bg-ink-400' },
};
const statusMeta = (status: string) => STATUS_META[status] ?? STATUS_META.available!;

export default function WaiterPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId, user, hasPerm } = useAuth();
  const canManageTables = hasPerm('table.manage');
  const [section, setSection] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selected, setSelected] = useState<FloorTable | null>(null);
  const [tab, setTab] = useState<'service' | 'transfer' | 'merge' | 'split'>('service');
  const [busy, setBusy] = useState<string | null>(null);
  const [targetTableId, setTargetTableId] = useState('');
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [primaryId, setPrimaryId] = useState('');
  const [splitParts, setSplitParts] = useState(2);
  const [splitResult, setSplitResult] = useState<SplitResult | null>(null);
  const [assistNote, setAssistNote] = useState('');
  const [salesRange, setSalesRange] = useState<'7d' | '30d' | '90d'>('7d');

  useEffect(() => { setSelected(null); setSection('all'); }, [activeBranchId]);

  const tables = useQuery<FloorTable[]>({
    queryKey: ['waiter-tables', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/waiter/tables'),
    refetchInterval: 15_000,
  });
  const tableOrders = useQuery<OrderView[]>({
    queryKey: ['waiter-table-orders', activeBranchId, selected?.id],
    enabled: Boolean(activeBranchId && selected?.id),
    queryFn: () => api(`/api/waiter/orders?tableId=${selected?.id}`),
  });
  const sales = useQuery<WaiterSales>({
    queryKey: ['waiter-sales', activeBranchId, salesRange],
    enabled: Boolean(activeBranchId),
    queryFn: () => api(`/api/waiter/sales?range=${salesRange}`),
  });
  const requests = useQuery<{ id: string; status: string }[]>({
    queryKey: ['waiter-requests-pending', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/waiter/requests?status=pending'),
    refetchInterval: 20_000,
  });
  const allTables = useQuery<ShopTable[]>({
    queryKey: ['waiter-all-tables', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/restaurant/tables'),
  });

  const realtime = useRealtime(tokens.getAccess(), activeBranchId ? [`branch:${activeBranchId}`] : [], (event) => {
    if (['table.status', 'table.transfer', 'table.merge', 'waiter.request', 'order.status', 'order.created', 'order.updated'].includes(event)) {
      void queryClient.invalidateQueries({ queryKey: ['waiter-tables'] });
      void queryClient.invalidateQueries({ queryKey: ['waiter-table-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['waiter-requests-pending'] });
    }
  });

  const refresh = () => {
    void tables.refetch();
    if (selected) void tableOrders.refetch();
  };
  const liveSelected = useMemo(() => (tables.data ?? []).find((t) => t.id === selected?.id) ?? null, [tables.data, selected?.id]);

  /* --------------------------- drawer actions --------------------------- */
  const openTable = (table: FloorTable) => {
    setSelected(table);
    setTab('service'); setSplitResult(null); setAssistNote(''); setTargetTableId(''); setMergeIds([]); setPrimaryId(table.id); setSplitParts(2);
  };
  const patchStatus = async (table: FloorTable, status: string) => {
    setBusy(`status-${status}`);
    try {
      await api(`/api/waiter/tables/${table.id}/status`, { method: 'PATCH', body: { status } });
      toast('Table updated', `${table.label ?? `Table ${table.code}`} marked ${statusMeta(status).label.toLowerCase()}.`);
      refresh();
    } catch (error) { toast('Could not update table', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusy(null); }
  };
  const transferTable = async (table: FloorTable) => {
    if (!targetTableId) { toast('Pick a destination table', 'Choose where to move the guests.', 'error'); return; }
    setBusy('transfer');
    try {
      await api(`/api/waiter/tables/${table.id}/transfer`, { method: 'POST', body: { targetTableId } });
      const target = (tables.data ?? []).find((t) => t.id === targetTableId);
      toast('Table transferred', `Guests moved to ${target ? target.label ?? `Table ${target.code}` : 'the new table'}.`);
      setTargetTableId(''); setTab('service');
      refresh();
    } catch (error) { toast('Transfer failed', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusy(null); }
  };
  const mergeTables = async (table: FloorTable) => {
    const ids = Array.from(new Set([table.id, ...mergeIds]));
    if (ids.length < 2) { toast('Pick at least one more table', 'Select tables to merge into this one.', 'error'); return; }
    setBusy('merge');
    try {
      const primary = primaryId && ids.includes(primaryId) ? primaryId : table.id;
      await api('/api/waiter/tables/merge', { method: 'POST', body: { tableIds: ids, primaryTableId: primary } });
      toast('Tables merged', 'Orders combined onto the primary table.');
      setMergeIds([]); setTab('service');
      refresh();
    } catch (error) { toast('Merge failed', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusy(null); }
  };
  const splitBill = async (table: FloorTable) => {
    setBusy('split');
    try {
      const result = await api<SplitResult>(`/api/waiter/tables/${table.id}/split`, { method: 'POST', body: { mode: 'equal', parts: splitParts } });
      setSplitResult(result);
      toast('Bill split created', `${result.splits.length} parts ready to collect.`);
    } catch (error) { toast('Could not split bill', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusy(null); }
  };
  const requestAssistance = async (table: FloorTable) => {
    setBusy('assist');
    try {
      await api('/api/waiter/assistance', { method: 'POST', body: { tableId: table.id, note: assistNote.trim() || `Assistance needed at table ${table.code}` } });
      toast('Manager notified', 'Someone will be with you shortly.');
      setAssistNote('');
    } catch (error) { toast('Could not request assistance', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusy(null); }
  };

  /* ------------------------------- derived ------------------------------- */
  const list = tables.data ?? [];
  const sections = Array.from(new Set(list.map((t) => t.section).filter((s): s is string => Boolean(s))));
  const filtered = list.filter((t) => (section === 'all' || t.section === section) && (statusFilter === 'all' || t.status === statusFilter));
  const occupied = list.filter((t) => t.status === 'occupied').length;
  const liveOrders = list.reduce((sum, t) => sum + Number(t.active_orders ?? 0), 0);
  const openTotal = list.reduce((sum, t) => sum + Number(t.order_total ?? 0), 0);
  const pendingRequests = (requests.data ?? []).length;
  const otherTables = (allTables.data ?? []).filter((t) => t.id !== liveSelected?.id && !['disabled'].includes(t.status));

  return (
    <>
      <PageHeader title="Captain app" subtitle="Live floor plan — seat guests, take orders, transfer or merge tables and split bills."
        actions={<div className="flex items-center gap-2">
          <span className={cx('hidden items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-bold sm:inline-flex', realtime === 'open' ? 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>
            <span className={cx('h-1.5 w-1.5 rounded-full', realtime === 'open' ? 'bg-mint-500' : 'bg-ink-400')} />{realtime === 'open' ? 'Live floor' : 'Syncing'}
          </span>
          <Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', tables.isFetching && 'animate-spin')} />} onClick={refresh}>Refresh</Button>
        </div>} />

      {/* summary */}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card className="flex items-center gap-3 py-3.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><UtensilsCrossed className="h-5 w-5" /></span>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Tables occupied</p><p className="tabular font-display text-xl font-extrabold">{occupied}<span className="text-sm font-semibold text-ink-400"> / {list.length}</span></p></div>
        </Card>
        <Card className="flex items-center gap-3 py-3.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><Layers className="h-5 w-5" /></span>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Active orders</p><p className="tabular font-display text-xl font-extrabold">{liveOrders}</p></div>
        </Card>
        <Card className="flex items-center gap-3 py-3.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300"><IndianRupee className="h-5 w-5" /></span>
          <div className="min-w-0"><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Open order value</p><p className="tabular truncate font-display text-xl font-extrabold">{money(openTotal)}</p></div>
        </Card>
        <Link to="/app/requests" className="card flex items-center gap-3 py-3.5 transition hover:border-ember-300 dark:hover:border-ember-800">
          <span className={cx('grid h-10 w-10 place-items-center rounded-xl', pendingRequests ? 'bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-ink-100 text-ink-400 dark:bg-ink-800')}><BellRing className="h-5 w-5" /></span>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Guest requests</p><p className="tabular font-display text-xl font-extrabold">{pendingRequests}{pendingRequests > 0 && <span className="ml-1 align-middle text-[10px] font-bold uppercase text-amber-600">pending</span>}</p></div>
        </Link>
      </div>

      {/* filters */}
      <Card className="mb-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            <button onClick={() => setSection('all')} className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition', section === 'all' ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>All sections</button>
            {sections.map((s) => (
              <button key={s} onClick={() => setSection(s)} className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition', section === s ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>{s}</button>
            ))}
          </div>
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            {[{ id: 'all', label: 'All' }, ...Object.entries(STATUS_META).map(([id, meta]) => ({ id, label: meta.label }))].map((item) => (
              <button key={item.id} onClick={() => setStatusFilter(item.id)} className={cx('shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-bold transition', statusFilter === item.id ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-500 dark:border-ink-700')}>{item.label}</button>
            ))}
          </div>
        </div>
      </Card>

      {/* floor grid */}
      {tables.isPending ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
      ) : tables.isError ? (
        <Card><EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="Floor plan could not load" description={(tables.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={refresh}>Retry</Button>} /></Card>
      ) : filtered.length === 0 ? (
        <Card><EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="No tables match this view" description="Try another section or clear the status filter."
          action={<Button variant="outline" onClick={() => { setSection('all'); setStatusFilter('all'); }}>Show all tables</Button>} /></Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {filtered.map((table) => {
            const meta = statusMeta(table.status);
            const hasOrders = Number(table.active_orders ?? 0) > 0;
            return (
              <button key={table.id} onClick={() => openTable(table)} className={cx('group relative flex flex-col rounded-3xl border-2 p-4 text-left transition hover:-translate-y-0.5 hover:shadow-lg', meta.ring, meta.bg)}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-display text-2xl font-black leading-none text-ink-900 dark:text-white">{table.label ?? `Table ${table.code}`}</p>
                    <p className="mt-1 text-[11px] font-bold uppercase tracking-wide text-ink-400">{table.section || 'Main floor'} · Code {table.code}</p>
                  </div>
                  <span className={cx('inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-1 text-[10px] font-black uppercase tracking-wide dark:bg-ink-900/60', meta.text)}>
                    <span className={cx('h-1.5 w-1.5 rounded-full', meta.dot)} />{meta.label}
                  </span>
                </div>
                <div className="mt-4 flex items-center gap-3 text-xs font-semibold text-ink-500">
                  <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" />{table.seats} seats</span>
                  {(table.guests?.length ?? 0) > 0 && <span className="inline-flex items-center gap-1"><UserRound className="h-3.5 w-3.5" />{table.guests.length} scanned</span>}
                </div>
                <div className="mt-auto flex items-end justify-between pt-4">
                  {hasOrders ? (
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">{table.active_orders} active order{table.active_orders === 1 ? '' : 's'}</p>
                      <p className="tabular font-display text-lg font-extrabold text-ink-900 dark:text-white">{money(table.order_total)}</p>
                    </div>
                  ) : (
                    <p className="text-xs font-semibold text-ink-400">{table.status === 'cleaning' ? 'Tap to mark clean' : table.status === 'available' ? 'Tap to seat guests' : 'Tap to manage'}</p>
                  )}
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-white/80 text-ink-500 shadow-sm transition group-hover:bg-ink-900 group-hover:text-white dark:bg-ink-900/70">
                    <ChevronRight className="h-4 w-4" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* my sales */}
      <Card className="mt-5 p-0 sm:p-0">
        <div className="flex flex-col gap-3 p-5 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <CardHeader title="Team sales" subtitle="Orders taken and sales collected by each team member" className="mb-0" />
          <div className="flex gap-1.5">
            {(['7d', '30d', '90d'] as const).map((range) => (
              <button key={range} onClick={() => setSalesRange(range)} className={cx('rounded-full px-3 py-1.5 text-[11px] font-bold', salesRange === range ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300')}>{range === '7d' ? '7 days' : range === '30d' ? '30 days' : '90 days'}</button>
            ))}
          </div>
        </div>
        {sales.isPending ? (
          <div className="space-y-2 p-5 pt-1">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : (sales.data?.waiters ?? []).length === 0 ? (
          <div className="p-5 pt-1"><EmptyState icon={<TrendingUp className="h-5 w-5" />} title="No sales in this period" description="Orders created by team members will be summarised here." /></div>
        ) : (
          <Table headers={['Team member', 'Orders', 'Sales', 'Avg order']}>
            {(sales.data?.waiters ?? []).map((waiter, index) => (
              <tr key={waiter.user_id} className={cx(waiter.user_id === user?.id && 'bg-ember-50/50 dark:bg-ember-950/10')}>
                <td className="px-3 py-3 text-sm font-bold text-ink-900 dark:text-white">
                  <span className="mr-2 inline-grid h-6 w-6 place-items-center rounded-lg bg-ink-100 text-[11px] font-black text-ink-500 dark:bg-ink-800">{index + 1}</span>
                  {waiter.waiter_name}{waiter.user_id === user?.id && <Badge tone="ember" className="ml-2">You</Badge>}
                </td>
                <td className="tabular px-3 py-3 text-sm text-ink-600 dark:text-ink-300">{waiter.orders}</td>
                <td className="tabular px-3 py-3 text-sm font-extrabold text-ink-900 dark:text-white">{money(waiter.sales_minor)}</td>
                <td className="tabular px-3 py-3 text-sm text-ink-500">{money(waiter.orders ? Math.round(waiter.sales_minor / waiter.orders) : 0)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {/* ------------------------------- drawer ------------------------------ */}
      <Drawer open={Boolean(selected)} onClose={() => setSelected(null)} title={liveSelected ? `${liveSelected.label ?? `Table ${liveSelected.code}`} · ${statusMeta(liveSelected.status).label}` : 'Table'}
        footer={liveSelected ? (
          <div className="space-y-2">
            <Link to={`/app/pos?table=${liveSelected.id}`} className="block"><Button full size="lg" icon={<Wallet className="h-4 w-4" />}>Take / edit order in POS</Button></Link>
            <div className="grid grid-cols-2 gap-2">
              {liveSelected.status !== 'cleaning' && (
                <Button variant="outline" icon={<Eraser className="h-4 w-4" />} loading={busy === 'status-cleaning'} onClick={() => void patchStatus(liveSelected, 'cleaning')}>Needs cleaning</Button>
              )}
              {liveSelected.status !== 'available' && (
                <Button variant="outline" icon={<Check className="h-4 w-4" />} loading={busy === 'status-available'} disabled={Number(liveSelected.active_orders ?? 0) > 0} onClick={() => void patchStatus(liveSelected, 'available')}>Mark available</Button>
              )}
            </div>
          </div>
        ) : undefined}>
        {liveSelected && (() => {
          const table = liveSelected;
          const activeOrders = (tableOrders.data ?? []).filter((o) => !['completed', 'cancelled'].includes(o.status));
          const total = activeOrders.reduce((sum, o) => sum + o.totals.total, 0);
          return (
            <div className="space-y-5">
              {/* table summary */}
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
                <div>
                  <div className="flex items-center gap-2"><Badge tone={table.status === 'occupied' ? 'ember' : table.status === 'available' ? 'success' : table.status === 'cleaning' ? 'warning' : 'info'}>{statusMeta(table.status).label}</Badge><span className="text-xs font-semibold text-ink-400">{table.section || 'Main floor'}</span></div>
                  <p className="mt-2 font-display text-2xl font-extrabold">{activeOrders.length} active order{activeOrders.length === 1 ? '' : 's'}</p>
                  <p className="text-xs text-ink-400">{table.seats} seats · {table.guests?.length ?? 0} guest device{(table.guests?.length ?? 0) === 1 ? '' : 's'} connected</p>
                </div>
                <div className="text-right"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Running total</p><p className="tabular font-display text-2xl font-black text-ember-600 dark:text-ember-400">{money(total)}</p></div>
              </div>

              {/* tabs */}
              <div className="grid grid-cols-4 gap-1 rounded-2xl bg-ink-100 p-1 dark:bg-ink-950">
                {[
                  { id: 'service', label: 'Orders', icon: <Clock3 className="h-3.5 w-3.5" /> },
                  { id: 'transfer', label: 'Transfer', icon: <ArrowLeftRight className="h-3.5 w-3.5" /> },
                  { id: 'merge', label: 'Merge', icon: <Combine className="h-3.5 w-3.5" /> },
                  { id: 'split', label: 'Split', icon: <Split className="h-3.5 w-3.5" /> },
                ].map((item) => (
                  <button key={item.id} onClick={() => setTab(item.id as typeof tab)} className={cx('flex flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] font-bold transition sm:flex-row sm:justify-center', tab === item.id ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-800 dark:text-white' : 'text-ink-500')}>
                    {item.icon}{item.label}
                  </button>
                ))}
              </div>

              {tab === 'service' && (
                <div className="space-y-4">
                  {tableOrders.isPending ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div> : tableOrders.isError ? (
                    <EmptyState icon={<Clock3 className="h-5 w-5" />} title="Could not load orders" description={(tableOrders.error as Error)?.message} action={<Button size="sm" onClick={() => void tableOrders.refetch()}>Retry</Button>} />
                  ) : activeOrders.length === 0 ? (
                    <EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="No active orders on this table" description="Use the POS button below to take an order for these guests." />
                  ) : (
                    activeOrders.map((order) => (
                      <div key={order.id} className="rounded-2xl border border-ink-200/70 p-4 dark:border-ink-800">
                        <div className="flex items-center justify-between gap-2">
                          <div><p className="font-display text-base font-extrabold">{order.orderNo}</p><p className="text-[11px] text-ink-400">{relativeTime(order.createdAt)} · {order.lines.length} lines · {statusLabel(order.source)}</p></div>
                          <div className="text-right"><p className="tabular font-display text-lg font-extrabold">{money(order.totals.total)}</p><StatusPill status={order.status} /></div>
                        </div>
                        <ul className="mt-2 space-y-1 border-t border-dashed border-ink-200 pt-2 text-xs dark:border-ink-700">
                          {order.lines.map((line) => (
                            <li key={line.id} className="flex justify-between gap-2"><span className="text-ink-600 dark:text-ink-300"><strong>{line.quantity}×</strong> {line.name}</span><span className="tabular text-ink-400">{money(line.lineTotal)}</span></li>
                          ))}
                        </ul>
                      </div>
                    ))
                  )}

                  <div className="rounded-2xl border border-ink-200/70 p-4 dark:border-ink-800">
                    <p className="flex items-center gap-2 text-sm font-bold"><BellRing className="h-4 w-4 text-amber-500" />Call the manager</p>
                    <p className="mt-1 text-xs text-ink-400">Request assistance for a guest complaint, special request or approval.</p>
                    <Textarea className="mt-2" rows={2} value={assistNote} onChange={(e) => setAssistNote(e.target.value)} placeholder={`e.g. Guest at table ${table.code} wants to pay by card / has a complaint`} />
                    <Button className="mt-2" variant="outline" full loading={busy === 'assist'} icon={<BellRing className="h-4 w-4" />} onClick={() => void requestAssistance(table)}>Request assistance</Button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {(['occupied', 'reserved', 'cleaning', 'available'] as const).filter((s) => s !== table.status).map((s) => (
                      <Button key={s} size="sm" variant="ghost" className="justify-start" loading={busy === `status-${s}`} onClick={() => void patchStatus(table, s)}>Mark {statusMeta(s).label.toLowerCase()}</Button>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'transfer' && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-500">Move all active orders and guests from <strong>{table.label ?? `Table ${table.code}`}</strong> to another table. The source table becomes available.</p>
                  {Number(table.active_orders ?? 0) === 0 && <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">This table has no active orders — transferring will just change table status.</div>}
                  <Field label="Destination table">
                    <Select value={targetTableId} onChange={(e) => setTargetTableId(e.target.value)}>
                      <option value="">Choose a table…</option>
                      {otherTables.map((t) => <option key={t.id} value={t.id}>{t.label ?? `Table ${t.code}`} · {t.seats} seats{t.section ? ` · ${t.section}` : ''} ({statusMeta(t.status).label})</option>)}
                    </Select>
                  </Field>
                  <Button full loading={busy === 'transfer'} disabled={!targetTableId} icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => void transferTable(table)}>Transfer to selected table</Button>
                </div>
              )}

              {tab === 'merge' && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-500">Merge tables into one bill. Pick the primary table — items from the others move there and their orders close as merged.</p>
                  <Field label="Primary table (bill stays here)" hint="Defaults to the table you opened.">
                    <Select value={primaryId} onChange={(e) => setPrimaryId(e.target.value)}>
                      <option value={table.id}>{table.label ?? `Table ${table.code}`} (this table)</option>
                      {mergeIds.map((id) => { const t = list.find((x) => x.id === id); return <option key={id} value={id}>{t ? t.label ?? `Table ${t.code}` : id}</option>; })}
                    </Select>
                  </Field>
                  <div>
                    <p className="label">Also merge these tables</p>
                    {(tables.data ?? []).filter((t) => t.id !== table.id && Number(t.active_orders ?? 0) > 0).length === 0 ? (
                      <p className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">No other tables have active orders right now.</p>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {(tables.data ?? []).filter((t) => t.id !== table.id && Number(t.active_orders ?? 0) > 0).map((t) => {
                          const checked = mergeIds.includes(t.id);
                          return (
                            <button key={t.id} type="button" onClick={() => setMergeIds((prev) => checked ? prev.filter((x) => x !== t.id) : [...prev, t.id])}
                              className={cx('flex items-center justify-between gap-2 rounded-xl border-2 px-3 py-2.5 text-left text-sm font-bold transition', checked ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 dark:border-ink-700')}>
                              <span>{t.label ?? `Table ${t.code}`}<span className="block text-[11px] font-medium text-ink-400">{t.active_orders} order{t.active_orders === 1 ? '' : 's'} · {money(t.order_total)}</span></span>
                              <span className={cx('grid h-5 w-5 place-items-center rounded-md border-2', checked ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-300 text-transparent')}><Check className="h-3 w-3" /></span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <Button full loading={busy === 'merge'} disabled={mergeIds.length === 0} icon={<Merge className="h-4 w-4" />} onClick={() => void mergeTables(table)}>Merge {mergeIds.length + 1} tables</Button>
                </div>
              )}

              {tab === 'split' && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-500">Split the active bill at <strong>{table.label ?? `Table ${table.code}`}</strong> into equal parts. You can also collect payment for the whole bill from the POS.</p>
                  {Number(table.active_orders ?? 0) === 0 ? <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">There is no active order to split on this table.</div> : (
                    <>
                      <Field label="Number of ways">
                        <div className="flex flex-wrap gap-1.5">
                          {[2, 3, 4, 5, 6, 8, 10].map((n) => (
                            <button key={n} type="button" onClick={() => { setSplitParts(n); setSplitResult(null); }} className={cx('h-10 w-11 rounded-xl border-2 text-sm font-bold', splitParts === n ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-500 dark:border-ink-700')}>{n}</button>
                          ))}
                        </div>
                      </Field>
                      <div className="rounded-2xl bg-ink-50 px-4 py-3 text-sm dark:bg-ink-950">
                        <div className="flex justify-between"><span className="text-ink-500">Running total</span><span className="tabular font-extrabold">{money(total)}</span></div>
                        <div className="mt-1 flex justify-between text-xs text-ink-500"><span>Each part (approx.)</span><span className="tabular">{money(Math.floor(total / splitParts))}</span></div>
                      </div>
                      <Button full loading={busy === 'split'} icon={<Split className="h-4 w-4" />} onClick={() => void splitBill(table)}>Create {splitParts}-way split</Button>
                    </>
                  )}
                  {splitResult && (
                    <div className="space-y-2">
                      <p className="text-xs font-bold uppercase tracking-wide text-ink-400">{splitResult.source === 'bill_splits' ? 'Existing split from POS' : 'New split ready'}</p>
                      {splitResult.splits.map((split) => (
                        <div key={split.id} className="flex items-center justify-between gap-2 rounded-xl border border-ink-200/70 px-3 py-2.5 dark:border-ink-800">
                          <span className="text-sm font-bold">Part {split.split_no}</span>
                          <div className="flex items-center gap-2"><Badge tone={split.status === 'paid' ? 'success' : 'warning'}>{split.status}</Badge><span className="tabular text-sm font-extrabold">{money(split.amount)}</span></div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </Drawer>
    </>
  );
}
