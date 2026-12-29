import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  AlertTriangle, ArrowUpRight, BellRing, Bot, ChefHat, CircleUser, Clock3, IndianRupee,
  Package, QrCode, RefreshCw, ShoppingBag, Star, Store, Table2, TrendingDown, TrendingUp,
  UtensilsCrossed, Wallet,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, CardHeader, EmptyState, Skeleton, StatCard, StatusPill } from '../../components/ui';
import { api, tokens } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, money, relativeTime, statusLabel, timeOnly } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface Overview {
  scope: { branchId: string | null; allBranches: boolean };
  metrics: {
    todaySales: number; todayOrders: number; todayAov: number; todayTax: number; todayDiscount: number; todayCancelled: number;
    yesterdaySales: number; salesGrowthPercent: number | null;
    activeOrders: number; newOrders: number; preparingOrders: number; readyOrders: number;
    occupiedTables: number; totalTables: number; lowStockCount: number; totalCustomers: number; newCustomers30d: number;
    pendingRequests: number; avgRating: number; ratingCount: number;
  };
  salesTrend: { date: string; orders: number; sales: number }[];
  topItems: { name: string; quantity: number; revenue: number }[];
  paymentSplit: { method: string; count: number; amount: number }[];
  branchBreakdown: { id: string; code: string; name: string; todayOrders: number; todaySales: number; activeOrders: number }[];
  recentOrders: { id: string; orderNo: string; serviceType: string; source: string; status: string; paymentStatus: string; total: number; createdAt: string; customerName: string | null; tableCode: string | null }[];
}

const PIE_COLORS = ['#f97316', '#10b981', '#0ea5e9', '#8b5cf6', '#f59e0b', '#64748b'];
const METHOD_LABELS: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', store_credit: 'Store credit', other: 'Other' };

function ChartTooltip({ active, payload, label, moneyFormat }: { active?: boolean; payload?: { value?: number | string; name?: string; color?: string }[]; label?: string; moneyFormat?: boolean }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-ink-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-ink-700 dark:bg-ink-900">
      {label && <p className="mb-1 font-bold text-ink-500">{label}</p>}
      {payload.map((entry) => (
        <p key={String(entry.name)} className="flex items-center gap-2 font-semibold text-ink-800 dark:text-ink-100">
          <span className="h-2 w-2 rounded-full" style={{ background: entry.color ?? '#f97316' }} />
          {entry.name}: <span className="tabular">{moneyFormat ? money(Number(entry.value ?? 0)) : Number(entry.value ?? 0).toLocaleString('en-IN')}</span>
        </p>
      ))}
    </div>
  );
}

export default function DashboardPage() {
  const { user, me, activeBranchId, hasPerm } = useAuth();
  const queryClient = useQueryClient();
  const branchKey = activeBranchId ?? 'all';

  const overview = useQuery<Overview>({
    queryKey: ['admin-overview', branchKey],
    queryFn: () => api(`/api/admin/overview${activeBranchId ? '' : '?branchId=all'}`),
  });

  const channels = useMemo(() => {
    const list: string[] = ['public'];
    if (activeBranchId) list.push(`branch:${activeBranchId}`);
    if (me?.restaurantId) list.push(`tenant:${me.restaurantId}`);
    return list;
  }, [activeBranchId, me?.restaurantId]);

  useRealtime(tokens.getAccess(), channels, (event) => {
    if (['order.created', 'order.status', 'payment.received', 'waiter.request', 'reservation.created'].includes(event)) {
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    }
  });

  const data = overview.data;
  const m = data?.metrics;
  const trend = (data?.salesTrend ?? []).map((row) => ({ ...row, label: new Date(`${row.date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) }));
  const growth = m?.salesGrowthPercent ?? null;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const pieTotal = (data?.paymentSplit ?? []).reduce((sum, p) => sum + p.amount, 0);

  const quickActions = [
    ...(hasPerm('pos.access') ? [{ to: '/app/pos', label: 'New POS order', desc: 'Take an order or bill a table', icon: <Wallet className="h-5 w-5" />, tone: 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300' }] : []),
    ...(hasPerm('kds.access') ? [{ to: '/app/kds', label: 'Kitchen display', desc: `${m?.activeOrders ?? 0} active tickets in the kitchen`, icon: <ChefHat className="h-5 w-5" />, tone: 'bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300' }] : []),
    ...(hasPerm('table.manage') ? [{ to: '/app/tables', label: 'Tables & QR codes', desc: 'Print QR menus or add tables', icon: <QrCode className="h-5 w-5" />, tone: 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300' }] : []),
    ...(hasPerm('report.view') ? [{ to: '/app/ai', label: 'AI insights', desc: 'Forecasts, menu engineering & assistant', icon: <Bot className="h-5 w-5" />, tone: 'bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300' }] : []),
  ];

  return (
    <>
      <PageHeader
        title={`${greeting}, ${user?.name?.split(' ')[0] ?? 'there'}`}
        subtitle={`Here's what's happening across ${activeBranchId ? 'your outlet' : 'all your outlets'} right now.`}
        actions={<Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', overview.isFetching && 'animate-spin')} />} onClick={() => void overview.refetch()}>Refresh</Button>}
      />

      {overview.isPending ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
          <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-80 w-full lg:col-span-2" /><Skeleton className="h-80 w-full" /></div>
        </div>
      ) : overview.isError || !data || !m ? (
        <Card>
          <EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="We couldn't load your overview"
            description={(overview.error as Error)?.message ?? 'Please try again in a moment.'}
            action={<Button icon={<RefreshCw className="h-4 w-4" />} onClick={() => void overview.refetch()}>Try again</Button>} />
        </Card>
      ) : (
        <div className="space-y-5">
          {/* alert strip */}
          {(m.pendingRequests > 0 || m.lowStockCount > 0 || m.newOrders > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {m.newOrders > 0 && (
                <Link to={hasPerm('kds.access') ? '/app/kds' : '/app/orders'} className="inline-flex items-center gap-1.5 rounded-full bg-ember-100 px-3 py-1.5 text-xs font-bold text-ember-700 transition hover:bg-ember-200 dark:bg-ember-900/40 dark:text-ember-300">
                  <Clock3 className="h-3.5 w-3.5" />{m.newOrders} new order{m.newOrders === 1 ? '' : 's'} waiting to be accepted
                </Link>
              )}
              {m.pendingRequests > 0 && (
                <Link to="/app/requests" className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1.5 text-xs font-bold text-amber-700 transition hover:bg-amber-200 dark:bg-amber-900/40 dark:text-amber-300">
                  <BellRing className="h-3.5 w-3.5" />{m.pendingRequests} guest request{m.pendingRequests === 1 ? '' : 's'} pending
                </Link>
              )}
              {m.lowStockCount > 0 && hasPerm('inventory.manage') && (
                <Link to="/app/inventory" className="inline-flex items-center gap-1.5 rounded-full bg-rose-100 px-3 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-200 dark:bg-rose-900/40 dark:text-rose-300">
                  <Package className="h-3.5 w-3.5" />{m.lowStockCount} ingredient{m.lowStockCount === 1 ? '' : 's'} running low
                </Link>
              )}
            </div>
          )}

          {/* primary metrics */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Today's sales" value={money(m.todaySales)} tone="ember" icon={<IndianRupee className="h-5 w-5" />}
              delta={growth === null ? `Yesterday: ${money(m.yesterdaySales)}` : `${growth >= 0 ? '▲' : '▼'} ${Math.abs(growth)}% vs yesterday (${money(m.yesterdaySales)})`} />
            <StatCard label="Orders today" value={m.todayOrders} tone="sky" icon={<ShoppingBag className="h-5 w-5" />}
              delta={`Avg order ${money(m.todayAov)}${m.todayCancelled ? ` · ${m.todayCancelled} cancelled` : ''}`} />
            <StatCard label="Active orders" value={m.activeOrders} tone="mint" icon={<ChefHat className="h-5 w-5" />}
              delta={`${m.newOrders} new · ${m.preparingOrders} preparing · ${m.readyOrders} ready`} />
            <StatCard label="Tables occupied" value={`${m.occupiedTables}/${m.totalTables}`} tone="rose" icon={<Table2 className="h-5 w-5" />}
              delta={m.totalTables ? `${Math.round((m.occupiedTables / m.totalTables) * 100)}% floor utilisation` : 'No tables configured yet'} />
          </div>

          {/* secondary metrics */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { label: 'Customers', value: m.totalCustomers.toLocaleString('en-IN'), sub: `+${m.newCustomers30d} in 30 days`, icon: <CircleUser className="h-4 w-4" />, to: '/app/crm' },
              { label: 'Avg rating', value: m.ratingCount ? `${m.avgRating} / 5` : '—', sub: m.ratingCount ? `${m.ratingCount} reviews` : 'No feedback yet', icon: <Star className="h-4 w-4" />, to: '/app/crm' },
              { label: 'Today’s tax', value: money(m.todayTax), sub: `Discounts ${money(m.todayDiscount)}`, icon: <IndianRupee className="h-4 w-4" />, to: '/app/reports' },
              { label: 'Pending requests', value: String(m.pendingRequests), sub: m.pendingRequests ? 'Tap to view requests' : 'All caught up', icon: <BellRing className="h-4 w-4" />, to: '/app/requests' },
            ].map((item) => (
              <Link key={item.label} to={item.to} className="card flex items-center gap-3 p-4 transition hover:border-ember-300 dark:hover:border-ember-800">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300">{item.icon}</span>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">{item.label}</p>
                  <p className="tabular truncate font-display text-lg font-extrabold text-ink-900 dark:text-white">{item.value}</p>
                  <p className="truncate text-[11px] text-ink-400">{item.sub}</p>
                </div>
              </Link>
            ))}
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            {/* sales trend */}
            <Card className="lg:col-span-2">
              <CardHeader title="Sales trend" subtitle="Last 14 days of net sales and order volume"
                action={growth !== null ? (
                  <Badge tone={growth >= 0 ? 'success' : 'danger'}>
                    {growth >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}{growth >= 0 ? '+' : ''}{growth}% today
                  </Badge>
                ) : undefined} />
              {trend.length === 0 ? (
                <EmptyState title="No sales recorded yet" description="Orders placed through POS, QR or kiosk will show up here." />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={trend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                      <defs>
                        <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#f97316" stopOpacity={0.35} />
                          <stop offset="100%" stopColor="#f97316" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" className="text-ink-200 dark:text-ink-800" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} stroke="#94a3b8" />
                      <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} stroke="#94a3b8" tickFormatter={(value: number) => `₹${Math.round(value / 100)}`} />
                      <Tooltip content={<ChartTooltip moneyFormat />} />
                      <Area type="monotone" dataKey="sales" name="Sales" stroke="#f97316" strokeWidth={2.5} fill="url(#salesFill)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            {/* payment split */}
            <Card>
              <CardHeader title="Today's payments" subtitle="How guests are paying" />
              {data.paymentSplit.length === 0 ? (
                <EmptyState icon={<Wallet className="h-5 w-5" />} title="No payments yet today" description="Collected payments will be split by method here." />
              ) : (
                <>
                  <div className="h-44 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={data.paymentSplit.map((p) => ({ ...p, name: METHOD_LABELS[p.method] ?? p.method }))} dataKey="amount" nameKey="name" innerRadius={48} outerRadius={72} paddingAngle={3} stroke="none">
                          {data.paymentSplit.map((_, index) => <Cell key={index} fill={PIE_COLORS[index % PIE_COLORS.length]} />)}
                        </Pie>
                        <Tooltip content={<ChartTooltip moneyFormat />} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <ul className="mt-2 space-y-2">
                    {data.paymentSplit.map((p, index) => (
                      <li key={p.method} className="flex items-center justify-between gap-2 text-sm">
                        <span className="flex items-center gap-2 font-semibold text-ink-700 dark:text-ink-200">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ background: PIE_COLORS[index % PIE_COLORS.length] }} />
                          {METHOD_LABELS[p.method] ?? p.method}<span className="text-xs font-normal text-ink-400">· {p.count}</span>
                        </span>
                        <span className="flex items-center gap-2"><span className="tabular font-bold">{money(p.amount)}</span><span className="w-9 text-right text-xs text-ink-400">{pieTotal ? Math.round((p.amount / pieTotal) * 100) : 0}%</span></span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            {/* recent orders */}
            <Card className="lg:col-span-2">
              <CardHeader title="Recent orders" subtitle="Latest tickets across channels"
                action={<Link to="/app/orders" className="text-xs font-bold text-ember-600 hover:text-ember-700">View all →</Link>} />
              {data.recentOrders.length === 0 ? (
                <EmptyState icon={<ShoppingBag className="h-5 w-5" />} title="No orders yet" description="Take your first order from the POS or share a table QR code."
                  action={hasPerm('pos.access') ? <Link to="/app/pos"><Button icon={<Wallet className="h-4 w-4" />}>Open POS</Button></Link> : undefined} />
              ) : (
                <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                  {data.recentOrders.map((order) => (
                    <li key={order.id} className="flex items-center gap-3 py-3">
                      <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-xl',
                        order.source === 'qr' ? 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300' : order.source === 'kiosk' ? 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300' : 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300')}>
                        {order.source === 'qr' ? <QrCode className="h-4 w-4" /> : order.source === 'kiosk' ? <Store className="h-4 w-4" /> : <UtensilsCrossed className="h-4 w-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-ink-900 dark:text-white">{order.orderNo}
                          <span className="ml-2 text-xs font-medium text-ink-400">{order.tableCode ? `Table ${order.tableCode}` : order.customerName || statusLabel(order.serviceType)}</span>
                        </p>
                        <p className="text-[11px] font-medium text-ink-400">{statusLabel(order.source)} · {relativeTime(order.createdAt)} · {timeOnly(order.createdAt)}</p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="tabular text-sm font-extrabold text-ink-900 dark:text-white">{money(order.total)}</span>
                        <StatusPill status={order.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* top items */}
            <Card>
              <CardHeader title="Top dishes" subtitle="Best sellers · last 30 days" />
              {data.topItems.length === 0 ? (
                <EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="No dish sales yet" description="Your bestsellers will be ranked here automatically." />
              ) : (
                <ul className="space-y-3">
                  {data.topItems.map((item, index) => {
                    const max = data.topItems[0]?.quantity || 1;
                    return (
                      <li key={item.name}>
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-lg text-[11px] font-black', index === 0 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300')}>{index + 1}</span>
                            <span className="truncate font-semibold text-ink-800 dark:text-ink-100">{item.name}</span>
                          </span>
                          <span className="shrink-0 text-xs font-bold text-ink-500">{item.quantity} sold</span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className="h-full rounded-full bg-gradient-to-r from-ember-400 to-ember-600" style={{ width: `${Math.max(6, (item.quantity / max) * 100)}%` }} /></div>
                          <span className="tabular w-16 text-right text-[11px] font-semibold text-ink-400">{money(item.revenue)}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>

          {/* branch breakdown */}
          {data.branchBreakdown.length > 1 && (
            <Card>
              <CardHeader title="Outlet performance today" subtitle="Compare sales and live load across branches" />
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {data.branchBreakdown.map((branch) => (
                  <div key={branch.id} className="rounded-2xl border border-ink-200/70 p-4 dark:border-ink-800">
                    <div className="flex items-start justify-between gap-2">
                      <div><p className="font-display text-base font-bold text-ink-900 dark:text-white">{branch.name}</p><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Outlet {branch.code}</p></div>
                      <Badge tone={branch.activeOrders > 0 ? 'warning' : 'success'}>{branch.activeOrders} live</Badge>
                    </div>
                    <div className="mt-3 flex items-end justify-between">
                      <div><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Sales today</p><p className="tabular font-display text-2xl font-extrabold text-ink-900 dark:text-white">{money(branch.todaySales)}</p></div>
                      <p className="text-xs font-semibold text-ink-500">{branch.todayOrders} orders</p>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* quick actions */}
          {quickActions.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {quickActions.map((action) => (
                <Link key={action.to} to={action.to} className="card group flex items-center gap-3 p-4 transition hover:-translate-y-0.5 hover:border-ember-300 hover:shadow-lg dark:hover:border-ember-800">
                  <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-xl', action.tone)}>{action.icon}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-ink-900 dark:text-white">{action.label}</p>
                    <p className="truncate text-xs text-ink-500">{action.desc}</p>
                  </div>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-ink-300 transition group-hover:text-ember-500" />
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
