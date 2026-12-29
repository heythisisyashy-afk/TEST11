import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownToLine, BarChart3, CalendarDays, CircleAlert, Clock3, CreditCard, FileSpreadsheet, FileText,
  IndianRupee, Layers, Loader2, Percent, ReceiptText, RefreshCw, Store, TrendingUp, Users, Wallet,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, Modal, Select, Skeleton, StatCard, Table, useToast,
} from '../../components/ui';
import { api, downloadProtected } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, plainMoney, timeOnly } from '../../lib/format';

/* --------------------------------- helpers -------------------------------- */
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function presetDates(preset: string): { from: string; to: string } {
  const today = new Date();
  const to = ymd(today);
  if (preset === 'today') return { from: to, to };
  const days = preset === '7d' ? 6 : preset === '90d' ? 89 : 29;
  const f = new Date(today);
  f.setDate(f.getDate() - days);
  return { from: ymd(f), to };
}
/** Convert a YYYY-MM-DD boundary in the browser's local timezone to a full ISO timestamp. */
function dayBoundary(date: string, edge: 'start' | 'end'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const d = edge === 'start' ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  return Number.isNaN(d.getTime()) ? date : d.toISOString();
}
function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}
function shortDay(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

const RANGES = [
  { id: 'today', label: 'Today' }, { id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }, { id: '90d', label: '90 days' },
];
const PAYMENT_LABEL: Record<string, string> = { cash: 'Cash', card: 'Card', upi: 'UPI', wallet: 'Wallet', store_credit: 'Store credit', other: 'Other' };
const EXPORT_REPORTS = [
  { id: 'sales', label: 'Sales by day' }, { id: 'payments', label: 'Payments by method' }, { id: 'orders', label: 'Orders (line level)' },
  { id: 'items', label: 'Item sales' }, { id: 'customers', label: 'Customers' }, { id: 'inventory', label: 'Inventory stock' }, { id: 'staff', label: 'Staff performance' },
];

/* ================================== charts ================================= */
function TrendBars({ points, tone = 'ember', formatValue }: { points: { label: string; value: number; hint?: string }[]; tone?: 'ember' | 'mint' | 'sky'; formatValue?: (v: number) => string }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const barTone = tone === 'mint' ? 'bg-mint-500' : tone === 'sky' ? 'bg-sky-500' : 'bg-ember-500';
  if (!points.length) return <div className="grid h-44 place-items-center text-xs text-ink-400">No data for this period</div>;
  return (
    <div className="flex h-48 items-end gap-1.5 overflow-x-auto pb-1">
      {points.map((p, i) => (
        <div key={`${p.label}-${i}`} className="group flex h-full min-w-[22px] flex-1 flex-col items-center justify-end gap-1.5" title={p.hint ?? `${p.label}: ${formatValue ? formatValue(p.value) : p.value}`}>
          <span className="pointer-events-none whitespace-nowrap text-[10px] font-bold text-ink-500 opacity-0 transition group-hover:opacity-100">{formatValue ? formatValue(p.value) : p.value}</span>
          <div className={cx('w-full max-w-[34px] rounded-t-md transition-all group-hover:opacity-80', barTone)} style={{ height: `${Math.max(2, (p.value / max) * 100)}%` }} />
          <span className="max-w-[48px] truncate text-[10px] text-ink-400">{p.label}</span>
        </div>
      ))}
    </div>
  );
}

function ShareBar({ label, value, share, tone = 'ember', sub }: { label: string; value: string; share: number; tone?: 'ember' | 'mint' | 'sky' | 'violet' | 'amber'; sub?: string }) {
  const bar = { ember: 'bg-ember-500', mint: 'bg-mint-500', sky: 'bg-sky-500', violet: 'bg-violet-500', amber: 'bg-amber-500' }[tone];
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <p className="text-xs font-bold">{label}{sub && <span className="ml-1.5 font-normal text-ink-400">{sub}</span>}</p>
        <p className="text-xs font-extrabold tabular">{value} <span className="font-semibold text-ink-400">· {share}%</span></p>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className={cx('h-full rounded-full transition-all', bar)} style={{ width: `${Math.min(100, Math.max(share, value ? 2 : 0))}%` }} /></div>
    </div>
  );
}

function Kpi({ label, value, delta, icon, tone = 'ember' }: { label: string; value: string | number; delta?: string; icon?: React.ReactNode; tone?: 'ember' | 'mint' | 'sky' | 'rose' }) {
  return <StatCard label={label} value={value} delta={delta} icon={icon} tone={tone} />;
}

/* ================================== types ================================= */
interface SalesAnalytics {
  group: string; from: string; to: string;
  series: { bucket: string; label: string; orders: number; cancelled: number; sales: number; subtotal: number; tax: number; discount: number; serviceCharge: number; avgOrderValue: number }[];
  totals: { orders: number; cancelled: number; sales: number; tax: number; discount: number; serviceCharge: number; avgOrderValue: number; bestBucket: { bucket: string; sales: number } | null };
}
interface CategoriesAnalytics { from: string; to: string; total: number; categories: { id: string; name: string; quantity: number; revenue: number; orders: number; sharePercent: number }[] }
interface ItemsAnalytics { from: string; to: string; items: { id: string; name: string; category: string; basePrice: number; quantity: number; revenue: number; orders: number }[] }
interface PaymentsAnalytics { from: string; to: string; totalCollected: number; refunds: number; refundCount: number; methods: { method: string; count: number; amount: number; sharePercent: number }[] }
interface StaffAnalytics { from: string; to: string; staff: { userId: string; name: string; email: string; orders: number; sales: number; discounts: number; cancelled: number; avgOrderValue: number }[] }
interface BranchesAnalytics { from: string; to: string; branches: { id: string; code: string; name: string; isActive: boolean; orders: number; sales: number; avgOrderValue: number; tables: number; lowStockCount: number }[] }

interface DailyReport {
  from: string; to: string;
  days: { date: string; orders: number; cancelled: number; sales: number; tax: number; discount: number; serviceCharge: number; avgOrderValue: number }[];
  totals: { orders: number; cancelled: number; sales: number; tax: number; discount: number; serviceCharge: number; avgOrderValue: number };
}
interface PaymentsReport {
  from: string; to: string;
  byMethod: { method: string; status: string; count: number; amount: number }[];
  byDay: { date: string; method: string; amount: number; count: number }[];
  byPaymentMethod: { method: string; amount: number; share: number }[];
  totals: { collected: number; refunds: number; refundCount: number; net: number };
}
interface ShiftRow { id: string; employeeCode: string | null; designation: string | null; staffName: string; startedAt: string; endedAt: string | null; active: boolean; hours: number; salesTotal: number; orderCount: number; salesPerHour: number }
interface CashierRow { userId: string; name: string; email: string; orders: number; sales: number; discounts: number; avgOrderValue: number; cancelledOrders: number; refunds: number }

/* ================================== page ================================== */
export default function ReportsPage() {
  const { hasPerm, branches } = useAuth();
  const canReport = hasPerm('report.view');
  const multiBranch = branches.length > 1;
  const [tab, setTab] = useState<'overview' | 'daily' | 'payments' | 'staff'>('overview');
  const [preset, setPreset] = useState('30d');
  const [from, setFrom] = useState(() => presetDates('30d').from);
  const [to, setTo] = useState(() => presetDates('30d').to);
  const [scope, setScope] = useState<'branch' | 'all'>('branch');
  const [group, setGroup] = useState<'day' | 'week' | 'month'>('day');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportReport, setExportReport] = useState('sales');
  const [exportType, setExportType] = useState<'csv' | 'excel' | 'pdf'>('csv');
  const [exporting, setExporting] = useState(false);
  const { toast } = useToast();
  const { activeBranchId } = useAuth();
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';

  const rangeError = from && to && from > to;
  const fromIso = dayBoundary(from, 'start');
  const toIso = dayBoundary(to, 'end');
  const rangeKey = [fromIso, toIso];

  const choosePreset = (id: string) => {
    setPreset(id);
    const r = presetDates(id);
    setFrom(r.from); setTo(r.to);
  };
  const onCustomDate = (edge: 'from' | 'to', value: string) => {
    setPreset('custom');
    if (edge === 'from') setFrom(value); else setTo(value);
  };

  if (!canReport) {
    return (
      <>
        <PageHeader title="Reports & analytics" subtitle="Sales, payments, staff and exports." />
        <Card><EmptyState icon={<BarChart3 className="h-5 w-5" />} title="Reports are restricted" description="Your role doesn't include report access. Ask an owner or manager to view or export this data." /></Card>
      </>
    );
  }

  const tabs: { id: typeof tab; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Sales analytics', icon: <TrendingUp className="h-4 w-4" /> },
    { id: 'daily', label: 'Daily sales', icon: <CalendarDays className="h-4 w-4" /> },
    { id: 'payments', label: 'Payments', icon: <CreditCard className="h-4 w-4" /> },
    { id: 'staff', label: 'Staff & shifts', icon: <Users className="h-4 w-4" /> },
  ];

  const doExport = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams({ type: exportType, report: exportReport, from: fromIso, to: toIso });
      if (scope === 'all' && multiBranch) params.set('branchId', 'all');
      const ext = exportType === 'excel' ? 'xlsx' : exportType;
      await downloadProtected(`/api/admin/export?${params.toString()}`, `restroos-${exportReport}-${to}.${ext}`);
      toast('Export downloaded', `${EXPORT_REPORTS.find((r) => r.id === exportReport)?.label ?? exportReport} as ${exportType.toUpperCase()}.`);
      setExportOpen(false);
    } catch (error) { toast('Export failed', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setExporting(false); }
  };

  return (
    <>
      <PageHeader
        title="Reports & analytics"
        subtitle="Understand sales, payments, peak periods and team performance — then export any report as CSV, Excel or PDF."
        actions={<Button variant="secondary" icon={<ArrowDownToLine className="h-4 w-4" />} onClick={() => setExportOpen(true)}>Export</Button>}
      />

      <Card className="mb-4 p-3 sm:p-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <p className="label">Quick range</p>
              <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
                {RANGES.map((r) => (
                  <button key={r.id} onClick={() => choosePreset(r.id)} className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', preset === r.id ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500 hover:text-ink-800 dark:hover:text-white')}>{r.label}</button>
                ))}
              </div>
            </div>
            <Field label="From" className="w-[150px]"><input type="date" className="input" value={from} max={to || undefined} onChange={(e) => onCustomDate('from', e.target.value)} /></Field>
            <Field label="To" className="w-[150px]"><input type="date" className="input" value={to} min={from || undefined} onChange={(e) => onCustomDate('to', e.target.value)} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {multiBranch && (
              <div>
                <p className="label">Scope</p>
                <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
                  <button onClick={() => setScope('branch')} className={cx('inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition', scope === 'branch' ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}><Store className="h-3.5 w-3.5" />{branchName}</button>
                  <button onClick={() => setScope('all')} className={cx('inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition', scope === 'all' ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}><Layers className="h-3.5 w-3.5" />All outlets</button>
                </div>
              </div>
            )}
            <Badge tone={preset === 'custom' ? 'info' : 'ember'}>{from === to ? shortDay(from) : `${shortDay(from)} → ${shortDay(to)}`}</Badge>
          </div>
        </div>
        {rangeError && <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-rose-600"><CircleAlert className="h-3.5 w-3.5" />The start date must be before the end date.</p>}
        {scope === 'all' && tab !== 'overview' && multiBranch && <p className="mt-2 text-[11px] text-ink-400">Daily, payment and staff tabs always show the active outlet ({branchName}). Switch outlet from the top bar to change it.</p>}
      </Card>

      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {!rangeError && tab === 'overview' && (
        <OverviewTab fromIso={fromIso} toIso={toIso} group={group} setGroup={setGroup} scope={scope} multiBranch={multiBranch} />
      )}
      {!rangeError && tab === 'daily' && <DailyTab rangeKey={rangeKey} fromIso={fromIso} toIso={toIso} />}
      {!rangeError && tab === 'payments' && <PaymentsTab rangeKey={rangeKey} fromIso={fromIso} toIso={toIso} />}
      {!rangeError && tab === 'staff' && <StaffTab rangeKey={rangeKey} fromIso={fromIso} toIso={toIso} />}

      <Modal
        open={exportOpen} onClose={() => setExportOpen(false)} title="Export a report" size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setExportOpen(false)}>Cancel</Button>
            <Button loading={exporting} icon={<ArrowDownToLine className="h-4 w-4" />} onClick={() => void doExport()}>Download {exportType === 'excel' ? 'Excel' : exportType.toUpperCase()}</Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-2xl bg-ink-50 p-3 text-xs text-ink-500 dark:bg-ink-950">
            Period: <strong className="text-ink-800 dark:text-ink-100">{shortDay(from)} → {shortDay(to)}</strong> · Scope: <strong className="text-ink-800 dark:text-ink-100">{scope === 'all' && multiBranch ? 'All outlets' : branchName}</strong>
          </div>
          <Field label="Report">
            <Select value={exportReport} onChange={(e) => setExportReport(e.target.value)}>
              {EXPORT_REPORTS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </Select>
          </Field>
          <div>
            <p className="label">File format</p>
            <div className="grid gap-2 sm:grid-cols-3">
              {([
                { id: 'csv', label: 'CSV', hint: 'Spreadsheet text', icon: <FileText className="h-4 w-4" /> },
                { id: 'excel', label: 'Excel', hint: 'Formatted .xlsx', icon: <FileSpreadsheet className="h-4 w-4" /> },
                { id: 'pdf', label: 'PDF', hint: 'Print-ready', icon: <ReceiptText className="h-4 w-4" /> },
              ] as const).map((f) => (
                <button key={f.id} type="button" onClick={() => setExportType(f.id)} className={cx('rounded-2xl border p-3 text-left transition', exportType === f.id ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                  <span className={cx('inline-flex h-8 w-8 items-center justify-center rounded-xl', exportType === f.id ? 'bg-ember-500 text-white' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>{f.icon}</span>
                  <p className="mt-2 text-sm font-extrabold">{f.label}</p>
                  <p className="text-[11px] text-ink-400">{f.hint}</p>
                </button>
              ))}
            </div>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-400">Exports are generated on the server from live data and include an audit-log entry. Monetary columns in order and item exports are in major currency units.</p>
        </div>
      </Modal>
    </>
  );
}

/* ------------------------------ overview tab ------------------------------ */
function OverviewTab({ fromIso, toIso, group, setGroup, scope, multiBranch }: { fromIso: string; toIso: string; group: string; setGroup: (g: 'day' | 'week' | 'month') => void; scope: 'branch' | 'all'; multiBranch: boolean }) {
  const branchParam = scope === 'all' && multiBranch ? 'branchId=all' : '';
  const q = (base: Record<string, string>) => {
    const params = new URLSearchParams({ ...base, from: fromIso, to: toIso });
    if (branchParam) params.set('branchId', 'all');
    return params.toString();
  };
  const sales = useQuery<SalesAnalytics>({ queryKey: ['analytics-sales', fromIso, toIso, group, branchParam], queryFn: () => api(`/api/admin/analytics/sales?${q({ group })}`) });
  const categories = useQuery<CategoriesAnalytics>({ queryKey: ['analytics-categories', fromIso, toIso, branchParam], queryFn: () => api(`/api/admin/analytics/categories?${q({})}`) });
  const items = useQuery<ItemsAnalytics>({ queryKey: ['analytics-items', fromIso, toIso, branchParam], queryFn: () => api(`/api/admin/analytics/items?${q({ limit: '12' })}`) });
  const payments = useQuery<PaymentsAnalytics>({ queryKey: ['analytics-payments', fromIso, toIso, branchParam], queryFn: () => api(`/api/admin/analytics/payments?${q({})}`) });
  const staff = useQuery<StaffAnalytics>({ queryKey: ['analytics-staff', fromIso, toIso, branchParam], queryFn: () => api(`/api/admin/analytics/staff?${q({})}`) });
  const branches = useQuery<BranchesAnalytics>({ queryKey: ['analytics-branches', fromIso, toIso, branchParam], queryFn: () => api(`/api/admin/analytics/branches?${q({})}`) });
  const totals = sales.data?.totals;
  const points = useMemo(() => (sales.data?.series ?? []).map((s) => ({ label: group === 'month' ? s.bucket : shortDay(s.bucket), value: s.sales, hint: `${s.bucket}: ${money(s.sales)} · ${s.orders} orders` })), [sales.data, group]);

  if (sales.isPending) return <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div><Skeleton className="h-72 w-full" /></div>;
  if (sales.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load sales analytics" description={(sales.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void sales.refetch()}>Retry</Button>} /></Card>;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Net sales" value={money(totals?.sales ?? 0)} delta={totals?.orders ? `${totals.orders} paid & open orders` : 'No orders in range'} icon={<IndianRupee className="h-5 w-5" />} tone="ember" />
        <Kpi label="Orders" value={totals?.orders ?? 0} delta={totals?.cancelled ? `${totals.cancelled} cancelled` : 'No cancellations'} icon={<ReceiptText className="h-5 w-5" />} tone="sky" />
        <Kpi label="Average order value" value={money(totals?.avgOrderValue ?? 0)} delta={totals?.bestBucket ? `Best: ${totals.bestBucket.bucket} (${money(totals.bestBucket.sales)})` : '—'} icon={<TrendingUp className="h-5 w-5" />} tone="mint" />
        <Kpi label="Discounts given" value={money(totals?.discount ?? 0)} delta={totals?.sales ? `${pct(totals.discount, totals.sales + totals.discount)}% of gross` : '—'} icon={<Percent className="h-5 w-5" />} tone="rose" />
      </div>

      <Card>
        <CardHeader
          title={scope === 'all' && multiBranch ? 'Sales trend · all outlets' : 'Sales trend'}
          subtitle="Net sales of non-cancelled orders grouped by the selected period."
          action={
            <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
              {(['day', 'week', 'month'] as const).map((g) => (
                <button key={g} onClick={() => setGroup(g)} className={cx('rounded-lg px-2.5 py-1 text-xs font-bold capitalize transition', group === g ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>{g}</button>
              ))}
            </div>
          }
        />
        <TrendBars points={points} tone="ember" formatValue={(v) => plainMoney(v)} />
        <div className="mt-3 grid gap-3 border-t border-ink-100 pt-3 text-xs dark:border-ink-800 sm:grid-cols-4">
          <div><p className="text-ink-400">Tax collected</p><p className="mt-0.5 text-sm font-extrabold tabular">{money(totals?.tax ?? 0)}</p></div>
          <div><p className="text-ink-400">Service charge</p><p className="mt-0.5 text-sm font-extrabold tabular">{money(totals?.serviceCharge ?? 0)}</p></div>
          <div><p className="text-ink-400">Cancelled orders</p><p className="mt-0.5 text-sm font-extrabold tabular">{totals?.cancelled ?? 0}</p></div>
          <div><p className="text-ink-400">Buckets with sales</p><p className="mt-0.5 text-sm font-extrabold tabular">{sales.data?.series.length ?? 0}</p></div>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Revenue by category" subtitle="Where your sales come from on the menu." />
          {categories.isPending ? <div className="space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
            : (categories.data?.categories ?? []).filter((c) => c.revenue > 0).length === 0 ? <EmptyState icon={<Layers className="h-5 w-5" />} title="No category sales yet" description="Category revenue appears here once orders are placed in this period." />
              : (
                <div className="space-y-3.5">
                  {(categories.data?.categories ?? []).filter((c) => c.revenue > 0).slice(0, 8).map((c, i) => (
                    <ShareBar key={c.id} label={c.name} sub={`${c.quantity} sold`} value={money(c.revenue)} share={c.sharePercent} tone={(['ember', 'mint', 'sky', 'violet', 'amber'] as const)[i % 5]} />
                  ))}
                </div>
              )}
        </Card>
        <Card>
          <CardHeader title="Payment mix" subtitle="Collected payments by method (excludes refunds)." />
          {payments.isPending ? <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
            : (payments.data?.methods ?? []).length === 0 ? <EmptyState icon={<Wallet className="h-5 w-5" />} title="No payments collected" description="Payments recorded at POS, kiosk or online will be split by method here." />
              : (
                <>
                  <div className="space-y-3.5">
                    {(payments.data?.methods ?? []).map((m, i) => (
                      <ShareBar key={m.method} label={PAYMENT_LABEL[m.method] ?? m.method} sub={`${m.count} payments`} value={money(m.amount)} share={m.sharePercent} tone={(['mint', 'sky', 'ember', 'violet', 'amber'] as const)[i % 5]} />
                    ))}
                  </div>
                  <div className="mt-4 grid grid-cols-3 gap-3 border-t border-ink-100 pt-3 text-xs dark:border-ink-800">
                    <div><p className="text-ink-400">Collected</p><p className="mt-0.5 text-sm font-extrabold tabular">{money(payments.data?.totalCollected ?? 0)}</p></div>
                    <div><p className="text-ink-400">Refunded</p><p className="mt-0.5 text-sm font-extrabold tabular">{money(payments.data?.refunds ?? 0)}</p></div>
                    <div><p className="text-ink-400">Net</p><p className="mt-0.5 text-sm font-extrabold tabular">{money((payments.data?.totalCollected ?? 0) - (payments.data?.refunds ?? 0))}</p></div>
                  </div>
                </>
              )}
        </Card>
      </div>

      <Card className="p-0 sm:p-0">
        <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Top selling items</p><p className="text-xs text-ink-400">Ranked by revenue from non-cancelled orders in this period.</p></div>
        {items.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          : (items.data?.items ?? []).filter((i) => i.quantity > 0).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<ReceiptText className="h-5 w-5" />} title="No item sales yet" description="Once orders are placed, your best sellers will be ranked here." /></div>
            : (
              <Table headers={['#', 'Item', 'Category', 'Qty sold', 'Orders', 'Revenue', 'Price']}>
                {(items.data?.items ?? []).filter((i) => i.quantity > 0).map((it, idx) => (
                  <tr key={it.id}>
                    <td className="px-3 py-3 text-xs font-extrabold text-ink-400">{idx + 1}</td>
                    <td className="px-3 py-3 text-sm font-bold">{it.name}</td>
                    <td className="px-3 py-3 text-xs text-ink-500">{it.category}</td>
                    <td className="tabular px-3 py-3 text-sm font-bold">{it.quantity}</td>
                    <td className="tabular px-3 py-3 text-sm text-ink-500">{it.orders}</td>
                    <td className="tabular px-3 py-3 text-sm font-extrabold">{money(it.revenue)}</td>
                    <td className="tabular px-3 py-3 text-xs text-ink-500">{money(it.basePrice)}</td>
                  </tr>
                ))}
              </Table>
            )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="p-0 sm:p-0">
          <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Staff performance</p><p className="text-xs text-ink-400">Orders created by each team member.</p></div>
          {staff.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            : (staff.data?.staff ?? []).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<Users className="h-5 w-5" />} title="No staff orders in range" description="Orders taken at POS or by captains are attributed to the signed-in user." /></div>
              : (
                <Table headers={['Team member', 'Orders', 'Sales', 'Avg order', 'Discounts', 'Cancelled']}>
                  {(staff.data?.staff ?? []).map((s) => (
                    <tr key={s.userId}>
                      <td className="px-3 py-3"><p className="text-sm font-bold">{s.name}</p><p className="text-[11px] text-ink-400">{s.email}</p></td>
                      <td className="tabular px-3 py-3 text-sm font-bold">{s.orders}</td>
                      <td className="tabular px-3 py-3 text-sm font-extrabold">{money(s.sales)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{money(s.avgOrderValue)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{money(s.discounts)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{s.cancelled}</td>
                    </tr>
                  ))}
                </Table>
              )}
        </Card>
        <Card className="p-0 sm:p-0">
          <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Outlet comparison</p><p className="text-xs text-ink-400">Sales, average order value and stock health by outlet.</p></div>
          {branches.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            : (branches.data?.branches ?? []).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<Store className="h-5 w-5" />} title="No outlets available" /></div>
              : (
                <Table headers={['Outlet', 'Status', 'Orders', 'Sales', 'Avg order', 'Tables', 'Low stock']}>
                  {(branches.data?.branches ?? []).map((b) => (
                    <tr key={b.id}>
                      <td className="px-3 py-3"><p className="text-sm font-bold">{b.name}</p><p className="font-mono text-[10px] uppercase text-ink-400">{b.code}</p></td>
                      <td className="px-3 py-3"><Badge tone={b.isActive ? 'success' : 'neutral'}>{b.isActive ? 'Active' : 'Paused'}</Badge></td>
                      <td className="tabular px-3 py-3 text-sm font-bold">{b.orders}</td>
                      <td className="tabular px-3 py-3 text-sm font-extrabold">{money(b.sales)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{money(b.avgOrderValue)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{b.tables}</td>
                      <td className="px-3 py-3">{b.lowStockCount > 0 ? <Badge tone="warning">{b.lowStockCount} low</Badge> : <Badge tone="success">Healthy</Badge>}</td>
                    </tr>
                  ))}
                </Table>
              )}
        </Card>
      </div>
    </div>
  );
}

/* -------------------------------- daily tab ------------------------------- */
function DailyTab({ rangeKey, fromIso, toIso }: { rangeKey: string[]; fromIso: string; toIso: string }) {
  const query = useQuery<DailyReport>({
    queryKey: ['report-daily', ...rangeKey],
    queryFn: () => api(`/api/reports/daily?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`),
  });
  if (query.isPending) return <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div><Skeleton className="h-72 w-full" /></div>;
  if (query.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load the daily report" description={(query.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  const data = query.data!;
  if (!data.days.length) return <Card><EmptyState icon={<CalendarDays className="h-5 w-5" />} title="No sales recorded in this period" description="Choose a wider date range or place an order to see the daily breakdown." /></Card>;
  const t = data.totals;
  const points = data.days.map((d) => ({ label: shortDay(d.date), value: d.sales, hint: `${d.date}: ${money(d.sales)} · ${d.orders} orders · ${d.cancelled} cancelled` }));

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Net sales" value={money(t.sales)} delta={`${t.orders} orders`} icon={<IndianRupee className="h-5 w-5" />} tone="ember" />
        <Kpi label="Average order value" value={money(t.avgOrderValue)} delta={`${data.days.length} active day${data.days.length === 1 ? '' : 's'}`} icon={<TrendingUp className="h-5 w-5" />} tone="mint" />
        <Kpi label="Tax + service charge" value={money(t.tax + t.serviceCharge)} delta={`Tax ${money(t.tax)} · Service ${money(t.serviceCharge)}`} icon={<Percent className="h-5 w-5" />} tone="sky" />
        <Kpi label="Discounts" value={money(t.discount)} delta={t.cancelled ? `${t.cancelled} cancelled orders` : 'No cancellations'} icon={<ReceiptText className="h-5 w-5" />} tone="rose" />
      </div>

      <Card>
        <CardHeader title="Daily net sales" subtitle="Hover a bar to see the exact sales, order count and cancellations." action={<Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>} />
        <TrendBars points={points} tone="ember" formatValue={(v) => plainMoney(v)} />
      </Card>

      <Card className="p-0 sm:p-0">
        <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Day-by-day breakdown</p><p className="text-xs text-ink-400">Days are grouped in the outlet's local timezone. Cancelled orders are shown separately and excluded from sales, tax and discounts.</p></div>
        <Table headers={['Date', 'Orders', 'Cancelled', 'Net sales', 'Avg order', 'Tax', 'Discount', 'Service charge']}>
          {data.days.map((d) => (
            <tr key={d.date}>
              <td className="px-3 py-3 text-sm font-bold">{shortDay(d.date)} <span className="ml-1 hidden font-mono text-[10px] font-normal text-ink-400 sm:inline">{d.date}</span></td>
              <td className="tabular px-3 py-3 text-sm font-bold">{d.orders}</td>
              <td className="px-3 py-3">{d.cancelled > 0 ? <Badge tone="danger">{d.cancelled}</Badge> : <span className="text-xs text-ink-400">—</span>}</td>
              <td className="tabular px-3 py-3 text-sm font-extrabold">{money(d.sales)}</td>
              <td className="tabular px-3 py-3 text-xs text-ink-500">{money(d.avgOrderValue)}</td>
              <td className="tabular px-3 py-3 text-xs text-ink-500">{money(d.tax)}</td>
              <td className="tabular px-3 py-3 text-xs text-ink-500">{money(d.discount)}</td>
              <td className="tabular px-3 py-3 text-xs text-ink-500">{money(d.serviceCharge)}</td>
            </tr>
          ))}
          <tr className="bg-ink-50 font-extrabold dark:bg-ink-950">
            <td className="px-3 py-3 text-sm">Total</td>
            <td className="tabular px-3 py-3 text-sm">{t.orders}</td>
            <td className="tabular px-3 py-3 text-sm text-rose-600">{t.cancelled}</td>
            <td className="tabular px-3 py-3 text-sm">{money(t.sales)}</td>
            <td className="tabular px-3 py-3 text-xs">{money(t.avgOrderValue)}</td>
            <td className="tabular px-3 py-3 text-xs">{money(t.tax)}</td>
            <td className="tabular px-3 py-3 text-xs">{money(t.discount)}</td>
            <td className="tabular px-3 py-3 text-xs">{money(t.serviceCharge)}</td>
          </tr>
        </Table>
      </Card>
    </div>
  );
}

/* ------------------------------- payments tab ------------------------------ */
function PaymentsTab({ rangeKey, fromIso, toIso }: { rangeKey: string[]; fromIso: string; toIso: string }) {
  const query = useQuery<PaymentsReport>({
    queryKey: ['report-payments', ...rangeKey],
    queryFn: () => api(`/api/reports/payments?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`),
  });
  const pivot = useMemo(() => {
    const rows = query.data?.byDay ?? [];
    const methods = [...new Set(rows.map((r) => r.method))];
    const dates = [...new Set(rows.map((r) => r.date))].sort();
    const map = new Map<string, Map<string, { amount: number; count: number }>>();
    for (const r of rows) {
      if (!map.has(r.date)) map.set(r.date, new Map());
      map.get(r.date)!.set(r.method, { amount: r.amount, count: r.count });
    }
    return { methods, dates, map };
  }, [query.data]);

  if (query.isPending) return <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div><Skeleton className="h-72 w-full" /></div>;
  if (query.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load the payment report" description={(query.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  const data = query.data!;
  const t = data.totals;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label="Collected" value={money(t.collected)} delta={`${data.byMethod.filter((m) => m.status === 'paid' || m.status === 'authorized').reduce((a, m) => a + m.count, 0)} successful payments`} icon={<Wallet className="h-5 w-5" />} tone="mint" />
        <Kpi label="Refunds" value={money(t.refunds)} delta={`${t.refundCount} refund${t.refundCount === 1 ? '' : 's'} processed`} icon={<ArrowDownToLine className="h-5 w-5" />} tone="rose" />
        <Kpi label="Net retained" value={money(t.net)} delta="Collected minus processed refunds" icon={<IndianRupee className="h-5 w-5" />} tone="ember" />
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader title="By payment method" subtitle="Share of collected payments." />
          {data.byPaymentMethod.length === 0 ? <EmptyState icon={<CreditCard className="h-5 w-5" />} title="No payments collected" description="Payments settled in this period will be grouped by method here." />
            : (
              <div className="space-y-3.5">
                {data.byPaymentMethod.map((m, i) => (
                  <ShareBar key={m.method} label={PAYMENT_LABEL[m.method] ?? m.method} value={money(m.amount)} share={m.share} tone={(['mint', 'sky', 'ember', 'violet', 'amber'] as const)[i % 5]} />
                ))}
              </div>
            )}
        </Card>
        <Card className="p-0 sm:p-0 xl:col-span-3">
          <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Payment status detail</p><p className="text-xs text-ink-400">Every method and status combination recorded, including failed and pending attempts.</p></div>
          {data.byMethod.length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<CreditCard className="h-5 w-5" />} title="No payment attempts" /></div>
            : (
              <Table headers={['Method', 'Status', 'Payments', 'Amount']}>
                {data.byMethod.map((m) => (
                  <tr key={`${m.method}-${m.status}`}>
                    <td className="px-3 py-3 text-sm font-bold">{PAYMENT_LABEL[m.method] ?? m.method}</td>
                    <td className="px-3 py-3"><Badge tone={m.status === 'paid' || m.status === 'authorized' ? 'success' : m.status === 'failed' ? 'danger' : 'warning'}>{m.status}</Badge></td>
                    <td className="tabular px-3 py-3 text-sm">{m.count}</td>
                    <td className="tabular px-3 py-3 text-sm font-extrabold">{money(m.amount)}</td>
                  </tr>
                ))}
              </Table>
            )}
        </Card>
      </div>

      <Card className="p-0 sm:p-0">
        <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Daily collections by method</p><p className="text-xs text-ink-400">Only paid and authorized payments are included in this table.</p></div>
        {pivot.dates.length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<CalendarDays className="h-5 w-5" />} title="No settled payments in this period" description="Pick a wider range to see day-wise collections." /></div>
          : (
            <Table headers={['Date', ...pivot.methods.map((m) => PAYMENT_LABEL[m] ?? m), 'Total']}>
              {pivot.dates.map((date) => {
                const rowTotal = pivot.methods.reduce((sum, m) => sum + (pivot.map.get(date)?.get(m)?.amount ?? 0), 0);
                return (
                  <tr key={date}>
                    <td className="px-3 py-3 text-sm font-bold">{shortDay(date)}</td>
                    {pivot.methods.map((m) => {
                      const cell = pivot.map.get(date)?.get(m);
                      return <td key={m} className="tabular px-3 py-3 text-xs text-ink-600 dark:text-ink-300">{cell ? money(cell.amount) : <span className="text-ink-300 dark:text-ink-600">—</span>}</td>;
                    })}
                    <td className="tabular px-3 py-3 text-sm font-extrabold">{money(rowTotal)}</td>
                  </tr>
                );
              })}
            </Table>
          )}
      </Card>
    </div>
  );
}

/* -------------------------------- staff tab ------------------------------- */
function StaffTab({ rangeKey, fromIso, toIso }: { rangeKey: string[]; fromIso: string; toIso: string }) {
  const perf = useQuery<CashierRow[]>({
    queryKey: ['cashier-performance', ...rangeKey],
    queryFn: () => api(`/api/reports/cashier-performance?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`),
  });
  const shifts = useQuery<ShiftRow[]>({
    queryKey: ['report-shifts', ...rangeKey],
    queryFn: () => api(`/api/reports/shifts?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`),
  });

  const best = useMemo(() => [...(perf.data ?? [])].sort((a, b) => b.sales - a.sales)[0] ?? null, [perf.data]);
  const activeShifts = (shifts.data ?? []).filter((s) => s.active).length;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label="Top performer" value={best ? best.name : '—'} delta={best ? `${money(best.sales)} across ${best.orders} orders` : 'No orders in this period'} icon={<TrendingUp className="h-5 w-5" />} tone="ember" />
        <Kpi label="Shifts in period" value={shifts.data?.length ?? 0} delta={`${activeShifts} currently open`} icon={<Clock3 className="h-5 w-5" />} tone="sky" />
        <Kpi label="Sales per hour (all shifts)" value={money(avgHourly(shifts.data ?? []))} delta="Average across recorded shifts" icon={<IndianRupee className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Order taker performance</p><p className="text-xs text-ink-400">Orders created, sales, discounts, cancellations and processed refunds for each staff member.</p></div>
        {perf.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          : perf.isError ? <div className="p-5 pt-0"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load performance" description={(perf.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void perf.refetch()}>Retry</Button>} /></div>
            : (perf.data ?? []).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<Users className="h-5 w-5" />} title="No staff orders yet" description="Orders created by staff in this period will be attributed here." /></div>
              : (
                <Table headers={['Team member', 'Orders', 'Sales', 'Avg order', 'Discounts', 'Cancelled', 'Refunds', 'Sales / order']}>
                  {(perf.data ?? []).map((s) => (
                    <tr key={s.userId}>
                      <td className="px-3 py-3"><p className="text-sm font-bold">{s.name}</p><p className="text-[11px] text-ink-400">{s.email}</p></td>
                      <td className="tabular px-3 py-3 text-sm font-bold">{s.orders}</td>
                      <td className="tabular px-3 py-3 text-sm font-extrabold">{money(s.sales)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{money(s.avgOrderValue)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{money(s.discounts)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{s.cancelledOrders}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{money(s.refunds)}</td>
                      <td className="px-3 py-3"><div className="h-1.5 w-24 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className="h-full rounded-full bg-ember-500" style={{ width: `${pct(s.sales, best?.sales ?? 1)}%` }} /></div></td>
                    </tr>
                  ))}
                </Table>
              )}
      </Card>

      <Card className="p-0 sm:p-0">
        <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Shift register</p><p className="text-xs text-ink-400">Clock-in and clock-out times for the active outlet. Open shifts are counted up to the current time.</p></div>
        {shifts.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          : shifts.isError ? <div className="p-5 pt-0"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load shifts" description={(shifts.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void shifts.refetch()}>Retry</Button>} /></div>
            : (shifts.data ?? []).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<Clock3 className="h-5 w-5" />} title="No shifts in this period" description="Staff can clock in and out from the Waiter screen. Shifts appear here once recorded." /></div>
              : (
                <Table headers={['Staff', 'Designation', 'Started', 'Ended', 'Hours', 'Orders', 'Sales', 'Sales / hour']}>
                  {(shifts.data ?? []).map((s) => (
                    <tr key={s.id}>
                      <td className="px-3 py-3"><p className="text-sm font-bold">{s.staffName}</p><p className="font-mono text-[10px] text-ink-400">{s.employeeCode ?? '—'}</p></td>
                      <td className="px-3 py-3 text-xs capitalize text-ink-500">{s.designation ?? '—'}</td>
                      <td className="px-3 py-3 text-xs text-ink-500" title={dateTime(s.startedAt)}>{timeOnly(s.startedAt)} · {shortDay(s.startedAt.slice(0, 10))}</td>
                      <td className="px-3 py-3 text-xs text-ink-500">{s.active ? <Badge tone="success">On shift · {timeOnly(s.startedAt)} open</Badge> : <span title={dateTime(s.endedAt ?? '')}>{timeOnly(s.endedAt ?? '')}</span>}</td>
                      <td className="tabular px-3 py-3 text-sm font-bold">{s.hours.toFixed(2)}</td>
                      <td className="tabular px-3 py-3 text-sm">{s.orderCount}</td>
                      <td className="tabular px-3 py-3 text-sm font-extrabold">{money(s.salesTotal)}</td>
                      <td className="tabular px-3 py-3 text-xs text-ink-500">{s.hours > 0 ? money(s.salesPerHour) : '—'}</td>
                    </tr>
                  ))}
                </Table>
              )}
      </Card>
    </div>
  );
}

function avgHourly(rows: ShiftRow[]): number {
  const hours = rows.reduce((a, r) => a + r.hours, 0);
  const sales = rows.reduce((a, r) => a + r.salesTotal, 0);
  return hours > 0 ? Math.round(sales / hours) : 0;
}
