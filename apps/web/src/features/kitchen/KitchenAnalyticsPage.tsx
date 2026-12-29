import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlarmClock, BarChart3, CheckCircle2, ChefHat, Clock3, RefreshCw, Timer, XCircle } from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, CardHeader, EmptyState, Skeleton, StatCard, Table } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx } from '../../lib/format';

interface StationPerf { id: string; name: string; code: string; orders: number; items_served: number; avg_prep_minutes: string | number }
interface DishPerf { name: string; quantity: number; avg_prep_minutes: string | number }
interface PeakHour { hour: number; orders: number }
interface KitchenAnalytics {
  windowDays: number;
  avgPrepMinutes: number;
  delayedOrders: number;
  completed: number;
  cancelled: number;
  stationPerformance: StationPerf[];
  dishPerformance: DishPerf[];
  peakHours: PeakHour[];
}

const formatHour = (hour: number) => {
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h} ${suffix}`;
};

function ChartTip({ active, payload, label, unit }: { active?: boolean; payload?: { value?: number | string; name?: string; color?: string }[]; label?: string; unit?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-ink-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-ink-700 dark:bg-ink-900">
      {label && <p className="mb-1 font-bold text-ink-500">{label}</p>}
      {payload.map((entry) => (
        <p key={String(entry.name)} className="flex items-center gap-2 font-semibold text-ink-800 dark:text-ink-100">
          <span className="h-2 w-2 rounded-full" style={{ background: entry.color ?? '#f97316' }} />{entry.name}: <span className="tabular">{Number(entry.value ?? 0).toFixed(unit === 'min' ? 1 : 0)}{unit === 'min' ? ' min' : ''}</span>
        </p>
      ))}
    </div>
  );
}

export default function KitchenAnalyticsPage() {
  const { activeBranchId, branches } = useAuth();
  const query = useQuery<KitchenAnalytics>({
    queryKey: ['kitchen-analytics', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/kitchen/analytics'),
  });
  const data = query.data;
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';

  const peak = (data?.peakHours ?? []).map((row) => ({ ...row, label: formatHour(row.hour) }));
  const peakMax = peak.reduce((max, row) => (row.orders > max.orders ? row : max), { hour: 0, orders: 0, label: '—' });
  const stationRows = (data?.stationPerformance ?? []).map((row) => ({ ...row, avg: Math.round(Number(row.avg_prep_minutes ?? 0) * 10) / 10 }));
  const dishRows = (data?.dishPerformance ?? []).map((row) => ({ ...row, avg: Math.round(Number(row.avg_prep_minutes ?? 0) * 10) / 10 }));
  const totalFinished = (data?.completed ?? 0) + (data?.cancelled ?? 0);
  const completionRate = totalFinished ? Math.round(((data?.completed ?? 0) / totalFinished) * 100) : 0;

  return (
    <>
      <PageHeader title="Kitchen analytics" subtitle={`Prep speed, station load and peak hours for ${branchName} · last ${data?.windowDays ?? 30} days`}
        actions={<Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>} />

      {query.isPending ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
          <div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-80 w-full" /><Skeleton className="h-80 w-full" /></div>
        </div>
      ) : query.isError || !data ? (
        <Card><EmptyState icon={<BarChart3 className="h-5 w-5" />} title="Could not load kitchen analytics" description={(query.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
      ) : (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Average prep time" value={`${data.avgPrepMinutes} min`} icon={<Timer className="h-5 w-5" />} tone="ember" delta="Accepted → ready / served" />
            <StatCard label="Delayed orders" value={data.delayedOrders} icon={<AlarmClock className="h-5 w-5" />} tone="rose" delta="Took longer than estimated" />
            <StatCard label="Completed" value={data.completed} icon={<CheckCircle2 className="h-5 w-5" />} tone="mint" delta={`${completionRate}% of finished tickets`} />
            <StatCard label="Cancelled" value={data.cancelled} icon={<XCircle className="h-5 w-5" />} tone="sky" delta={`${totalFinished} tickets finished in ${data.windowDays} days`} />
          </div>

          <div className="grid gap-5 lg:grid-cols-5">
            <Card className="lg:col-span-3">
              <CardHeader title="Peak kitchen hours" subtitle="When orders arrive — plan prep and staffing around these windows"
                action={peakMax.orders > 0 ? <Badge tone="ember"><Clock3 className="h-3.5 w-3.5" />Busiest: {peakMax.label}</Badge> : undefined} />
              {peak.length === 0 || peakMax.orders === 0 ? (
                <EmptyState icon={<Clock3 className="h-5 w-5" />} title="No order volume yet" description="Peak hours appear once orders start flowing through the kitchen." />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={peak} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" className="text-ink-200 dark:text-ink-800" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} stroke="#94a3b8" interval={1} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} stroke="#94a3b8" />
                      <Tooltip cursor={{ fill: 'rgba(249,115,22,0.08)' }} content={<ChartTip />} />
                      <Bar dataKey="orders" name="Orders" radius={[6, 6, 0, 0]}>
                        {peak.map((row) => <Cell key={row.hour} fill={row.hour === peakMax.hour ? '#e0560b' : '#fb923c'} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            <Card className="lg:col-span-2 p-0 sm:p-0">
              <div className="p-5 pb-2"><CardHeader title="Average prep by dish" subtitle="Slowest dishes first" className="mb-0" /></div>
              {dishRows.length === 0 ? (
                <div className="p-5"><EmptyState icon={<ChefHat className="h-5 w-5" />} title="No dish data yet" description="Dish timings are tracked as items are prepared." /></div>
              ) : (
                <div className="max-h-80 overflow-y-auto">
                  <Table headers={['Dish', 'Qty', 'Avg prep']}>
                    {[...dishRows].sort((a, b) => b.avg - a.avg).map((dish) => (
                      <tr key={dish.name}>
                        <td className="px-3 py-2.5 text-sm font-semibold text-ink-800 dark:text-ink-100">{dish.name}</td>
                        <td className="tabular px-3 py-2.5 text-sm text-ink-500">{dish.quantity}</td>
                        <td className="px-3 py-2.5"><Badge tone={dish.avg > 20 ? 'danger' : dish.avg > 12 ? 'warning' : 'success'}>{dish.avg} min</Badge></td>
                      </tr>
                    ))}
                  </Table>
                </div>
              )}
            </Card>
          </div>

          <Card className="p-0 sm:p-0">
            <div className="p-5 pb-3"><CardHeader title="Station performance" subtitle="Throughput and average preparation speed for every kitchen station" className="mb-0" /></div>
            {stationRows.length === 0 ? (
              <div className="p-5"><EmptyState icon={<ChefHat className="h-5 w-5" />} title="No stations configured" description="Add kitchen stations to route dishes and measure station-level speed." /></div>
            ) : (
              <Table headers={['Station', 'Code', 'Orders', 'Items served', 'Avg prep time', 'Load']}>
                {stationRows.map((station) => {
                  const maxOrders = Math.max(1, ...stationRows.map((s) => s.orders));
                  return (
                    <tr key={station.id}>
                      <td className="px-3 py-3 text-sm font-bold text-ink-900 dark:text-white">{station.name}</td>
                      <td className="px-3 py-3"><Badge tone="neutral">{station.code}</Badge></td>
                      <td className="tabular px-3 py-3 text-sm text-ink-600 dark:text-ink-300">{station.orders}</td>
                      <td className="tabular px-3 py-3 text-sm text-ink-600 dark:text-ink-300">{station.items_served}</td>
                      <td className="px-3 py-3"><Badge tone={station.avg > 20 ? 'danger' : station.avg > 12 ? 'warning' : 'success'}>{station.avg} min</Badge></td>
                      <td className="px-3 py-3">
                        <div className="h-2 w-28 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className="h-full rounded-full bg-gradient-to-r from-ember-400 to-ember-600" style={{ width: `${Math.max(4, (station.orders / maxOrders) * 100)}%` }} /></div>
                      </td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
