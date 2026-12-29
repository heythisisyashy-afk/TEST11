import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle, Bike, Check, CheckCircle2, Clock3, MapPin, PackageCheck, Phone, RefreshCw, Store, Truck, Wifi, WifiOff, X,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Skeleton, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { cx, dateTime, money } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface TimelineStep {
  status: string;
  label: string;
  at: string | null;
  done: boolean;
}

interface TrackedDelivery {
  id: string;
  orderNo: string;
  customerName: string | null;
  phone: string;
  addressText: string;
  landmark: string | null;
  deliveryCharge: number;
  status: string;
  statusLabel: string;
  partnerName: string | null;
  partnerPhone: string | null;
  createdAt: string;
  assignedAt: string | null;
  pickedAt: string | null;
  deliveredAt: string | null;
}

interface TrackedOrder {
  id: string;
  orderNo: string;
  status: string;
  paymentStatus: string;
  totals: { subtotal: number; discount: number; taxable: number; tax: number; serviceCharge: number; rounding: number; total: number };
  lines: { name: string; variantName: string | null; quantity: number; lineTotal: number }[];
}

interface TrackResponse {
  delivery: TrackedDelivery;
  status: string;
  statusLabel: string;
  timeline: TimelineStep[];
  etaMinutes: number | null;
  order: TrackedOrder | null;
  restaurant: { name: string; phone: string | null };
  branch: { name: string; code: string };
}

const ACTIVE_STATUSES = ['pending', 'assigned', 'picked_up', 'on_the_way'];

function headline(status: string, restaurantName: string): { title: string; body: string } {
  switch (status) {
    case 'pending':
      return { title: 'Order received', body: `${restaurantName} has your order and the kitchen is getting started.` };
    case 'assigned':
      return { title: 'Your rider is on the case', body: 'A delivery partner has been assigned and will pick up your order shortly.' };
    case 'picked_up':
      return { title: 'Picked up from the kitchen', body: 'Your order is packed and leaving the restaurant — sit tight.' };
    case 'on_the_way':
      return { title: 'On the way to you', body: 'Your food is heading your way. Keep your phone nearby.' };
    case 'delivered':
      return { title: 'Delivered — enjoy!', body: 'Your order has arrived. We hope every bite hits the spot.' };
    case 'cancelled':
      return { title: 'Order cancelled', body: 'This delivery was cancelled. If you were charged, a refund will follow the restaurant’s policy.' };
    default:
      return { title: 'Tracking your order', body: 'Live status updates will appear here.' };
  }
}

export default function DeliveryTrackingPage() {
  const { token } = useParams<{ token: string }>();
  const { toast } = useToast();
  const [liveStatus, setLiveStatus] = useState<string | null>(null);

  const query = useQuery<TrackResponse>({
    queryKey: ['delivery-track', token],
    enabled: Boolean(token),
    retry: false,
    queryFn: () => api<TrackResponse>(`/api/delivery/track/${encodeURIComponent(token ?? '')}`, { auth: false }),
  });

  const socketStatus = useRealtime(token || null, token ? [`delivery:${token}`, 'public'] : [], (event) => {
    if (event === 'delivery.updated' || event === 'delivery.created') {
      setLiveStatus(null);
      void query.refetch();
    }
  });

  const data = query.data;
  const status = liveStatus ?? data?.status ?? 'pending';
  const timeline = useMemo<TimelineStep[]>(() => data?.timeline ?? [], [data?.timeline]);
  const isActive = ACTIVE_STATUSES.includes(status);

  if (!token) {
    return (
      <div className="mx-auto min-h-screen max-w-lg px-4 py-16">
        <EmptyState
          icon={<Truck className="h-5 w-5" />}
          title="No delivery link found"
          description="Open the tracking link shared with your order confirmation to follow your delivery live."
          action={<Link to="/"><Button>Go to homepage</Button></Link>}
        />
      </div>
    );
  }

  if (query.isPending) {
    return (
      <div className="min-h-screen bg-ink-50 pb-16 dark:bg-ink-950">
        <header className="border-b border-ink-200/70 bg-white dark:border-ink-800 dark:bg-ink-950">
          <div className="mx-auto max-w-3xl px-4 py-3"><Skeleton className="h-9 w-32" /></div>
        </header>
        <div className="mx-auto max-w-3xl space-y-5 px-4 pt-6">
          <Skeleton className="h-52 w-full rounded-3xl" />
          <Skeleton className="h-72 w-full rounded-3xl" />
          <Skeleton className="h-48 w-full rounded-3xl" />
        </div>
      </div>
    );
  }

  if (query.isError || !data) {
    return (
      <div className="mx-auto min-h-screen max-w-lg px-4 py-16">
        <EmptyState
          icon={<AlertCircle className="h-5 w-5" />}
          title="We could not find this delivery"
          description={(query.error as Error)?.message ?? 'This tracking link may be incorrect or no longer active.'}
          action={<Button icon={<RefreshCw className="h-4 w-4" />} onClick={() => void query.refetch()}>Try again</Button>}
        />
      </div>
    );
  }

  const d = data.delivery;
  const head = headline(status, data.restaurant.name);
  const order = data.order;
  const stepIndex = Math.max(0, ['pending', 'assigned', 'picked_up', 'on_the_way', 'delivered'].indexOf(status));
  const progressStatuses = ['pending', 'assigned', 'picked_up', 'on_the_way', 'delivered'];

  return (
    <div className="min-h-screen bg-ink-50 pb-16 dark:bg-ink-950">
      <header className="sticky top-0 z-30 border-b border-ink-200/70 bg-white/90 backdrop-blur dark:border-ink-800 dark:bg-ink-950/90">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="font-display text-lg font-black tracking-tight">Restro<span className="text-ember-500">OS</span></Link>
          <span className="flex items-center gap-1.5 text-xs font-semibold text-ink-500">
            {socketStatus === 'open' ? <Wifi className="h-4 w-4 text-mint-600" /> : <WifiOff className="h-4 w-4 text-ink-400" />}
            {socketStatus === 'open' ? 'Live updates on' : socketStatus === 'connecting' ? 'Reconnecting…' : isActive ? 'Updates paused' : 'Final status'}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 pt-6">
        {/* hero */}
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-ink-900 via-ink-800 to-ember-900 p-6 text-white shadow-soft">
          <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-ember-500/30 blur-3xl" />
          <div className="relative">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-[.18em] text-ember-200">Delivery tracking</p>
                <h1 className="mt-1 font-display text-2xl font-extrabold sm:text-3xl">{head.title}</h1>
                <p className="mt-1.5 max-w-md text-sm leading-relaxed text-white/70">{head.body}</p>
              </div>
              <span className={cx(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold',
                status === 'delivered' ? 'bg-mint-500 text-white' : status === 'cancelled' ? 'bg-rose-500 text-white' : 'bg-white/15 text-white',
              )}>
                {status === 'delivered' ? <CheckCircle2 className="h-3.5 w-3.5" /> : status === 'cancelled' ? <X className="h-3.5 w-3.5" /> : <Truck className="h-3.5 w-3.5" />}
                {data.statusLabel}
              </span>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="rounded-2xl bg-white/10 p-3.5 backdrop-blur">
                <Clock3 className="h-4 w-4 text-ember-300" />
                <p className="mt-2 text-[10px] uppercase tracking-wide text-white/55">Estimated arrival</p>
                <p className="font-display text-lg font-extrabold">{data.etaMinutes ? `~${data.etaMinutes} min` : status === 'delivered' ? 'Arrived' : status === 'cancelled' ? '—' : 'Confirming'}</p>
              </div>
              <div className="rounded-2xl bg-white/10 p-3.5 backdrop-blur">
                <PackageCheck className="h-4 w-4 text-ember-300" />
                <p className="mt-2 text-[10px] uppercase tracking-wide text-white/55">Order</p>
                <p className="truncate font-display text-lg font-extrabold">{d.orderNo}</p>
              </div>
              <div className="col-span-2 rounded-2xl bg-white/10 p-3.5 backdrop-blur sm:col-span-1">
                <Store className="h-4 w-4 text-ember-300" />
                <p className="mt-2 text-[10px] uppercase tracking-wide text-white/55">From</p>
                <p className="truncate font-display text-lg font-extrabold">{data.restaurant.name}</p>
                <p className="truncate text-[11px] text-white/55">{data.branch.name}</p>
              </div>
            </div>

            {status !== 'cancelled' && (
              <div className="mt-5">
                <div className="flex gap-1.5">
                  {progressStatuses.map((s, i) => (
                    <div key={s} className={cx('h-1.5 flex-1 rounded-full transition-all', i <= stepIndex ? 'bg-gradient-to-r from-amber-300 to-ember-400' : 'bg-white/15')} />
                  ))}
                </div>
                <div className="mt-1.5 flex justify-between text-[10px] font-semibold text-white/55">
                  <span>Placed</span><span>Assigned</span><span>Picked up</span><span>On the way</span><span>Delivered</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {status === 'cancelled' && (
          <Card className="border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30">
            <p className="flex items-start gap-2 text-sm font-semibold text-rose-700 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />This delivery was cancelled. If you have questions about a charge, call {data.restaurant.name} at {data.restaurant.phone ?? 'the restaurant'}.
            </p>
          </Card>
        )}

        {/* rider */}
        {(d.partnerName || status === 'pending') && status !== 'cancelled' && (
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="grid h-12 w-12 place-items-center rounded-2xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><Bike className="h-6 w-6" /></span>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Your delivery partner</p>
                  <p className="text-sm font-extrabold">{d.partnerName ?? 'Assigning a rider…'}</p>
                  {d.partnerName && <p className="text-[11px] text-ink-400">{d.partnerPhone ?? 'Contact via the restaurant'}</p>}
                </div>
              </div>
              {d.partnerPhone && (
                <a href={`tel:${d.partnerPhone}`}><Button variant="outline" icon={<Phone className="h-4 w-4" />}>Call rider</Button></a>
              )}
            </div>
            {!d.partnerName && (
              <p className="mt-3 rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-500 dark:bg-ink-950">The restaurant is arranging a rider for your order. This usually takes just a couple of minutes.</p>
            )}
          </Card>
        )}

        {/* timeline */}
        {timeline.length > 0 && (
          <Card>
            <h2 className="font-display text-lg font-bold">Progress</h2>
            <p className="text-xs text-ink-400">Placed {dateTime(d.createdAt)}</p>
            <ol className="mt-5">
              {timeline.map((step, index) => (
                <li key={`${step.status}-${index}`} className="flex gap-4">
                  <div className="flex flex-col items-center">
                    <span className={cx(
                      'grid h-9 w-9 shrink-0 place-items-center rounded-full border-2 text-white',
                      step.done
                        ? step.status === 'cancelled' ? 'border-rose-500 bg-rose-500' : step.status === 'on_the_way' || step.status === 'picked_up' ? 'border-ember-500 bg-ember-500' : 'border-mint-500 bg-mint-500'
                        : 'border-ink-300 bg-white dark:border-ink-700 dark:bg-ink-900',
                      step.status === status && 'ring-4 ring-ember-500/15',
                    )}>
                      {step.done ? (step.status === 'cancelled' ? <X className="h-4 w-4" /> : step.status === 'on_the_way' ? <Bike className="h-4 w-4" /> : <Check className="h-4 w-4" />) : <span className="h-2 w-2 rounded-full bg-ink-300 dark:bg-ink-600" />}
                    </span>
                    {index < timeline.length - 1 && <span className={cx('my-1 w-0.5 flex-1', step.done ? 'bg-ember-400' : 'bg-ink-200 dark:bg-ink-800')} />}
                  </div>
                  <div className={cx('pb-6 pt-1.5', index === timeline.length - 1 && 'pb-0')}>
                    <p className={cx('text-sm font-bold', step.done ? 'text-ink-900 dark:text-white' : 'text-ink-400')}>{step.label}</p>
                    {step.at && <p className="mt-0.5 text-xs text-ink-400">{dateTime(step.at)}</p>}
                    {step.status === status && status !== 'delivered' && status !== 'cancelled' && <p className="mt-0.5 text-[11px] font-semibold text-ember-600 dark:text-ember-400">Happening now</p>}
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        )}

        {/* items */}
        {order && (
          <Card>
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold">Your order</h2>
              <div className="flex items-center gap-2">
                <Badge tone={order.paymentStatus === 'paid' ? 'success' : 'warning'}>{order.paymentStatus === 'paid' ? 'Paid' : order.paymentStatus === 'refunded' ? 'Refunded' : 'Pay on delivery'}</Badge>
              </div>
            </div>
            <ul className="mt-4 divide-y divide-ink-100 dark:divide-ink-800">
              {order.lines.map((line, i) => (
                <li key={`${line.name}-${i}`} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-ink-800 dark:text-ink-100"><span className="font-extrabold">{line.quantity} ×</span> {line.name}</p>
                    {line.variantName && <p className="text-xs text-ink-400">{line.variantName}</p>}
                  </div>
                  <span className="tabular shrink-0 text-sm font-bold">{money(line.lineTotal)}</span>
                </li>
              ))}
            </ul>
            <dl className="mt-2 space-y-1.5 border-t border-ink-200 pt-3 text-sm dark:border-ink-800">
              <div className="flex justify-between text-ink-500"><dt>Subtotal</dt><dd className="tabular text-ink-800 dark:text-ink-100">{money(order.totals.subtotal)}</dd></div>
              {order.totals.discount > 0 && <div className="flex justify-between text-mint-600 dark:text-mint-400"><dt>Discount</dt><dd className="tabular">− {money(order.totals.discount)}</dd></div>}
              {order.totals.tax > 0 && <div className="flex justify-between text-ink-500"><dt>Taxes</dt><dd className="tabular text-ink-800 dark:text-ink-100">{money(order.totals.tax)}</dd></div>}
              {order.totals.serviceCharge > 0 && <div className="flex justify-between text-ink-500"><dt>Service charge</dt><dd className="tabular text-ink-800 dark:text-ink-100">{money(order.totals.serviceCharge)}</dd></div>}
              {order.totals.rounding !== 0 && <div className="flex justify-between text-ink-500"><dt>Round off</dt><dd className="tabular text-ink-800 dark:text-ink-100">{money(order.totals.rounding)}</dd></div>}
              <div className="flex items-center justify-between border-t border-ink-200 pt-2.5 dark:border-ink-800">
                <dt className="font-display text-base font-extrabold">Total</dt>
                <dd className="tabular font-display text-xl font-extrabold">{money(order.totals.total)}</dd>
              </div>
              {d.deliveryCharge > 0 && <p className="text-right text-[11px] text-ink-400">Includes {money(d.deliveryCharge)} delivery charge</p>}
            </dl>
          </Card>
        )}

        {/* address */}
        <Card>
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><MapPin className="h-5 w-5" /></span>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Delivering to</p>
              <p className="mt-0.5 text-sm font-extrabold">{d.customerName || 'Guest'}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{d.addressText}</p>
              {d.landmark && <p className="mt-0.5 text-[11px] text-ink-400">Landmark: {d.landmark}</p>}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-3 text-xs text-ink-500 dark:border-ink-800">
            <span>Need help with this order?</span>
            {data.restaurant.phone
              ? <a href={`tel:${data.restaurant.phone}`}><Button size="sm" variant="outline" icon={<Phone className="h-3.5 w-3.5" />}>Call {data.restaurant.name}</Button></a>
              : <span className="font-semibold text-ink-600 dark:text-ink-300">{data.restaurant.name}</span>}
          </div>
        </Card>

        <p className="text-center text-[11px] text-ink-400">
          Powered by RestroOS · <button className="font-semibold text-ember-600 hover:underline" onClick={() => { void query.refetch(); toast('Refreshed', 'Tracking status is up to date.'); }}>Refresh status</button>
        </p>
      </main>
    </div>
  );
}
