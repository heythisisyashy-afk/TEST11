import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ORDER_STATUSES, type MoneyBreakdown, type OrderStatus } from '@restro/shared';
import {
  AlertCircle, ArrowLeft, BellRing, Check, Clock3, MapPin, PackageCheck,
  QrCode, RefreshCw, Send, Utensils, Wifi, WifiOff,
} from 'lucide-react';
import {
  Badge, Button, Card, EmptyState, Field, Modal, Skeleton, StatusPill, Textarea, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { cx, dateTime, money, statusLabel } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface TimelineStep {
  status: string;
  label?: string;
  at?: string | null;
  done?: boolean;
}

interface TrackingData {
  id?: string;
  publicId?: string;
  orderNo?: string;
  status: OrderStatus | string;
  estimateMinutes?: number;
  eta?: string | null;
  timeline?: TimelineStep[];
  lines?: {
    id: string;
    name: string;
    variantName?: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    status?: string;
  }[];
  items?: {
    id: string;
    name: string;
    variantName?: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    status?: string;
  }[];
  totals?: MoneyBreakdown;
  tableCode?: string | null;
  paymentStatus?: string;
  createdAt?: string;
}

const REQUEST_TYPES = ['water', 'cutlery', 'tissues', 'assistance', 'bill', 'general'] as const;

function buildTimeline(status: string, steps?: TimelineStep[]): TimelineStep[] {
  if (steps && steps.length) return steps;
  if (status === 'cancelled') return [{ status: 'new', label: 'Placed' }, { status: 'cancelled', label: 'Cancelled' }];
  const sequence: OrderStatus[] = ORDER_STATUSES.filter((s) => s !== 'cancelled');
  const currentIndex = Math.max(0, sequence.indexOf(status as OrderStatus));
  return sequence.slice(0, currentIndex + 1).map((s) => ({ status: s, label: statusLabel(s), done: true }));
}

function Timeline({ steps, current }: { steps: TimelineStep[]; current: string }) {
  const currentIndex = steps.findIndex((s) => s.status === current);
  return (
    <ol className="space-y-0">
      {steps.map((step, index) => {
        const done = step.done ?? (currentIndex >= 0 && index <= currentIndex);
        const active = step.status === current;
        return (
          <li key={`${step.status}-${index}`} className="flex gap-4">
            <div className="flex flex-col items-center">
              <span className={cx(
                'grid h-9 w-9 shrink-0 place-items-center rounded-full border-2',
                done ? 'border-mint-500 bg-mint-500 text-white' : 'border-ink-300 bg-white text-ink-400 dark:border-ink-700 dark:bg-ink-900',
                active && 'ring-4 ring-mint-500/20',
              )}>
                {done ? <Check className="h-4 w-4" /> : <span className="h-2 w-2 rounded-full bg-current" />}
              </span>
              {index < steps.length - 1 && <span className={cx('my-1 w-0.5 flex-1', done ? 'bg-mint-500' : 'bg-ink-200 dark:bg-ink-800')} />}
            </div>
            <div className={cx('pb-6 pt-1.5', active && 'font-bold text-ink-900 dark:text-white')}>
              <p className="text-sm font-semibold text-ink-800 dark:text-ink-100">{step.label ?? statusLabel(step.status)}</p>
              {step.at && <p className="mt-0.5 text-xs text-ink-400">{dateTime(step.at)}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default function OrderTrackingPage() {
  const { token: pathToken } = useParams<{ token: string }>();
  const [search] = useSearchParams();
  const { toast } = useToast();
  const token = pathToken ?? search.get('token') ?? search.get('orderId') ?? '';
  const qrToken = search.get('qr') ?? search.get('qrToken') ?? '';
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [liveEta, setLiveEta] = useState<number | null>(null);
  const [waiterOpen, setWaiterOpen] = useState(false);
  const [requestType, setRequestType] = useState<string>(REQUEST_TYPES[0]);
  const [note, setNote] = useState('');

  const tracking = useQuery<TrackingData>({
    queryKey: ['customer-tracking', token],
    enabled: Boolean(token),
    queryFn: async () => {
      const data = await api<TrackingData>(`/api/customer/orders/${encodeURIComponent(token)}/tracking`, {
        auth: false,
        qrToken: qrToken || token,
        headers: { 'x-order-token': token },
      });
      return data;
    },
  });

  const data = tracking.data;
  const orderId = data?.id ?? data?.publicId ?? token;
  const socketStatus = useRealtime(token || null, orderId ? [`order:${orderId}`, 'public'] : [], (event, payload) => {
    if (event === 'order.status' || event === 'order.created' || event === 'item.status') {
      const p = payload as { status?: string; order?: { status?: string }; estimateMinutes?: number; eta?: number } | null;
      const status = p?.status ?? p?.order?.status;
      if (status) setLiveStatus(status);
      const eta = p?.estimateMinutes ?? p?.eta;
      if (typeof eta === 'number') setLiveEta(eta);
      void tracking.refetch();
    }
  });

  const status = liveStatus ?? data?.status ?? 'new';
  const estimate = liveEta ?? data?.estimateMinutes ?? null;
  const lines = data?.lines ?? data?.items ?? [];
  const timeline = useMemo(() => buildTimeline(status, data?.timeline), [status, data?.timeline]);

  const waiterRequest = useMutation({
    mutationFn: async () => {
      await api('/api/customer/requests', {
        method: 'POST',
        auth: false,
        qrToken,
        body: { requestType, note: note.trim() || null },
      });
    },
    onSuccess: () => { setWaiterOpen(false); setNote(''); toast('Request sent', 'A team member has been notified.'); },
    onError: (error: Error) => toast('Could not send request', error.message, 'error'),
  });

  if (!token) {
    return (
      <div className="mx-auto min-h-screen max-w-2xl px-4 py-16">
        <EmptyState
          title="No order link found"
          description="Open the tracking link from your order confirmation or scan the QR code on your table again."
          icon={<QrCode className="h-5 w-5" />}
          action={<Link to="/"><Button>Back to home</Button></Link>}
        />
      </div>
    );
  }

  if (tracking.isPending) {
    return (
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-10">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (tracking.isError) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <EmptyState
          title="We could not load this order"
          description={(tracking.error as Error)?.message ?? 'Check the link and try again.'}
          icon={<AlertCircle className="h-5 w-5" />}
          action={<Button icon={<RefreshCw className="h-4 w-4" />} onClick={() => void tracking.refetch()}>Try again</Button>}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-ink-50 pb-16 dark:bg-ink-950">
      <header className="sticky top-0 z-30 border-b border-ink-200/70 bg-white/90 backdrop-blur dark:border-ink-800 dark:bg-ink-950/90">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <Link to={qrToken ? `/m/${qrToken}` : '/'}><Button variant="ghost" size="sm" icon={<ArrowLeft className="h-4 w-4" />}>Back</Button></Link>
          <span className="flex items-center gap-1.5 text-xs font-semibold text-ink-500">
            {socketStatus === 'open' ? <Wifi className="h-4 w-4 text-mint-600" /> : <WifiOff className="h-4 w-4 text-ink-400" />}
            {socketStatus === 'open' ? 'Live updates on' : socketStatus === 'connecting' ? 'Reconnecting…' : 'Updates paused'}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 pt-6">
        <div className="overflow-hidden rounded-3xl bg-gradient-to-br from-ink-900 to-ember-900 p-6 text-white shadow-soft">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.18em] text-ember-200">Order tracking</p>
              <h1 className="mt-1 font-display text-3xl font-extrabold">{data?.orderNo ?? `#${token}`}</h1>
              <p className="mt-1 text-sm text-ink-300">Placed {dateTime(data?.createdAt)}</p>
            </div>
            <StatusPill status={status} />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-white/10 p-4 backdrop-blur">
              <Clock3 className="h-5 w-5 text-ember-300" />
              <p className="mt-2 text-xs uppercase tracking-wide text-ink-300">Estimated time</p>
              <p className="font-display text-xl font-extrabold">{estimate ? `~${estimate} min` : 'Confirmed shortly'}</p>
            </div>
            <div className="rounded-2xl bg-white/10 p-4 backdrop-blur">
              <PackageCheck className="h-5 w-5 text-ember-300" />
              <p className="mt-2 text-xs uppercase tracking-wide text-ink-300">Current stage</p>
              <p className="font-display text-xl font-extrabold capitalize">{statusLabel(status)}</p>
            </div>
          </div>
          {data?.tableCode && (
            <p className="mt-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold"><MapPin className="h-3.5 w-3.5" />{data.tableCode}</p>
          )}
        </div>

        {status === 'cancelled' && (
          <Card className="border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30">
            <p className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-300"><AlertCircle className="h-4 w-4" />This order was cancelled. Please see the team at your table for help.</p>
          </Card>
        )}

        <Card>
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">Progress</h2>
          <div className="mt-5"><Timeline steps={timeline} current={status} /></div>
        </Card>

        <Card>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">Your order</h2>
            <Badge tone="neutral">{lines.length} {lines.length === 1 ? 'item' : 'items'}</Badge>
          </div>
          {lines.length === 0 ? (
            <p className="mt-4 text-sm text-ink-500">Item details are not available for this link yet.</p>
          ) : (
            <ul className="mt-4 divide-y divide-ink-100 dark:divide-ink-800">
              {lines.map((line) => (
                <li key={line.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-ink-800 dark:text-ink-100">{line.quantity} × {line.name}</p>
                    {line.variantName && <p className="text-xs text-ink-500">{line.variantName}</p>}
                    {line.status && <p className="mt-0.5 text-xs text-ink-400 capitalize">{statusLabel(line.status)}</p>}
                  </div>
                  <span className="tabular shrink-0 text-sm font-bold text-ink-900 dark:text-white">{money(line.lineTotal ?? line.unitPrice * line.quantity)}</span>
                </li>
              ))}
            </ul>
          )}
          {data?.totals && (
            <div className="mt-3 flex items-center justify-between border-t border-ink-200 pt-3 dark:border-ink-800">
              <span className="text-sm font-semibold text-ink-600 dark:text-ink-300">Total</span>
              <span className="tabular font-display text-xl font-extrabold text-ink-900 dark:text-white">{money(data.totals.total)}</span>
            </div>
          )}
        </Card>

        {qrToken && (
          <Card className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><BellRing className="h-5 w-5" /></span>
              <div>
                <p className="text-sm font-bold text-ink-800 dark:text-white">Need something at your table?</p>
                <p className="text-xs text-ink-500">Call a waiter in one tap — no need to wait for the server to pass by.</p>
              </div>
            </div>
            <Button variant="outline" onClick={() => setWaiterOpen(true)}>Request waiter</Button>
          </Card>
        )}
      </main>

      <Modal
        open={waiterOpen}
        onClose={() => setWaiterOpen(false)}
        title="Request a waiter"
        footer={<><Button variant="ghost" onClick={() => setWaiterOpen(false)}>Cancel</Button><Button icon={<Send className="h-4 w-4" />} loading={waiterRequest.isPending} onClick={() => waiterRequest.mutate()}>Send request</Button></>}
      >
        <div className="space-y-4">
          <Field label="What do you need?">
            <div className="flex flex-wrap gap-2">
              {REQUEST_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setRequestType(type)}
                  className={cx('rounded-full border px-3 py-2 text-sm font-semibold capitalize transition', requestType === type ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-200 text-ink-600 hover:border-ember-300 dark:border-ink-700 dark:text-ink-300')}
                >
                  {type}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Note (optional)" hint="Add anything specific the team should know.">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Extra napkins for table 4" rows={3} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
