import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrderStatus, OrderView } from '@restro/shared';
import {
  Ban, Check, ChefHat, ClipboardList, Clock3, CreditCard, FileText, Receipt, RefreshCw,
  Search, ShoppingBag, Store, UtensilsCrossed,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, Drawer, EmptyState, Input, Select, Skeleton, StatusPill, Table, useToast } from '../../components/ui';
import { api, tokens } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, relativeTime, statusLabel } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface OrderListItem {
  id: string; orderNo: string; publicId: string; serviceType: string; source: string; status: OrderStatus; paymentStatus: string;
  tableId: string | null; tableCode: string | null; customerId: string | null; customerName: string | null; customerPhone: string | null;
  itemCount: number; totals: { subtotal: number; discount: number; tax: number; serviceCharge: number; rounding: number; total: number };
  createdAt: string; updatedAt: string;
}
interface OrderListResponse { items: OrderListItem[]; page: number; limit: number; total: number }
interface InvoiceResult { invoice: { id: string; invoiceNo: string; shareToken: string; pdfUrl: string } }

const STATUS_TABS: { id: string; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'new', label: 'New' }, { id: 'accepted', label: 'Accepted' }, { id: 'preparing', label: 'Preparing' },
  { id: 'ready', label: 'Ready' }, { id: 'served', label: 'Served' }, { id: 'completed', label: 'Completed' }, { id: 'cancelled', label: 'Cancelled' },
];
const NEXT_ACTION: Partial<Record<OrderStatus, { status: OrderStatus; label: string }>> = {
  accepted: { status: 'preparing', label: 'Start preparing' },
  preparing: { status: 'ready', label: 'Mark ready' },
  ready: { status: 'served', label: 'Mark served' },
  served: { status: 'completed', label: 'Complete order' },
};
const SOURCE_ICON: Record<string, React.ReactNode> = {
  qr: <UtensilsCrossed className="h-3.5 w-3.5" />, kiosk: <Store className="h-3.5 w-3.5" />, pos: <CreditCard className="h-3.5 w-3.5" />,
  waiter: <UtensilsCrossed className="h-3.5 w-3.5" />, online: <ShoppingBag className="h-3.5 w-3.5" />,
};

export default function OrdersPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId, me, hasPerm } = useAuth();
  const [status, setStatus] = useState('all');
  const [serviceType, setServiceType] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const canKds = hasPerm('kds.access', 'kds.modify');
  const canBill = hasPerm('bill.generate');

  const params = new URLSearchParams({ page: String(page), limit: '15' });
  if (status !== 'all') params.set('status', status);
  if (serviceType !== 'all') params.set('serviceType', serviceType);
  if (search.trim()) params.set('q', search.trim());

  const list = useQuery<OrderListResponse>({
    queryKey: ['orders-list', activeBranchId, status, serviceType, search.trim(), page],
    queryFn: () => api(`/api/pos/orders?${params.toString()}`),
  });

  const detail = useQuery<OrderView>({
    queryKey: ['order-detail', selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => api(`/api/pos/orders/${selectedId}`),
  });

  const channels = useMemo(() => {
    const c = ['public'];
    if (activeBranchId) c.push(`branch:${activeBranchId}`);
    if (me?.restaurantId) c.push(`tenant:${me.restaurantId}`);
    return c;
  }, [activeBranchId, me?.restaurantId]);

  useRealtime(tokens.getAccess(), channels, (event) => {
    if (['order.created', 'order.updated', 'order.status', 'payment.received'].includes(event)) {
      void queryClient.invalidateQueries({ queryKey: ['orders-list'] });
      if (selectedId) void queryClient.invalidateQueries({ queryKey: ['order-detail', selectedId] });
    }
  });

  const data = list.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const refreshAll = () => {
    void list.refetch();
    if (selectedId) void detail.refetch();
  };

  const changeStatus = async (order: OrderView, next: OrderStatus) => {
    setBusy(next);
    try {
      if (next === 'accepted') {
        await api(`/api/kitchen/orders/${order.id}/accept`, { method: 'POST' });
      } else {
        await api(`/api/kitchen/orders/${order.id}/status`, { method: 'PATCH', body: { status: next } });
      }
      toast('Order updated', `${order.orderNo} marked ${statusLabel(next).toLowerCase()}.`);
      refreshAll();
    } catch (error) {
      toast('Could not update order', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally { setBusy(null); }
  };

  const generateInvoice = async (order: OrderView) => {
    setBusy('invoice');
    try {
      const result = await api<InvoiceResult>(`/api/invoices/orders/${order.id}/generate`, { method: 'POST', body: {} });
      toast('Invoice ready', result.invoice.invoiceNo);
      window.open(`/i/${result.invoice.shareToken}`, '_blank', 'noopener,noreferrer');
    } catch (error) {
      toast('Could not generate invoice', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally { setBusy(null); }
  };

  const order = detail.data;
  const next = order ? NEXT_ACTION[order.status] : undefined;
  const terminal = order ? ['completed', 'cancelled'].includes(order.status) : true;

  return (
    <>
      <PageHeader title="Orders" subtitle="Every ticket from QR, kiosk, POS and online — in one live list."
        actions={<Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', list.isFetching && 'animate-spin')} />} onClick={refreshAll}>Refresh</Button>} />

      <Card className="mb-4">
        <div className="flex flex-col gap-3">
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            {STATUS_TABS.map((tab) => (
              <button key={tab.id} onClick={() => { setStatus(tab.id); setPage(1); }}
                className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition', status === tab.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>
                {tab.label}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search order no, customer, phone or table…" className="pl-10" />
            </div>
            <Select value={serviceType} onChange={(e) => { setServiceType(e.target.value); setPage(1); }} className="sm:w-44">
              <option value="all">All service types</option>
              <option value="dine_in">Dine-in</option>
              <option value="takeaway">Takeaway</option>
              <option value="delivery">Delivery</option>
            </Select>
          </div>
        </div>
      </Card>

      <Card className="p-0 sm:p-0">
        {list.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : list.isError ? (
          <div className="p-5"><EmptyState icon={<ClipboardList className="h-5 w-5" />} title="Could not load orders" description={(list.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void list.refetch()}>Retry</Button>} /></div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-5"><EmptyState icon={<ClipboardList className="h-5 w-5" />} title="No orders match these filters" description="Try a different status, service type or search term." action={<Button variant="outline" onClick={() => { setStatus('all'); setServiceType('all'); setSearch(''); setPage(1); }}>Clear filters</Button>} /></div>
        ) : (
          <>
            <Table headers={['Order', 'Placed', 'Channel', 'Table / Guest', 'Items', 'Total', 'Status', 'Payment']}>
              {data.items.map((row) => (
                <tr key={row.id} onClick={() => setSelectedId(row.id)} className="cursor-pointer transition hover:bg-ink-50 dark:hover:bg-ink-800/50">
                  <td className="px-3 py-3 font-bold text-ink-900 dark:text-white">{row.orderNo}</td>
                  <td className="px-3 py-3 text-xs text-ink-500"><p className="font-semibold text-ink-700 dark:text-ink-200">{relativeTime(row.createdAt)}</p><p>{dateTime(row.createdAt)}</p></td>
                  <td className="px-3 py-3"><span className="inline-flex items-center gap-1.5 rounded-full bg-ink-100 px-2.5 py-1 text-xs font-semibold capitalize text-ink-600 dark:bg-ink-800 dark:text-ink-300">{SOURCE_ICON[row.source]}{row.source}</span></td>
                  <td className="px-3 py-3 text-sm"><p className="font-semibold text-ink-800 dark:text-ink-100">{row.tableCode ? `Table ${row.tableCode}` : row.customerName || statusLabel(row.serviceType)}</p>{row.customerName && row.tableCode && <p className="text-xs text-ink-400">{row.customerName}</p>}</td>
                  <td className="px-3 py-3 text-sm text-ink-600 dark:text-ink-300">{row.itemCount}</td>
                  <td className="tabular px-3 py-3 font-extrabold text-ink-900 dark:text-white">{money(row.totals.total)}</td>
                  <td className="px-3 py-3"><StatusPill status={row.status} /></td>
                  <td className="px-3 py-3"><StatusPill status={row.paymentStatus === 'paid' ? 'paid' : row.paymentStatus === 'refunded' ? 'cancelled' : row.paymentStatus} /></td>
                </tr>
              ))}
            </Table>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800">
              <span>Showing {(data.page - 1) * data.limit + 1}–{Math.min(data.page * data.limit, data.total)} of {data.total} orders</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <span className="font-semibold">Page {data.page} of {totalPages}</span>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <Drawer open={Boolean(selectedId)} onClose={() => setSelectedId(null)} title={order?.orderNo ?? 'Order details'}
        footer={order && !terminal && canKds ? (
          <div className="space-y-2">
            <div className="flex gap-2">
              {order.status === 'new' && (
                <Button full variant="success" loading={busy === 'accepted'} icon={<Check className="h-4 w-4" />} onClick={() => void changeStatus(order, 'accepted')}>Accept order</Button>
              )}
              {next && (
                <Button full loading={busy === next.status} icon={<ChefHat className="h-4 w-4" />} onClick={() => void changeStatus(order, next.status)}>{next.label}</Button>
              )}
            </div>
            <Button full variant="outline" className="text-rose-600 dark:text-rose-300" loading={busy === 'cancelled'} icon={<Ban className="h-4 w-4" />}
              onClick={() => { if (window.confirm(`Cancel order ${order.orderNo}? This cannot be undone.`)) void changeStatus(order, 'cancelled'); }}>
              Cancel order
            </Button>
          </div>
        ) : undefined}>
        {detail.isPending ? (
          <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-40 w-full" /><Skeleton className="h-28 w-full" /></div>
        ) : detail.isError || !order ? (
          <EmptyState icon={<ClipboardList className="h-5 w-5" />} title="Could not load order" description={(detail.error as Error)?.message ?? 'Please close and try again.'} />
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={order.status} />
              <Badge tone={order.paymentStatus === 'paid' ? 'success' : order.paymentStatus === 'refunded' ? 'danger' : 'warning'}>{statusLabel(order.paymentStatus)}</Badge>
              <Badge tone="neutral" className="capitalize">{statusLabel(order.source)} · {statusLabel(order.serviceType)}</Badge>
            </div>

            <div className="grid grid-cols-2 gap-2 text-sm">
              {[
                { label: 'Placed', value: dateTime(order.createdAt) },
                { label: 'Table', value: order.tableCode ? `Table ${order.tableCode}` : '—' },
                { label: 'Guest', value: order.customerName || 'Walk-in guest' },
                { label: 'Est. prep', value: `${order.estimateMinutes} min` },
              ].map((row) => (
                <div key={row.label} className="rounded-xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">{row.label}</p><p className="mt-0.5 truncate font-semibold text-ink-800 dark:text-ink-100">{row.value}</p></div>
              ))}
            </div>

            <div>
              <p className="label">Items ({order.lines.length})</p>
              <ul className="divide-y divide-ink-100 rounded-2xl border border-ink-200/70 dark:divide-ink-800 dark:border-ink-800">
                {order.lines.map((line) => (
                  <li key={line.id} className="flex items-start gap-3 p-3">
                    <span className="tabular grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-ink-100 text-xs font-black dark:bg-ink-800">{line.quantity}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-ink-900 dark:text-white">{line.name}{line.variantName ? <span className="font-medium text-ink-500"> · {line.variantName}</span> : null}</p>
                      {(line.options ?? []).length > 0 && <p className="text-[11px] text-ink-500">{(line.options ?? []).map((o) => o.name).join(', ')}</p>}
                      {line.instructions && <p className="text-[11px] italic text-amber-700 dark:text-amber-300">“{line.instructions}”</p>}
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-400"><Clock3 className="h-3 w-3" />{line.prepMinutes} min<StatusPill status={line.status} /></div>
                    </div>
                    <span className="tabular text-sm font-extrabold">{money(line.lineTotal)}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl bg-ink-50 p-4 text-sm dark:bg-ink-950">
              <div className="flex justify-between text-ink-500"><span>Subtotal</span><span className="tabular">{money(order.totals.subtotal)}</span></div>
              {order.totals.discount > 0 && <div className="mt-1 flex justify-between text-mint-700 dark:text-mint-300"><span>Discount</span><span className="tabular">− {money(order.totals.discount)}</span></div>}
              {order.totals.serviceCharge > 0 && <div className="mt-1 flex justify-between text-ink-500"><span>Service charge</span><span className="tabular">{money(order.totals.serviceCharge)}</span></div>}
              <div className="mt-1 flex justify-between text-ink-500"><span>Tax</span><span className="tabular">{money(order.totals.tax)}</span></div>
              {order.totals.rounding !== 0 && <div className="mt-1 flex justify-between text-ink-500"><span>Round off</span><span className="tabular">{money(order.totals.rounding)}</span></div>}
              <div className="mt-2 flex items-center justify-between border-t border-ink-200 pt-2 dark:border-ink-800"><span className="font-display text-base font-extrabold">Total</span><span className="tabular font-display text-xl font-black">{money(order.totals.total)}</span></div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              {canBill && (
                <Button variant="outline" icon={<FileText className="h-4 w-4" />} loading={busy === 'invoice'} onClick={() => void generateInvoice(order)}>
                  Generate invoice
                </Button>
              )}
              {order.publicId && (
                <a href={`/o/${order.publicId}`} target="_blank" rel="noreferrer" className="contents">
                  <Button variant="outline" full icon={<Receipt className="h-4 w-4" />}>Customer tracking link</Button>
                </a>
              )}
            </div>
          </div>
        )}
      </Drawer>
    </>
  );
}
