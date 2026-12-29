import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bike, Check, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, CircleX, Clock, Copy, ExternalLink, Link2,
  MapPin, Minus, PackageCheck, Phone, Plus, RefreshCw, Route, Send, Store, Trash2, Truck, UserPlus, Users, Wallet, X,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, Input, Modal, Select, Skeleton, StatCard, Table,
  Textarea, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, relativeTime, statusLabel } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ember';
type TabId = 'deliveries' | 'partners';
type DeliveryStatus = 'pending' | 'assigned' | 'picked_up' | 'on_the_way' | 'delivered' | 'cancelled';
type FilterId = 'active' | 'all' | DeliveryStatus;

interface Delivery {
  id: string; orderId: string; orderNo: string; branchId: string; branchCode: string | null; branchName: string | null;
  customerName: string | null; phone: string; address: Record<string, unknown>; addressText: string; landmark: string | null;
  deliveryCharge: number; status: DeliveryStatus; statusLabel: string; partnerId: string | null; partnerName: string | null;
  partnerPhone: string | null; trackingToken: string; assignedAt: string | null; pickedAt: string | null;
  deliveredAt: string | null; createdAt: string; orderStatus: string; paymentStatus: string; orderTotal: number; itemCount: number;
}
interface DeliveriesResponse { branchId: string; counts: Record<string, number>; activeCount: number; deliveries: Delivery[] }
interface TimelineStep { status: string; label: string; at: string | null; done: boolean }
interface DeliveryDetail extends Delivery {
  timeline: TimelineStep[];
  trackUrl: string;
  order: {
    id: string; orderNo: string; status: string; paymentStatus: string; totals: { subtotal: number; discount: number; tax: number; serviceCharge: number; total: number };
    lines: { id: string; name: string; variantName: string | null; quantity: number; lineTotal: number }[];
  } | null;
}
interface Partner {
  id: string; name: string; phone: string | null; partnerType: 'in_house' | 'external' | string; externalRef: string | null;
  active: boolean; activeDeliveries?: number; completedDeliveries?: number; createdAt?: string;
}
interface MenuVariant { id: string; name: string; priceDelta: number; available: boolean }
interface MenuItemLite { id: string; name: string; basePrice: number; categoryId: string; available: boolean; variants: MenuVariant[] }
interface MenuResponse { categories: { id: string; name: string }[]; items: MenuItemLite[] }

/* --------------------------------- helpers -------------------------------- */
const STATUS_META: Record<DeliveryStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Order placed', tone: 'warning' },
  assigned: { label: 'Rider assigned', tone: 'info' },
  picked_up: { label: 'Picked up', tone: 'info' },
  on_the_way: { label: 'On the way', tone: 'ember' },
  delivered: { label: 'Delivered', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};
const PROGRESS_STEPS: DeliveryStatus[] = ['pending', 'assigned', 'picked_up', 'on_the_way', 'delivered'];
const NEXT_ACTION: Partial<Record<DeliveryStatus, { to: DeliveryStatus; label: string; icon: ReactNode; variant: 'primary' | 'success' }>> = {
  pending: { to: 'picked_up', label: 'Picked up', icon: <PackageCheck className="h-3.5 w-3.5" />, variant: 'primary' },
  assigned: { to: 'picked_up', label: 'Picked up', icon: <PackageCheck className="h-3.5 w-3.5" />, variant: 'primary' },
  picked_up: { to: 'on_the_way', label: 'On the way', icon: <Bike className="h-3.5 w-3.5" />, variant: 'primary' },
  on_the_way: { to: 'delivered', label: 'Delivered', icon: <CheckCircle2 className="h-3.5 w-3.5" />, variant: 'success' },
};
const FILTERS: { id: FilterId; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'pending', label: 'Order placed' },
  { id: 'assigned', label: 'Assigned' },
  { id: 'picked_up', label: 'Picked up' },
  { id: 'on_the_way', label: 'On the way' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
];

function errMessage(error: unknown, fallback = 'Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function statusMeta(status: string) {
  return STATUS_META[status as DeliveryStatus] ?? { label: statusLabel(status), tone: 'neutral' as BadgeTone };
}
function toMinor(value: number): number {
  return Math.round(value * 100);
}
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
function trackLink(token: string): string {
  return `${window.location.origin}/track/${token}`;
}

/* ================================== page ================================== */
export default function DeliveryPage() {
  const { hasPerm, branches, activeBranchId } = useAuth();
  const canRead = hasPerm('waiter.access', 'pos.access', 'order.view', 'restaurant.manage');
  const canManage = hasPerm('waiter.access', 'pos.access', 'order.create', 'restaurant.manage');
  const [tab, setTab] = useState<TabId>('deliveries');
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';

  if (!canRead) {
    return (
      <>
        <PageHeader title="Delivery" subtitle="Delivery orders, riders and live tracking." />
        <Card><EmptyState icon={<Truck className="h-5 w-5" />} title="Delivery is restricted" description="Your role doesn't include delivery access. Ask an owner or manager to grant it." /></Card>
      </>
    );
  }

  const tabs: { id: TabId; label: string; icon: ReactNode }[] = [
    { id: 'deliveries', label: 'Live deliveries', icon: <Truck className="h-4 w-4" /> },
    { id: 'partners', label: 'Riders & partners', icon: <Bike className="h-4 w-4" /> },
  ];

  return (
    <>
      <PageHeader
        title="Delivery"
        subtitle={`Delivery orders, rider assignment and live tracking for ${branchName}.`}
        actions={!canManage ? <Badge tone="neutral">View only</Badge> : undefined}
      />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>
      {tab === 'deliveries' ? <DeliveriesTab canManage={canManage} /> : <PartnersTab canManage={canManage} />}
    </>
  );
}

/* ------------------------------ deliveries tab ----------------------------- */
function DeliveriesTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { branches, activeBranchId } = useAuth();
  const [filter, setFilter] = useState<FilterId>('active');
  const [createOpen, setCreateOpen] = useState(false);
  const [assigning, setAssigning] = useState<Delivery | null>(null);
  const [cancelling, setCancelling] = useState<Delivery | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'your outlet';

  const deliveries = useQuery<DeliveriesResponse>({
    queryKey: ['deliveries', filter, activeBranchId],
    queryFn: () => {
      const params = new URLSearchParams();
      if (filter === 'active') params.set('active', 'true');
      else if (filter !== 'all') params.set('status', filter);
      const qs = params.toString();
      return api(`/api/delivery/deliveries${qs ? `?${qs}` : ''}`);
    },
  });
  const partners = useQuery<Partner[]>({ queryKey: ['delivery-partners'], queryFn: () => api('/api/delivery/partners') });
  const activePartners = useMemo(() => (partners.data ?? []).filter((p) => p.active), [partners.data]);

  const counts = deliveries.data?.counts ?? {};
  const rows = deliveries.data?.deliveries ?? [];
  const countFor = (id: FilterId): number => {
    if (id === 'active') return deliveries.data?.activeCount ?? 0;
    if (id === 'all') return Object.values(counts).reduce((sum, n) => sum + n, 0);
    return counts[id] ?? 0;
  };

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['deliveries'] });
    void queryClient.invalidateQueries({ queryKey: ['delivery-partners'] });
  };

  const transition = async (d: Delivery, to: DeliveryStatus) => {
    setBusyId(d.id);
    try {
      await api(`/api/delivery/deliveries/${d.id}/status`, { method: 'PATCH', body: { status: to } });
      const label = STATUS_META[to].label;
      toast(`Delivery ${d.orderNo}: ${label}`, to === 'delivered' ? 'Order marked completed and the guest was notified.' : 'Customer notification queued and the tracking page updated.');
      refresh();
    } catch (error) { toast('Could not update delivery', errMessage(error), 'error'); }
    finally { setBusyId(null); }
  };

  const copyTracking = async (d: Delivery) => {
    const ok = await copyText(trackLink(d.trackingToken));
    if (ok) toast('Tracking link copied', 'Share it with the guest so they can follow the order live.');
    else toast('Could not copy link', trackLink(d.trackingToken), 'error');
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active deliveries" value={deliveries.data?.activeCount ?? 0} delta="Not yet delivered or cancelled" icon={<Truck className="h-5 w-5" />} tone="ember" />
        <StatCard label="Waiting for a rider" value={counts.pending ?? 0} delta="Order placed, not assigned" icon={<Clock className="h-5 w-5" />} tone="rose" />
        <StatCard label="Out for delivery" value={(counts.picked_up ?? 0) + (counts.on_the_way ?? 0)} delta="Picked up or on the way" icon={<Bike className="h-5 w-5" />} tone="sky" />
        <StatCard label="Delivered" value={counts.delivered ?? 0} delta="Completed deliveries" icon={<CheckCircle2 className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
          {FILTERS.map((f) => (
            <button
              key={f.id} type="button" onClick={() => setFilter(f.id)}
              className={cx('inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition', filter === f.id ? 'border-ink-900 bg-ink-900 text-white dark:border-white dark:bg-white dark:text-ink-900' : 'border-ink-200 text-ink-500 hover:border-ink-300 dark:border-ink-700')}
            >
              {f.label}<span className={cx('rounded-full px-1.5 py-0.5 text-[10px]', filter === f.id ? 'bg-white/20 dark:bg-ink-900/10' : 'bg-ink-100 dark:bg-ink-800')}>{countFor(f.id)}</span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', deliveries.isFetching && 'animate-spin')} />} onClick={() => void deliveries.refetch()}>Refresh</Button>
          {canManage && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New delivery</Button>}
        </div>
      </Card>

      {deliveries.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-72 w-full" />)}</div>
      ) : deliveries.isError ? (
        <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load deliveries" description={errMessage(deliveries.error)} action={<Button onClick={() => void deliveries.refetch()}>Retry</Button>} /></Card>
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Truck className="h-5 w-5" />}
            title={filter === 'active' || filter === 'all' ? 'No deliveries yet' : `No deliveries with status “${statusMeta(filter).label}”`}
            description={filter === 'active' || filter === 'all' ? `Create a delivery order for ${branchName} — it appears here with live tracking, rider assignment and customer notifications.` : 'Try a different filter to see other deliveries.'}
            action={canManage && (filter === 'active' || filter === 'all') ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New delivery</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="grid items-start gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((d) => {
            const meta = statusMeta(d.status);
            const next = NEXT_ACTION[d.status];
            const busy = busyId === d.id;
            const terminal = d.status === 'delivered' || d.status === 'cancelled';
            const stepIndex = PROGRESS_STEPS.indexOf(d.status);
            const partner = activePartners.find((p) => p.id === d.partnerId) ?? partners.data?.find((p) => p.id === d.partnerId);
            return (
              <Card key={d.id} className="flex flex-col">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-sm font-extrabold">{d.orderNo}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-400"><Clock className="h-3 w-3" />{relativeTime(d.createdAt)} · {d.branchCode ?? ''}</p>
                  </div>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                </div>

                <div className="mt-3 flex items-start gap-2">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-ember-500" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold">{d.customerName || 'Guest'}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{d.addressText || 'Address on file'}</p>
                    {d.landmark && <p className="mt-0.5 text-[11px] text-ink-400">Landmark: {d.landmark}</p>}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink-500">
                  <span className="inline-flex items-center gap-1 font-semibold"><Wallet className="h-3.5 w-3.5" />{money(d.orderTotal)}</span>
                  <span>{d.itemCount} item{d.itemCount === 1 ? '' : 's'}</span>
                  {d.deliveryCharge > 0 && <span>+ {money(d.deliveryCharge)} delivery</span>}
                  <Badge tone={d.paymentStatus === 'paid' ? 'success' : d.paymentStatus === 'failed' ? 'danger' : 'warning'}>{statusLabel(d.paymentStatus)}</Badge>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-ink-50 px-3 py-2 text-xs dark:bg-ink-950">
                  {d.partnerName ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold"><Bike className="h-3.5 w-3.5 shrink-0 text-sky-600" /><span className="truncate">{d.partnerName}</span>{d.partnerPhone && <span className="hidden truncate text-ink-400 sm:inline">· {d.partnerPhone}</span>}</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-ink-400"><Bike className="h-3.5 w-3.5" />No rider assigned</span>
                  )}
                  {d.assignedAt && <span className="shrink-0 text-[10px] text-ink-400">{relativeTime(d.assignedAt)}</span>}
                </div>

                {/* mini progress */}
                {d.status !== 'cancelled' ? (
                  <div className="mt-3">
                    <div className="flex gap-1">
                      {PROGRESS_STEPS.map((step, i) => (
                        <div key={step} className={cx('h-1.5 flex-1 rounded-full', i <= stepIndex ? 'bg-ember-500' : 'bg-ink-200 dark:bg-ink-800')} title={STATUS_META[step].label} />
                      ))}
                    </div>
                    <div className="mt-1.5 flex justify-between text-[10px] text-ink-400"><span>Placed</span><span>Assigned</span><span>Picked up</span><span>On the way</span><span>Delivered</span></div>
                  </div>
                ) : (
                  <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-700 dark:bg-rose-900/20 dark:text-rose-300">This delivery was cancelled. The order and stock were updated automatically.</p>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800">
                  <Button size="sm" variant="ghost" onClick={() => setViewingId(d.id)}>Details</Button>
                  {canManage && !terminal && (
                    <>
                      <Button size="sm" variant="outline" icon={<Bike className="h-3.5 w-3.5" />} onClick={() => setAssigning(d)}>{d.partnerId ? 'Reassign' : 'Assign rider'}</Button>
                      {next && <Button size="sm" variant={next.variant} loading={busy} icon={next.icon} onClick={() => void transition(d, next.to)}>{next.label}</Button>}
                      <Button size="sm" variant="ghost" className="ml-auto text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20" icon={<X className="h-3.5 w-3.5" />} onClick={() => setCancelling(d)} aria-label="Cancel delivery" />
                    </>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {createOpen && (
        <NewDeliveryModal
          branches={branches}
          activeBranchId={activeBranchId}
          partners={activePartners}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            setCreateOpen(false);
            setFilter('active');
            queryClient.setQueryData<DeliveriesResponse>(['deliveries', 'active', activeBranchId], (old) => old ? { ...old, activeCount: old.activeCount + 1, counts: { ...old.counts, [created.status]: (old.counts[created.status] ?? 0) + 1 }, deliveries: [created, ...old.deliveries] } : old);
            refresh();
            toast('Delivery created', `Order ${created.orderNo} is live. Tracking link: /track/${created.trackingToken}`);
          }}
        />
      )}
      {assigning && (
        <AssignModal
          delivery={assigning}
          partners={partners.data ?? []}
          onClose={() => setAssigning(null)}
          onDone={(partnerName) => { setAssigning(null); refresh(); toast('Rider assigned', `${partnerName} is now handling ${assigning.orderNo}.`); }}
        />
      )}
      {cancelling && (
        <CancelDeliveryModal
          delivery={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => { setCancelling(null); refresh(); toast('Delivery cancelled', `${cancelling.orderNo} was cancelled and the order closed.`); }}
        />
      )}
      {viewingId && <DeliveryDetailModal id={viewingId} canManage={canManage} onClose={() => setViewingId(null)} onCopy={copyTracking} onChanged={refresh} />}
    </div>
  );
}

/* ------------------------------- assign modal ------------------------------ */
function AssignModal({ delivery, partners, onClose, onDone }: { delivery: Delivery; partners: Partner[]; onClose: () => void; onDone: (partnerName: string) => void }) {
  const { toast } = useToast();
  const active = partners.filter((p) => p.active);
  const [partnerId, setPartnerId] = useState(delivery.partnerId && active.some((p) => p.id === delivery.partnerId) ? delivery.partnerId : active[0]?.id ?? '');
  const [saving, setSaving] = useState(false);
  const selected = active.find((p) => p.id === partnerId);

  const save = async () => {
    if (!partnerId) { toast('Choose a rider', 'Add an active rider in Riders & partners first.', 'error'); return; }
    setSaving(true);
    try {
      await api(`/api/delivery/deliveries/${delivery.id}/assign`, { method: 'POST', body: { partnerId } });
      onDone(selected?.name ?? 'Rider');
    } catch (error) { toast('Could not assign rider', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Assign rider · ${delivery.orderNo}`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} disabled={!active.length} icon={<Bike className="h-4 w-4" />} onClick={() => void save()}>Assign rider</Button></div>}
    >
      <div className="space-y-4">
        {active.length === 0 ? (
          <EmptyState icon={<Bike className="h-5 w-5" />} title="No active riders" description="Add an in-house rider or an external delivery partner from the “Riders & partners” tab, then assign them here." />
        ) : (
          <>
            <div className="space-y-2">
              {active.map((p) => {
                const active_ = partnerId === p.id;
                return (
                  <button key={p.id} type="button" onClick={() => setPartnerId(p.id)} className={cx('flex w-full items-center justify-between gap-3 rounded-2xl border p-3 text-left transition', active_ ? 'border-ember-500 bg-ember-50 ring-2 ring-ember-500/20 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                    <div className="flex items-center gap-3">
                      <span className={cx('grid h-10 w-10 place-items-center rounded-xl', p.partnerType === 'external' ? 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300' : 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300')}><Bike className="h-5 w-5" /></span>
                      <div>
                        <p className="text-sm font-extrabold">{p.name}</p>
                        <p className="text-[11px] text-ink-400">{p.phone ?? 'No phone'} · {p.partnerType === 'external' ? 'External partner' : 'In-house rider'}{p.externalRef ? ` · ${p.externalRef}` : ''}</p>
                      </div>
                    </div>
                    {active_ && <Check className="h-4 w-4 shrink-0 text-ember-600" />}
                  </button>
                );
              })}
            </div>
            <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Assigning a rider notifies the customer and moves a new delivery from “Order placed” to “Rider assigned”. You can reassign at any time before delivery.</p>
          </>
        )}
      </div>
    </Modal>
  );
}

function CancelDeliveryModal({ delivery, onClose, onDone }: { delivery: Delivery; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const cancel = async () => {
    setSaving(true);
    try {
      await api(`/api/delivery/deliveries/${delivery.id}/status`, { method: 'PATCH', body: { status: 'cancelled', ...(note.trim() ? { note: note.trim() } : {}) } });
      onDone();
    } catch (error) { toast('Could not cancel delivery', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Cancel delivery ${delivery.orderNo}?`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Keep delivery</Button><Button variant="danger" loading={saving} icon={<CircleX className="h-4 w-4" />} onClick={() => void cancel()}>Cancel delivery</Button></div>}
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-600 dark:text-ink-300">Cancelling closes the delivery and its underlying order for <span className="font-bold">{delivery.customerName || delivery.phone}</span>. The guest is notified and the kitchen will stop preparing this order.</p>
        <Field label="Reason (optional)" hint="Stored with the delivery status change and visible in the audit trail.">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Customer requested cancellation, no rider available" maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}

/* ------------------------------ detail modal ------------------------------- */
function DeliveryDetailModal({ id, canManage, onClose, onCopy, onChanged }: {
  id: string; canManage: boolean; onClose: () => void; onCopy: (d: Delivery) => void | Promise<void>; onChanged: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const query = useQuery<DeliveryDetail>({ queryKey: ['delivery', id], queryFn: () => api(`/api/delivery/deliveries/${id}`) });
  const d = query.data;

  const advance = async (to: DeliveryStatus) => {
    if (!d) return;
    setBusy(true);
    try {
      await api(`/api/delivery/deliveries/${d.id}/status`, { method: 'PATCH', body: { status: to } });
      toast(`Delivery ${d.orderNo}: ${STATUS_META[to].label}`, 'The customer has been notified.');
      await query.refetch();
      onChanged();
    } catch (error) { toast('Could not update delivery', errMessage(error), 'error'); }
    finally { setBusy(false); }
  };

  const next = d ? NEXT_ACTION[d.status] : undefined;
  const fullLink = d ? trackLink(d.trackingToken) : '';

  return (
    <Modal
      open onClose={onClose} title={d ? `Delivery ${d.orderNo}` : 'Delivery details'} size="lg"
      footer={d ? (
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="outline" size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void onCopy(d)}>Copy tracking link</Button>
          <div className="flex gap-2">
            <a href={fullLink} target="_blank" rel="noreferrer"><Button variant="ghost" size="sm" icon={<ExternalLink className="h-3.5 w-3.5" />}>Open tracking page</Button></a>
            {canManage && next && d.status !== 'cancelled' && <Button size="sm" variant={next.variant} loading={busy} icon={next.icon} onClick={() => void advance(next.to)}>{next.label}</Button>}
          </div>
        </div>
      ) : undefined}
    >
      {query.isPending ? <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /><Skeleton className="h-32 w-full" /></div>
        : query.isError || !d ? <EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load this delivery" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} />
          : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2"><Badge tone={statusMeta(d.status).tone}>{d.statusLabel}</Badge><Badge tone={d.paymentStatus === 'paid' ? 'success' : 'warning'}>{statusLabel(d.paymentStatus)}</Badge></div>
                  <p className="mt-2 text-sm font-bold">{d.customerName || 'Guest'} · {d.phone}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{d.addressText}</p>
                  {d.landmark && <p className="text-[11px] text-ink-400">Landmark: {d.landmark}</p>}
                </div>
                <div className="text-right text-xs text-ink-500">
                  <p>Placed {dateTime(d.createdAt)}</p>
                  <p className="text-[11px] text-ink-400">{d.branchName ?? ''}{d.branchCode ? ` · ${d.branchCode}` : ''}</p>
                </div>
              </div>

              {/* timeline */}
              <div className="rounded-2xl border border-ink-100 p-4 dark:border-ink-800">
                <p className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><Route className="h-4 w-4" />Delivery timeline</p>
                <ol>
                  {d.timeline.map((step, index) => (
                    <li key={step.status} className="flex gap-3">
                      <div className="flex flex-col items-center">
                        <span className={cx('grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 text-white', step.done ? (step.status === 'cancelled' ? 'border-rose-500 bg-rose-500' : 'border-mint-500 bg-mint-500') : 'border-ink-300 bg-white text-transparent dark:border-ink-700 dark:bg-ink-900')}>
                          {step.done ? (step.status === 'cancelled' ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />) : <span className="h-1.5 w-1.5 rounded-full bg-ink-300" />}
                        </span>
                        {index < d.timeline.length - 1 && <span className={cx('my-0.5 w-0.5 flex-1', step.done ? 'bg-mint-500' : 'bg-ink-200 dark:bg-ink-800')} />}
                      </div>
                      <div className={cx('pb-4', index === d.timeline.length - 1 && 'pb-0')}>
                        <p className={cx('text-sm font-semibold', step.done ? 'text-ink-900 dark:text-white' : 'text-ink-400')}>{step.label}</p>
                        {step.at && <p className="text-[11px] text-ink-400">{dateTime(step.at)}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              {/* rider */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
                <div className="flex items-center gap-3">
                  <span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><Bike className="h-5 w-5" /></span>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wide text-ink-400">Rider</p>
                    <p className="text-sm font-extrabold">{d.partnerName ?? 'Not assigned yet'}</p>
                    {d.partnerPhone && <p className="text-[11px] text-ink-400">{d.partnerPhone}{d.assignedAt ? ` · assigned ${relativeTime(d.assignedAt)}` : ''}</p>}
                  </div>
                </div>
                {d.partnerPhone && <a href={`tel:${d.partnerPhone}`}><Button size="sm" variant="outline" icon={<Phone className="h-3.5 w-3.5" />}>Call rider</Button></a>}
              </div>

              {/* order items */}
              {d.order && (
                <div>
                  <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><Store className="h-4 w-4" />Order · {d.order.orderNo} <Badge tone="neutral">{statusLabel(d.order.status)}</Badge></p>
                  <ul className="divide-y divide-ink-100 rounded-2xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
                    {d.order.lines.map((l) => (
                      <li key={l.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                        <span className="min-w-0 truncate"><span className="font-bold">{l.quantity} ×</span> {l.name}{l.variantName ? <span className="text-ink-400"> · {l.variantName}</span> : null}</span>
                        <span className="tabular shrink-0 font-bold">{money(l.lineTotal)}</span>
                      </li>
                    ))}
                  </ul>
                  <dl className="mt-3 space-y-1 text-xs">
                    <div className="flex justify-between"><dt className="text-ink-500">Subtotal</dt><dd className="tabular font-semibold">{money(d.order.totals.subtotal)}</dd></div>
                    {d.order.totals.discount > 0 && <div className="flex justify-between text-mint-600"><dt>Discount</dt><dd className="tabular font-semibold">− {money(d.order.totals.discount)}</dd></div>}
                    {d.order.totals.tax > 0 && <div className="flex justify-between"><dt className="text-ink-500">Taxes</dt><dd className="tabular font-semibold">{money(d.order.totals.tax)}</dd></div>}
                    {d.order.totals.serviceCharge > 0 && <div className="flex justify-between"><dt className="text-ink-500">Service charge</dt><dd className="tabular font-semibold">{money(d.order.totals.serviceCharge)}</dd></div>}
                    <div className="flex justify-between border-t border-ink-100 pt-2 text-sm dark:border-ink-800"><dt className="font-bold">Order total</dt><dd className="tabular font-display text-base font-extrabold">{money(d.order.totals.total)}</dd></div>
                  </dl>
                </div>
              )}

              {/* tracking */}
              <div className="rounded-2xl border border-dashed border-ink-200 p-3 dark:border-ink-700">
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><Link2 className="h-4 w-4" />Customer tracking link</p>
                <p className="mt-1.5 break-all font-mono text-xs text-ink-600 dark:text-ink-300">/track/{d.trackingToken}</p>
              </div>
            </div>
          )}
    </Modal>
  );
}

/* ---------------------------- new delivery modal --------------------------- */
interface LineDraft { key: string; menuItemId: string; variantId: string; quantity: number }
type PayChoice = 'cod' | 'cash' | 'upi' | 'card' | 'online';
const PAY_CHOICES: { id: PayChoice; label: string; hint: string }[] = [
  { id: 'cod', label: 'Pay on delivery', hint: 'Collect cash when the order arrives' },
  { id: 'cash', label: 'Paid now · Cash', hint: 'Collected at the counter' },
  { id: 'upi', label: 'Paid now · UPI', hint: 'UPI payment received' },
  { id: 'card', label: 'Paid now · Card', hint: 'Card payment received' },
  { id: 'online', label: 'Paid now · Online', hint: 'Online payment received' },
];

function NewDeliveryModal({ branches, activeBranchId, partners, onClose, onCreated }: {
  branches: { id: string; code: string; name: string }[]; activeBranchId: string | null; partners: Partner[];
  onClose: () => void; onCreated: (delivery: Delivery) => void;
}) {
  const { toast } = useToast();
  const [branchId, setBranchId] = useState(activeBranchId ?? branches[0]?.id ?? '');
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [landmark, setLandmark] = useState('');
  const [city, setCity] = useState('');
  const [pincode, setPincode] = useState('');
  const [deliveryCharge, setDeliveryCharge] = useState('');
  const [partnerId, setPartnerId] = useState('');
  const [pay, setPay] = useState<PayChoice>('cod');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [saving, setSaving] = useState(false);

  const menu = useQuery<MenuResponse>({
    queryKey: ['delivery-menu', branchId],
    enabled: Boolean(branchId),
    queryFn: () => api(`/api/restaurant/menu-items?branchId=${branchId}`),
  });
  const items = useMemo(() => menu.data?.items ?? [], [menu.data]);
  const itemMap = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const categories = menu.data?.categories ?? [];

  const addLine = (menuItemId: string) => {
    if (!menuItemId) return;
    setLines((ls) => {
      const existing = ls.find((l) => l.menuItemId === menuItemId && l.variantId === '');
      if (existing) return ls.map((l) => l === existing ? { ...l, quantity: Math.min(50, l.quantity + 1) } : l);
      return [...ls, { key: Math.random().toString(36).slice(2), menuItemId, variantId: '', quantity: 1 }];
    });
  };
  const setLine = (key: string, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l) => l.key === key ? { ...l, ...patch } : l));
  const removeLine = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));

  const unitPriceOf = (l: LineDraft): number => {
    const item = itemMap.get(l.menuItemId);
    if (!item) return 0;
    const variant = l.variantId ? item.variants.find((v) => v.id === l.variantId) : undefined;
    return item.basePrice + (variant?.priceDelta ?? 0);
  };
  const subtotal = lines.reduce((sum, l) => sum + unitPriceOf(l) * l.quantity, 0);
  const chargeMinor = deliveryCharge.trim() !== '' && Number.isFinite(Number(deliveryCharge)) ? toMinor(Math.max(0, Number(deliveryCharge))) : 0;

  const save = async () => {
    if (!branchId) { toast('Branch is required', 'Select an outlet for this delivery order.', 'error'); return; }
    if (phone.trim().length < 8) { toast('Phone number is required', 'We need the customer’s phone for delivery updates.', 'error'); return; }
    if (line1.trim().length < 3) { toast('Address is required', 'Enter the delivery address (house / flat, street).', 'error'); return; }
    if (deliveryCharge.trim() !== '') {
      const c = Number(deliveryCharge);
      if (!Number.isFinite(c) || c < 0) { toast('Invalid delivery charge', 'Enter a charge of zero or more, or leave it blank.', 'error'); return; }
    }
    if (lines.length === 0) { toast('Add items to the order', 'Pick at least one dish the customer wants delivered.', 'error'); return; }
    if (lines.some((l) => !itemMap.has(l.menuItemId))) { toast('Menu item unavailable', 'One of the selected dishes is no longer on this outlet’s menu. Remove it and try again.', 'error'); return; }

    const address: Record<string, string> = { line1: line1.trim() };
    if (line2.trim()) address.line2 = line2.trim();
    if (landmark.trim()) address.landmark = landmark.trim();
    if (city.trim()) address.city = city.trim();
    if (pincode.trim()) address.pincode = pincode.trim();

    const body: Record<string, unknown> = {
      branchId,
      customerName: customerName.trim() || null,
      phone: phone.trim(),
      address,
      landmark: landmark.trim() || null,
      deliveryCharge: chargeMinor,
      notes: notes.trim() || null,
      payNow: pay !== 'cod',
      ...(pay !== 'cod' ? { paymentMethod: pay } : {}),
      ...(partnerId ? { partnerId } : {}),
      lines: lines.map((l) => ({ menuItemId: l.menuItemId, variantId: l.variantId || null, quantity: l.quantity })),
    };
    setSaving(true);
    try {
      const created = await api<Delivery>('/api/delivery/deliveries', { method: 'POST', body });
      onCreated(created);
    } catch (error) { toast('Could not create delivery', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="New delivery order" size="xl"
      footer={<div className="flex w-full flex-wrap items-center justify-between gap-2"><p className="text-sm font-extrabold">Est. total <span className="ml-1 text-ember-600">{money(subtotal + chargeMinor)}</span><span className="ml-1 text-[10px] font-medium text-ink-400">+ taxes</span></p><div className="flex gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Truck className="h-4 w-4" />} onClick={() => void save()}>Create delivery</Button></div></div>}
    >
      <div className="space-y-5">
        {/* customer & address */}
        <section>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-400">Customer & address</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Customer name (optional)"><Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Kabir Singh" maxLength={120} autoFocus /></Field>
            <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+9198…" inputMode="tel" maxLength={20} /></Field>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Address line 1" className="sm:col-span-2"><Input value={line1} onChange={(e) => setLine1(e.target.value)} placeholder="Flat / house no., building, street" maxLength={300} /></Field>
            <Field label="Address line 2 (optional)"><Input value={line2} onChange={(e) => setLine2(e.target.value)} placeholder="Area, locality" maxLength={300} /></Field>
            <Field label="Landmark (optional)"><Input value={landmark} onChange={(e) => setLandmark(e.target.value)} placeholder="e.g. Opposite the park" maxLength={200} /></Field>
            <Field label="City (optional)"><Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Mumbai" maxLength={100} /></Field>
            <Field label="PIN code (optional)"><Input value={pincode} onChange={(e) => setPincode(e.target.value)} placeholder="400001" inputMode="numeric" maxLength={12} /></Field>
          </div>
        </section>

        {/* items */}
        <section>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-400">Order items</p>
          {menu.isPending ? <Skeleton className="h-24 w-full" />
            : menu.isError ? <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-900/20 dark:text-rose-300">Could not load the menu: {errMessage(menu.error)}</p>
              : items.length === 0 ? <p className="rounded-xl bg-ink-50 p-3 text-xs text-ink-500 dark:bg-ink-950">No available dishes on this outlet’s menu yet. Add menu items first.</p>
                : (
                  <>
                    <Select value="" onChange={(e) => { addLine(e.target.value); e.target.value = ''; }} aria-label="Add a dish">
                      <option value="">+ Add a dish…</option>
                      {categories.map((cat) => {
                        const catItems = items.filter((i) => i.categoryId === cat.id);
                        if (!catItems.length) return null;
                        return (
                          <optgroup key={cat.id} label={cat.name}>
                            {catItems.map((i) => <option key={i.id} value={i.id}>{i.name} — {money(i.basePrice)}</option>)}
                          </optgroup>
                        );
                      })}
                      {items.filter((i) => !categories.some((c) => c.id === i.categoryId)).length > 0 && (
                        <optgroup label="Other dishes">
                          {items.filter((i) => !categories.some((c) => c.id === i.categoryId)).map((i) => <option key={i.id} value={i.id}>{i.name} — {money(i.basePrice)}</option>)}
                        </optgroup>
                      )}
                    </Select>

                    {lines.length > 0 && (
                      <ul className="mt-3 space-y-2">
                        {lines.map((l) => {
                          const item = itemMap.get(l.menuItemId);
                          if (!item) return null;
                          const variants = item.variants.filter((v) => v.available);
                          const unit = unitPriceOf(l);
                          return (
                            <li key={l.key} className="flex flex-wrap items-center gap-2 rounded-2xl border border-ink-100 p-2.5 dark:border-ink-800">
                              <div className="min-w-0 flex-1 basis-40">
                                <p className="truncate text-sm font-bold">{item.name}</p>
                                <p className="text-[11px] text-ink-400">{money(unit)} each</p>
                              </div>
                              {variants.length > 0 && (
                                <Select value={l.variantId} onChange={(e) => setLine(l.key, { variantId: e.target.value })} className="h-9 w-32 py-1.5 text-xs" aria-label="Variant">
                                  <option value="">Regular</option>
                                  {variants.map((v) => <option key={v.id} value={v.id}>{v.name}{v.priceDelta ? ` (+${money(v.priceDelta)})` : ''}</option>)}
                                </Select>
                              )}
                              <div className="flex items-center gap-1 rounded-xl border border-ink-200 p-1 dark:border-ink-700">
                                <button type="button" onClick={() => setLine(l.key, { quantity: Math.max(1, l.quantity - 1) })} disabled={l.quantity <= 1} className="grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-ink-100 disabled:opacity-30 dark:hover:bg-ink-800" aria-label="Decrease quantity"><Minus className="h-3.5 w-3.5" /></button>
                                <span className="tabular w-6 text-center text-sm font-extrabold">{l.quantity}</span>
                                <button type="button" onClick={() => setLine(l.key, { quantity: Math.min(50, l.quantity + 1) })} disabled={l.quantity >= 50} className="grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-ink-100 disabled:opacity-30 dark:hover:bg-ink-800" aria-label="Increase quantity"><Plus className="h-3.5 w-3.5" /></button>
                              </div>
                              <span className="tabular w-20 text-right text-sm font-extrabold">{money(unit * l.quantity)}</span>
                              <button type="button" onClick={() => removeLine(l.key)} className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-900/20" aria-label="Remove dish"><Trash2 className="h-4 w-4" /></button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </>
                )}
        </section>

        {/* logistics & payment */}
        <section>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-400">Logistics & payment</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Outlet" hint={branches.length === 1 ? 'Your only outlet.' : 'Stock and kitchen for this order.'}>
              <Select value={branchId} onChange={(e) => { setBranchId(e.target.value); setLines([]); }} disabled={branches.length <= 1}>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
              </Select>
            </Field>
            <Field label="Delivery charge (₹, optional)" hint="Added on top; 0 for free delivery."><Input type="number" min={0} step="1" inputMode="decimal" value={deliveryCharge} onChange={(e) => setDeliveryCharge(e.target.value)} placeholder="0" /></Field>
            <Field label="Assign rider (optional)" hint={partners.length === 0 ? 'No active riders yet — assign later.' : 'Leave blank to assign after the order is placed.'}>
              <Select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
                <option value="">Unassigned</option>
                {partners.map((p) => <option key={p.id} value={p.id}>{p.name}{p.partnerType === 'external' ? ' · external' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Payment">
              <Select value={pay} onChange={(e) => setPay(e.target.value as PayChoice)}>
                {PAY_CHOICES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </Select>
            </Field>
          </div>
          <p className="mt-1.5 text-[11px] text-ink-400">{PAY_CHOICES.find((p) => p.id === pay)?.hint}. Taxes are calculated by the server from the outlet’s tax configuration.</p>
          <Field label="Kitchen / delivery notes (optional)" className="mt-3"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Ring the bell twice, leave at the door" maxLength={1000} /></Field>
        </section>
      </div>
    </Modal>
  );
}

/* ------------------------------- partners tab ------------------------------ */
function PartnersTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const query = useQuery<Partner[]>({ queryKey: ['delivery-partners'], queryFn: () => api('/api/delivery/partners') });
  const partners = query.data ?? [];
  const active = partners.filter((p) => p.active);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Active riders" value={active.length} delta={`${partners.length - active.length} inactive`} icon={<Bike className="h-5 w-5" />} tone="ember" />
        <StatCard label="Deliveries in progress" value={partners.reduce((sum, p) => sum + (p.activeDeliveries ?? 0), 0)} delta="Assigned, picked up or on the way" icon={<Truck className="h-5 w-5" />} tone="sky" />
        <StatCard label="Delivered by partners" value={partners.reduce((sum, p) => sum + (p.completedDeliveries ?? 0), 0)} delta="Completed deliveries" icon={<CheckCircle2 className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Riders & delivery partners</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">In-house riders and external delivery partners you can assign to orders. Active riders appear in the assignment picker on every delivery.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
          {canManage && <Button size="sm" icon={<UserPlus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>Add rider</Button>}
        </div>
      </Card>

      {query.isPending ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 w-full" />)}</div>
        : query.isError ? <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load riders" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
          : partners.length === 0 ? <Card><EmptyState icon={<Bike className="h-5 w-5" />} title="No riders or partners yet" description="Add your in-house riders or external delivery partners (like Porter, Dunzo or your own fleet) so you can assign them to delivery orders." action={canManage ? <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>Add rider</Button> : undefined} /></Card>
            : (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {partners.map((p) => (
                  <Card key={p.id} className={p.active ? undefined : 'opacity-65'}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-3">
                        <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-2xl', p.partnerType === 'external' ? 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300' : 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300')}><Bike className="h-5 w-5" /></span>
                        <div>
                          <p className="font-display text-base font-extrabold leading-tight">{p.name}</p>
                          <p className="mt-0.5 text-[11px] text-ink-400">{p.phone ?? 'No phone on file'}{p.externalRef ? ` · Ref ${p.externalRef}` : ''}</p>
                        </div>
                      </div>
                      <Badge tone={p.active ? 'success' : 'neutral'}>{p.active ? 'Active' : 'Inactive'}</Badge>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <Badge tone={p.partnerType === 'external' ? 'info' : 'ember'}>{p.partnerType === 'external' ? 'External partner' : 'In-house rider'}</Badge>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-center">
                      <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-lg font-extrabold">{p.activeDeliveries ?? 0}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Active deliveries</p></div>
                      <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-lg font-extrabold">{p.completedDeliveries ?? 0}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Completed</p></div>
                    </div>
                  </Card>
                ))}
              </div>
            )}

      {addOpen && (
        <PartnerModal
          onClose={() => setAddOpen(false)}
          onSaved={(name) => { setAddOpen(false); void queryClient.invalidateQueries({ queryKey: ['delivery-partners'] }); toast('Rider added', `${name} is now available for delivery assignment.`); }}
        />
      )}
    </div>
  );
}

function PartnerModal({ onClose, onSaved }: { onClose: () => void; onSaved: (name: string) => void }) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [partnerType, setPartnerType] = useState<'in_house' | 'external'>('in_house');
  const [externalRef, setExternalRef] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (name.trim().length < 2) { toast('Name is required', 'Enter the rider or partner name.', 'error'); return; }
    if (phone.trim() && phone.trim().length < 6) { toast('Invalid phone', 'Enter a valid phone number or leave it blank.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/delivery/partners', { method: 'POST', body: { name: name.trim(), phone: phone.trim() || null, partnerType, externalRef: partnerType === 'external' ? externalRef.trim() || null : null, active: true } });
      onSaved(name.trim());
    } catch (error) { toast('Could not add rider', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="Add rider or delivery partner" size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>Add rider</Button></div>}
    >
      <div className="space-y-4">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ravi Kumar, Porter Fleet" maxLength={120} autoFocus /></Field>
        <Field label="Phone (optional)"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+9198…" inputMode="tel" maxLength={20} /></Field>
        <div>
          <p className="label">Rider type</p>
          <div className="grid grid-cols-2 gap-2">
            {([{ id: 'in_house', label: 'In-house rider', hint: 'On your payroll' }, { id: 'external', label: 'External partner', hint: '3PL / aggregator fleet' }] as const).map((t) => (
              <button key={t.id} type="button" onClick={() => setPartnerType(t.id)} className={cx('rounded-xl border p-3 text-left transition', partnerType === t.id ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                <p className="text-xs font-extrabold">{t.label}</p><p className="mt-0.5 text-[10px] text-ink-400">{t.hint}</p>
              </button>
            ))}
          </div>
        </div>
        {partnerType === 'external' && <Field label="Partner reference (optional)" hint="e.g. account ID, fleet code or zone"><Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} placeholder="e.g. PRT-2041" maxLength={80} /></Field>}
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">External partners are notified outside RestroOS — update delivery status here as the rider picks up and delivers. Customers receive notifications on every status change.</p>
      </div>
    </Modal>
  );
}
