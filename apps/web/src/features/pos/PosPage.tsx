import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote, CheckCircle2, CreditCard, Download, HandCoins, History, Minus, Plus,
  Printer, Receipt, RefreshCw, Search, Share2, ShoppingBag, Smartphone, Split,
  Trash2, User, Wallet, Wifi, WifiOff,
} from 'lucide-react';
import type { CartLine, MenuItemView, OrderView, PaymentMethod, ServiceType } from '@restro/shared';
import { toMinor } from '@restro/shared';
import { api, tokens } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useRealtime } from '../../lib/socket';
import { cx, dateTime, money, statusLabel, statusTone, timeOnly } from '../../lib/format';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Modal,
  Select, Skeleton, Spinner, Textarea, useToast,
} from '../../components/ui';

/* ------------------------------- local types -------------------------------- */
type MenuRow = MenuItemView & { categoryName?: string; category?: string };
type TableRow = { id: string; code: string; status?: string; capacity?: number };
type CustomerRow = { id: string; name: string; phone: string; loyaltyPoints?: number };
type PaymentRow = { id: string; amount: number; method: PaymentMethod; status: string; createdAt?: string; reference?: string | null };
type InvoiceRow = { id: string; invoiceNo?: string; orderNo?: string; shareToken?: string; pdfUrl?: string };
type DrawerRow = { open?: boolean; status?: string; balance?: number; startedAt?: string; active?: boolean };

const idempotencyKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Request failed';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function asArray<T>(value: unknown, keys: string[] = []): T[] {
  if (Array.isArray(value)) return value as T[];
  const record = asRecord(value);
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[];
  }
  return [];
}

function normalizeMenu(data: unknown): MenuRow[] {
  const direct = asArray<MenuRow>(data, ['items', 'menuItems', 'menu']);
  if (direct.length) return direct.filter((item) => item && item.id);
  const categories = asArray<Record<string, unknown>>(asRecord(data).categories ?? asRecord(data).menu, ['categories', 'menu']);
  return categories.flatMap((category) =>
    asArray<MenuRow>(category.items ?? category.menuItems, ['items', 'menuItems']).map((item) => ({
      ...item,
      categoryName: String(category.name ?? category.label ?? ''),
    })),
  ).filter((item) => item && item.id);
}

function normalizeTables(data: unknown): TableRow[] {
  return asArray<TableRow>(data, ['tables', 'items', 'rows'])
    .filter((table) => table && table.id)
    .map((table) => ({ ...table, code: String(table.code ?? (table as unknown as { number?: string }).number ?? table.id.slice(0, 6)) }));
}

function normalizePayments(data: unknown): PaymentRow[] {
  return asArray<PaymentRow>(data, ['payments', 'items', 'rows']);
}

function mergeOrder(previous: OrderView | null, data: unknown): OrderView | null {
  if (!data || typeof data !== 'object') return previous;
  const patch = data as Partial<OrderView> & { order?: OrderView; totals?: OrderView['totals'] };
  const base = patch.order ?? previous;
  if (!base) return null;
  return {
    ...base,
    ...patch,
    totals: patch.totals ?? base.totals,
    lines: patch.lines ?? base.lines,
    order: undefined,
  } as OrderView;
}

const SERVICE_LABELS: Record<ServiceType, string> = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery' };
const PAYMENT_LABELS: Record<PaymentMethod, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', store_credit: 'Store credit', other: 'Other' };
const PAYMENT_ICONS: Record<PaymentMethod, ReactNode> = {
  cash: <Banknote className="h-5 w-5" />,
  upi: <Smartphone className="h-5 w-5" />,
  card: <CreditCard className="h-5 w-5" />,
  online: <Wallet className="h-5 w-5" />,
  store_credit: <HandCoins className="h-5 w-5" />,
  other: <Wallet className="h-5 w-5" />,
};

/* ------------------------- Razorpay Checkout (optional) ------------------------- */

interface RazorpayCheckoutInstance {
  open: () => void;
  on: (event: string, handler: (response: never) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckoutInstance;
  }
}

let razorpayScriptLoad: Promise<boolean> | null = null;

function loadRazorpayCheckout(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  if (!razorpayScriptLoad) {
    razorpayScriptLoad = new Promise<boolean>((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(Boolean(window.Razorpay));
      script.onerror = () => { razorpayScriptLoad = null; resolve(false); };
      document.head.appendChild(script);
    });
  }
  return razorpayScriptLoad;
}

/* ---------------------------------- page ----------------------------------- */
export default function PosPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { me, activeBranchId, hasPerm } = useAuth();
  const searchRef = useRef<HTMLInputElement>(null);
  const orderKeyRef = useRef(idempotencyKey());
  const paymentKeyRef = useRef(idempotencyKey());

  const canPos = hasPerm('pos.access');
  const canCreate = hasPerm('order.create');
  const canDiscount = hasPerm('discount.apply');
  const canPay = hasPerm('payment.process');
  const canBill = hasPerm('bill.generate');
  const canRefund = hasPerm('refund.approve');

  const [searchParams, setSearchParams] = useSearchParams();
  const [serviceType, setServiceType] = useState<ServiceType>(() => (searchParams.get('table') ? 'dine_in' : 'dine_in'));
  const [tableId, setTableId] = useState(() => searchParams.get('table') ?? '');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customizing, setCustomizing] = useState<MenuRow | null>(null);
  const [customQty, setCustomQty] = useState(1);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [choiceIds, setChoiceIds] = useState<string[]>([]);
  const [instructions, setInstructions] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [discountMajor, setDiscountMajor] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [phoneQuery, setPhoneQuery] = useState('');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [invoice, setInvoice] = useState<InvoiceRow | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payAmount, setPayAmount] = useState('');
  const [payReference, setPayReference] = useState('');
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitMode, setSplitMode] = useState<'equal' | 'custom'>('equal');
  const [splitParts, setSplitParts] = useState(2);
  const [splitAmounts, setSplitAmounts] = useState<string[]>(['', '']);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [printOrder, setPrintOrder] = useState<OrderView | null>(null);

  const invalidateAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['pos'] });
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
  }, [queryClient]);

  const menuQuery = useQuery({
    queryKey: ['pos', 'menu', activeBranchId],
    enabled: Boolean(activeBranchId) && canPos,
    queryFn: async (): Promise<unknown> => {
      try {
        return await api('/api/restaurant/menu-items');
      } catch {
        const branch = tokens.getBranch();
        return api(`/api/kiosk/bootstrap${branch ? `?branchId=${encodeURIComponent(branch)}` : ''}`, { auth: false });
      }
    },
  });

  const tablesQuery = useQuery({
    queryKey: ['pos', 'tables', activeBranchId],
    enabled: Boolean(activeBranchId) && canPos,
    queryFn: () => api<unknown>('/api/restaurant/tables'),
  });

  const drawerQuery = useQuery({
    queryKey: ['pos', 'drawer', activeBranchId],
    enabled: Boolean(activeBranchId) && canPos,
    retry: false,
    queryFn: () => api<unknown>('/api/pos/drawer/current'),
  });

  const orderQuery = useQuery({
    queryKey: ['pos', 'order', order?.id],
    enabled: Boolean(order?.id),
    queryFn: () => api<OrderView>(`/api/pos/orders/${order!.id}`),
  });

  const paymentsQuery = useQuery({
    queryKey: ['pos', 'payments', order?.id],
    enabled: Boolean(order?.id),
    queryFn: () => api<unknown>(`/api/pos/orders/${order!.id}/payments`),
  });

  const gatewayQuery = useQuery({
    queryKey: ['pos', 'payment-gateway', order?.id],
    enabled: payOpen && Boolean(order?.id),
    queryFn: () => api<unknown>(`/api/pos/orders/${order!.id}/payment-gateway`),
  });
  const gateway = asRecord(gatewayQuery.data);
  const razorpayKeyId = gateway.provider === 'razorpay' ? String(gateway.keyId ?? '') : '';
  const useRazorpay = Boolean(razorpayKeyId) && (payMethod === 'upi' || payMethod === 'card' || payMethod === 'online');

  const customerQuery = useQuery({
    queryKey: ['pos', 'customers', phoneQuery],
    enabled: phoneQuery.trim().length >= 6 && canPos,
    queryFn: () => api<unknown>(`/api/pos/customers/search?phone=${encodeURIComponent(phoneQuery.trim())}`),
  });

  const menuItems = useMemo(() => normalizeMenu(menuQuery.data), [menuQuery.data]);
  const tables = useMemo(() => normalizeTables(tablesQuery.data), [tablesQuery.data]);
  const payments = useMemo(() => normalizePayments(paymentsQuery.data), [paymentsQuery.data]);
  const customers = useMemo(() => asArray<CustomerRow>(customerQuery.data, ['customers', 'items', 'rows']), [customerQuery.data]);
  const activeOrder = orderQuery.data ?? order;
  const drawer = asRecord(drawerQuery.data) as DrawerRow;
  const drawerOpen = Boolean(drawer.open ?? (drawer.status ? drawer.status !== 'closed' : false));
  const shiftActive = Boolean(drawer.active ?? drawer.startedAt);

  const categories = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of menuItems) {
      const id = String(item.categoryId ?? 'uncategorized');
      if (!map.has(id)) map.set(id, item.categoryName ?? item.category ?? `Category ${id.slice(0, 6)}`);
    }
    return [{ id: 'all', name: 'All items' }, ...[...map.entries()].map(([id, name]) => ({ id, name }))];
  }, [menuItems]);

  const filteredItems = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return menuItems.filter((item) =>
      (category === 'all' || String(item.categoryId) === category) &&
      (!needle || item.name.toLowerCase().includes(needle) || (item.description ?? '').toLowerCase().includes(needle)),
    );
  }, [menuItems, category, search]);

  const cartSubtotal = cart.reduce((sum, line) => sum + line.lineTotal, 0);
  const paidMinor = payments.reduce((sum, payment) => sum + (payment.status === 'refunded' ? 0 : Number(payment.amount ?? 0)), 0);
  const orderDue = activeOrder ? Math.max(0, activeOrder.totals.total - paidMinor) : 0;

  const socketStatus = useRealtime(
    tokens.getAccess(),
    [`tenant:${me?.restaurantId ?? ''}`, `order:${activeOrder?.id ?? ''}`],
    (event, payload) => {
      if (['order.created', 'order.status', 'item.status', 'payment.created', 'payment.updated', 'invoice.generated'].includes(event)) {
        invalidateAll();
        if (activeOrder && asRecord(payload).orderId === activeOrder.id) void orderQuery.refetch();
      }
    },
  );

  /* Pre-select a table when arriving from the Captain app (/app/pos?table=<id>). */
  useEffect(() => {
    const fromQuery = searchParams.get('table');
    if (!fromQuery) return;
    setServiceType('dine_in');
    setTableId(fromQuery);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('table');
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (event.key === '/' && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === 'Escape') {
        setCustomizing(null);
        setPayOpen(false);
        setSplitOpen(false);
        setRefundOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function openCustomizer(item: MenuRow) {
    setCustomizing(item);
    setCustomQty(1);
    setVariantId(item.variants?.find((variant) => variant.available)?.id ?? null);
    setChoiceIds([]);
    setInstructions('');
  }

  function toggleChoice(groupId: string, choiceId: string, type: 'single' | 'multiple', required: boolean, min: number) {
    setChoiceIds((current) => {
      const groupChoices = customizing?.optionGroups?.find((group) => group.id === groupId)?.choices.map((choice) => choice.id) ?? [];
      const withoutGroup = current.filter((id) => !groupChoices.includes(id));
      if (type === 'single') return [...withoutGroup, choiceId];
      if (current.includes(choiceId)) return withoutGroup.filter((id) => id !== choiceId);
      const selectedInGroup = current.filter((id) => groupChoices.includes(id));
      if (required && selectedInGroup.length <= min) return [choiceId];
      return [...current, choiceId];
    });
  }

  function addCustomizedItem() {
    if (!customizing) return;
    const item = customizing;
    const variant = item.variants?.find((entry) => entry.id === variantId);
    const options = item.optionGroups?.flatMap((group) => group.choices.filter((choice) => choiceIds.includes(choice.id))) ?? [];
    const invalid = item.optionGroups?.some((group) => group.required && group.choices.filter((choice) => choiceIds.includes(choice.id)).length < group.min);
    if (invalid) {
      toast('Select required options', 'Some option groups need a selection.', 'error');
      return;
    }
    const unitPrice = item.price + (variant?.priceDelta ?? 0) + options.reduce((sum, choice) => sum + choice.priceDelta, 0);
    const line: CartLine = {
      clientId: idempotencyKey(),
      menuItemId: item.id,
      variantId: variant?.id ?? null,
      quantity: customQty,
      optionChoiceIds: choiceIds,
      instructions: instructions.trim() || null,
      unitPrice,
      lineTotal: unitPrice * customQty,
      dietary: item.dietary ?? [],
    };
    setCart((current) => [...current, line]);
    setCustomizing(null);
    toast(`${item.name} added`, `${customQty} × ${money(unitPrice)}`, 'info');
  }

  function changeQty(clientId: string, delta: number) {
    setCart((current) => current
      .map((line) => line.clientId === clientId ? { ...line, quantity: line.quantity + delta } : line)
      .filter((line) => line.quantity > 0));
  }

  function addKnownItem(item: MenuRow) {
    const variant = item.variants?.find((entry) => entry.available);
    setCart((current) => [...current, {
      clientId: idempotencyKey(),
      menuItemId: item.id,
      variantId: variant?.id ?? null,
      quantity: 1,
      optionChoiceIds: [],
      instructions: null,
      unitPrice: item.price + (variant?.priceDelta ?? 0),
      lineTotal: item.price + (variant?.priceDelta ?? 0),
      dietary: item.dietary ?? [],
    }]);
  }

  const createOrder = useMutation({
    mutationFn: () => {
      const key = orderKeyRef.current;
      return api<OrderView>('/api/pos/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: {
          serviceType,
          tableId: serviceType === 'dine_in' ? (tableId || null) : null,
          lines: cart.map((line) => ({
            menuItemId: line.menuItemId,
            variantId: line.variantId,
            quantity: line.quantity,
            optionChoiceIds: line.optionChoiceIds,
            instructions: line.instructions,
          })),
          couponCode: couponCode.trim() || null,
          discountAmount: discountMajor ? toMinor(Number(discountMajor)) : 0,
          customerId,
          customerPhone: customerPhone.trim() || null,
          customerName: customerName.trim() || null,
          payAtCounter: true,
          notes: null,
          idempotencyKey: key,
        },
      });
    },
    onSuccess: (data) => {
      setOrder(data);
      setCart([]);
      setCouponCode('');
      setDiscountMajor('');
      orderKeyRef.current = idempotencyKey();
      toast('Order created', `${data.orderNo} · ${money(data.totals.total)}`);
      invalidateAll();
      void queryClient.invalidateQueries({ queryKey: ['pos', 'order', data.id] });
    },
    onError: (error) => toast('Could not create order', errorMessage(error), 'error'),
  });

  const applyDiscount = useMutation({
    mutationFn: () => api<unknown>(`/api/pos/orders/${activeOrder!.id}/discount`, {
      method: 'POST',
      body: { amount: discountMajor ? toMinor(Number(discountMajor)) : 0, couponCode: couponCode.trim() || null },
    }),
    onSuccess: (data) => {
      setOrder((previous) => mergeOrder(previous, data));
      void queryClient.invalidateQueries({ queryKey: ['pos', 'order', activeOrder?.id] });
      toast('Discount applied');
    },
    onError: (error) => toast('Discount failed', errorMessage(error), 'error'),
  });

  const recordPayment = useMutation({
    mutationFn: () => {
      const key = paymentKeyRef.current;
      return api<unknown>(`/api/pos/orders/${activeOrder!.id}/payments`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: {
          amount: toMinor(Number(payAmount || 0)),
          method: payMethod,
          reference: payReference.trim() || null,
          idempotencyKey: key,
        },
      });
    },
    onSuccess: (data) => {
      setOrder((previous) => mergeOrder(previous, data));
      paymentKeyRef.current = idempotencyKey();
      setPayOpen(false);
      setPayAmount('');
      setPayReference('');
      toast('Payment recorded', 'Receipt totals refreshed from server.');
      invalidateAll();
      void queryClient.invalidateQueries({ queryKey: ['pos', 'payments', activeOrder?.id] });
      void queryClient.invalidateQueries({ queryKey: ['pos', 'order', activeOrder?.id] });
    },
    onError: (error) => toast('Payment failed', errorMessage(error), 'error'),
  });

  const razorpayPayment = useMutation({
    mutationFn: async () => {
      const amountMinor = toMinor(Number(payAmount || 0));
      const created = asRecord(await api<unknown>(`/api/pos/orders/${activeOrder!.id}/payments/razorpay/create-order`, {
        method: 'POST',
        body: { amount: amountMinor },
      }));
      if (!(await loadRazorpayCheckout()) || !window.Razorpay) {
        throw new Error('Could not load Razorpay checkout. Check the connection and try again.');
      }
      const key = paymentKeyRef.current;
      return new Promise<unknown>((resolve, reject) => {
        const checkout = new window.Razorpay!({
          key: razorpayKeyId,
          order_id: String(created.razorpayOrderId ?? ''),
          amount: Number(created.amount ?? amountMinor),
          currency: String(created.currency ?? 'INR'),
          name: 'RestroOS',
          description: 'Restaurant payment',
          theme: { color: '#f97316' },
          handler: (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
            api<unknown>(`/api/pos/orders/${activeOrder!.id}/payments/razorpay/verify`, {
              method: 'POST',
              headers: { 'Idempotency-Key': key },
              body: {
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature,
                idempotencyKey: key,
              },
            }).then(resolve).catch(reject);
          },
        });
        checkout.on('payment.failed', (response: never) => {
          const failed = asRecord(response);
          const error = asRecord(failed.error);
          reject(new Error(String(error.description ?? 'The payment did not complete. Please try again.')));
        });
        checkout.open();
      });
    },
    onSuccess: (data) => {
      setOrder((previous) => mergeOrder(previous, data));
      paymentKeyRef.current = idempotencyKey();
      setPayOpen(false);
      setPayAmount('');
      setPayReference('');
      toast('Payment completed', 'Razorpay payment verified and recorded.');
      invalidateAll();
      void queryClient.invalidateQueries({ queryKey: ['pos', 'payments', activeOrder?.id] });
      void queryClient.invalidateQueries({ queryKey: ['pos', 'order', activeOrder?.id] });
    },
    onError: (error) => toast('Payment failed', errorMessage(error), 'error'),
  });

  const generateInvoice = useMutation({
    mutationFn: () => api<unknown>(`/api/invoices/orders/${activeOrder!.id}/generate`, { method: 'POST' }),
    onSuccess: (data) => {
      const record = asRecord(data);
      const invoiceRecord = asRecord(record.invoice);
      const row: InvoiceRow = {
        id: String(invoiceRecord.id ?? record.id ?? activeOrder?.id ?? ''),
        invoiceNo: (invoiceRecord.invoiceNo ?? record.invoiceNo) as string | undefined,
        shareToken: (invoiceRecord.shareToken ?? record.shareToken) as string | undefined,
        pdfUrl: (invoiceRecord.pdfUrl ?? record.pdfUrl) as string | undefined,
      };
      setInvoice(row);
      toast('Invoice generated', row.invoiceNo ? `Invoice ${row.invoiceNo}` : 'Ready to print or share.');
      invalidateAll();
    },
    onError: (error) => toast('Invoice generation failed', errorMessage(error), 'error'),
  });

  const sendInvoice = useMutation({
    mutationFn: () => api<unknown>(`/api/invoices/${invoice!.id}/send`, {
      method: 'POST',
      body: { channel: 'whatsapp', phone: customerPhone.trim() || undefined },
    }),
    onSuccess: () => toast('Invoice sent', 'WhatsApp delivery has been queued.'),
    onError: (error) => toast('Could not send invoice', errorMessage(error), 'error'),
  });

  const splitBill = useMutation({
    mutationFn: () => api<unknown>(`/api/pos/orders/${activeOrder!.id}/split`, {
      method: 'POST',
      body: splitMode === 'equal'
        ? { mode: 'equal', parts: splitParts }
        : { mode: 'custom', amounts: splitAmounts.map((amount) => toMinor(Number(amount || 0))) },
    }),
    onSuccess: () => {
      setSplitOpen(false);
      toast('Bill split recorded');
      invalidateAll();
    },
    onError: (error) => toast('Split failed', errorMessage(error), 'error'),
  });

  const refund = useMutation({
    mutationFn: () => api<unknown>(`/api/pos/orders/${activeOrder!.id}/refunds`, {
      method: 'POST',
      body: { amount: toMinor(Number(refundAmount || 0)), reason: refundReason.trim() },
    }),
    onSuccess: () => {
      setRefundOpen(false);
      setRefundAmount('');
      setRefundReason('');
      toast('Refund requested', 'Manager approval recorded.');
      invalidateAll();
    },
    onError: (error) => toast('Refund failed', errorMessage(error), 'error'),
  });

  const drawerAction = useMutation({
    mutationFn: (action: 'open' | 'close') => api<unknown>(`/api/pos/drawer/${action}`, { method: 'POST', body: {} }),
    onSuccess: (_data, action) => {
      toast(`Drawer ${action === 'open' ? 'opened' : 'closed'}`);
      void queryClient.invalidateQueries({ queryKey: ['pos', 'drawer'] });
    },
    onError: (error) => toast('Drawer update failed', errorMessage(error), 'error'),
  });

  const shiftAction = useMutation({
    mutationFn: (action: 'start' | 'end') => api<unknown>(`/api/pos/shifts/${action}`, { method: 'POST', body: {} }),
    onSuccess: (_data, action) => {
      toast(`Shift ${action === 'start' ? 'started' : 'ended'}`);
      void queryClient.invalidateQueries({ queryKey: ['pos', 'drawer'] });
    },
    onError: (error) => toast('Shift update failed', errorMessage(error), 'error'),
  });

  async function openPdf(download: boolean) {
    if (!invoice?.id) {
      toast('Generate an invoice first', undefined, 'info');
      return;
    }
    if (invoice.pdfUrl) {
      if (download) {
        const anchor = document.createElement('a');
        anchor.href = invoice.pdfUrl;
        anchor.download = `${invoice.invoiceNo ?? 'invoice'}.pdf`;
        anchor.click();
      } else window.open(invoice.pdfUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
    const headers: Record<string, string> = {};
    const access = tokens.getAccess();
    const branch = tokens.getBranch();
    if (access) headers.authorization = `Bearer ${access}`;
    if (branch) headers['x-branch-id'] = branch;
    try {
      const response = await fetch(`${base}/api/invoices/${invoice.id}/pdf`, { headers });
      if (!response.ok) throw new Error(`PDF request failed (${response.status})`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      if (download) {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${invoice.invoiceNo ?? 'invoice'}.pdf`;
        anchor.click();
      } else window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) {
      toast('Could not open PDF', errorMessage(error), 'error');
    }
  }

  function printReceipt() {
    if (!activeOrder) {
      toast('No order to print', 'Create an order first.', 'info');
      return;
    }
    setPrintOrder(activeOrder);
    window.setTimeout(() => window.print(), 80);
  }

  if (!canPos) {
    return <EmptyState title="POS access required" description="Ask an administrator for point-of-sale access." />;
  }

  return (
    <div className="space-y-4">
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          .pos-print, .pos-print * { visibility: visible !important; }
          .pos-print { position: absolute; left: 0; top: 0; width: 100%; background: white; color: black; padding: 24px; }
        }
      `}</style>

      <PageHeader
        title="Point of Sale"
        subtitle={`${activeBranchId ? 'Active branch' : 'Select a branch'} · ${drawerOpen ? 'Drawer open' : 'Drawer closed'} · ${shiftActive ? 'Shift active' : 'No active shift'}`}
        actions={
          <>
            <Button size="sm" variant="outline" icon={socketStatus === 'open' ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />} onClick={() => invalidateAll()}>
              {socketStatus === 'open' ? 'Live' : 'Reconnecting'}
            </Button>
            <Button size="sm" variant="outline" icon={<Printer className="h-4 w-4" />} onClick={printReceipt}>Print</Button>
            {drawerOpen
              ? <Button size="sm" variant="secondary" icon={<HandCoins className="h-4 w-4" />} loading={drawerAction.isPending} onClick={() => drawerAction.mutate('close')}>Close drawer</Button>
              : <Button size="sm" variant="success" icon={<HandCoins className="h-4 w-4" />} loading={drawerAction.isPending} onClick={() => drawerAction.mutate('open')}>Open drawer</Button>}
            {shiftActive
              ? <Button size="sm" variant="outline" loading={shiftAction.isPending} onClick={() => shiftAction.mutate('end')}>End shift</Button>
              : <Button size="sm" variant="primary" loading={shiftAction.isPending} onClick={() => shiftAction.mutate('start')}>Start shift</Button>}
          </>
        }
      />

      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
          {(Object.keys(SERVICE_LABELS) as ServiceType[]).map((type) => (
            <button
              key={type}
              onClick={() => setServiceType(type)}
              className={cx('rounded-lg px-3 py-1.5 text-xs font-semibold transition', serviceType === type ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}
            >
              {SERVICE_LABELS[type]}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {serviceType === 'dine_in' && (
            <Select value={tableId} onChange={(event) => setTableId(event.target.value)} className="sm:w-44" aria-label="Select table">
              <option value="">No table selected</option>
              {tables.map((table) => <option key={table.id} value={table.id}>{table.code}{table.status ? ` · ${table.status}` : ''}</option>)}
            </Select>
          )}
          <Input
            value={phoneQuery}
            onChange={(event) => setPhoneQuery(event.target.value)}
            placeholder="Search customer by phone"
            inputMode="tel"
            className="sm:w-56"
            aria-label="Search customer by phone"
          />
        </div>
        {customers.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {customers.map((customer) => (
              <button
                key={customer.id}
                onClick={() => { setCustomerId(customer.id); setCustomerPhone(customer.phone); setCustomerName(customer.name); setPhoneQuery(customer.phone); toast(customer.name, 'Customer linked to this order.', 'info'); }}
                className="rounded-lg bg-ink-50 px-2 py-1 text-xs font-semibold text-ink-600 hover:bg-ink-100 dark:bg-ink-800 dark:text-ink-200"
              >
                <User className="mr-1 inline h-3 w-3" />{customer.name} · {customer.phone}
              </button>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)] xl:grid-cols-[minmax(0,1fr)_380px_340px]">
        {/* ---------------------------------- menu ------------------------------- */}
        <Card className="min-w-0">
          <CardHeader
            title="Menu"
            subtitle={`${menuItems.length} items available`}
            action={<Badge tone="info">Press / to search</Badge>}
          />
          <div className="relative mb-3">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <Input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search dishes…" className="pl-9" aria-label="Search menu items" />
          </div>
          <div className="no-scrollbar mb-4 flex gap-2 overflow-x-auto pb-1">
            {categories.map((entry) => (
              <button
                key={entry.id}
                onClick={() => setCategory(entry.id)}
                className={cx('shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition', category === entry.id ? 'bg-ember-500 text-white' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}
              >
                {entry.name}
              </button>
            ))}
          </div>
          {menuQuery.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-32" />)}</div>
          ) : filteredItems.length === 0 ? (
            <EmptyState title="No menu items found" description={menuQuery.isError ? errorMessage(menuQuery.error) : 'Try a different search or category.'} icon={<Search className="h-5 w-5" />} />
          ) : (
            <div className="grid max-h-[68vh] gap-3 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3">
              {filteredItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => openCustomizer(item)}
                  disabled={!item.available}
                  className="group flex h-32 flex-col justify-between rounded-xl border border-ink-100 bg-white p-3 text-left transition hover:border-ember-300 hover:shadow-soft disabled:opacity-50 dark:border-ink-800 dark:bg-ink-950/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-ink-800 dark:text-white">{item.name}</p>
                      <p className="mt-1 line-clamp-2 text-xs text-ink-400">{item.description ?? '—'}</p>
                    </div>
                    {!item.available && <Badge tone="danger">Sold out</Badge>}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="tabular text-sm font-extrabold text-ember-600">{money(item.price)}</span>
                    <span className="grid h-7 w-7 place-items-center rounded-lg bg-ember-50 text-ember-600 transition group-hover:bg-ember-500 group-hover:text-white dark:bg-ember-900/30"><Plus className="h-4 w-4" /></span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>

        {/* -------------------------------- ticket ------------------------------- */}
        <Card className="min-w-0">
          <CardHeader
            title={activeOrder ? activeOrder.orderNo : 'Current order'}
            subtitle={activeOrder ? `${statusLabel(activeOrder.status)} · ${timeOnly(activeOrder.createdAt)}` : `${SERVICE_LABELS[serviceType]}${tableId ? ` · Table ${tables.find((table) => table.id === tableId)?.code ?? tableId.slice(0, 6)}` : ''}`}
            action={activeOrder ? <StatusPill status={activeOrder.status} /> : <Badge tone="neutral">Draft</Badge>}
          />
          {!activeOrder && (
            <>
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-400">{cart.length} lines</span>
                <Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setCart([])} disabled={cart.length === 0}>Clear</Button>
              </div>
              {cart.length === 0 ? (
                <EmptyState title="Your ticket is empty" description="Tap a menu item to add it to this order." icon={<ShoppingBag className="h-5 w-5" />} />
              ) : (
                <div className="max-h-[46vh] space-y-2 overflow-y-auto">
                  {cart.map((line) => {
                    const item = menuItems.find((entry) => entry.id === line.menuItemId);
                    return (
                      <div key={line.clientId} className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold">{item?.name ?? line.menuItemId.slice(0, 8)}</p>
                            <p className="text-xs text-ink-400">{money(line.unitPrice)} each</p>
                            {line.instructions && <p className="mt-1 text-xs italic text-ink-500">“{line.instructions}”</p>}
                          </div>
                          <span className="tabular text-sm font-bold">{money(line.lineTotal)}</span>
                        </div>
                        <div className="mt-2 flex items-center justify-between">
                          <div className="flex items-center gap-1">
                            <IconButton label="Decrease quantity" className="h-7 w-7" onClick={() => changeQty(line.clientId, -1)}><Minus className="h-3 w-3" /></IconButton>
                            <span className="tabular w-6 text-center text-sm font-bold">{line.quantity}</span>
                            <IconButton label="Increase quantity" className="h-7 w-7" onClick={() => changeQty(line.clientId, 1)}><Plus className="h-3 w-3" /></IconButton>
                          </div>
                          <IconButton label="Remove line" className="h-7 w-7 text-rose-500" onClick={() => setCart((current) => current.filter((entry) => entry.clientId !== line.clientId))}><Trash2 className="h-3.5 w-3.5" /></IconButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {canDiscount && <Field label="Discount (₹)"><Input value={discountMajor} onChange={(event) => setDiscountMajor(event.target.value)} inputMode="decimal" placeholder="0.00" /></Field>}
                {canDiscount && <Field label="Coupon"><Input value={couponCode} onChange={(event) => setCouponCode(event.target.value)} placeholder="Coupon code" /></Field>}
              </div>
              <div className="mt-4 space-y-1 border-t border-ink-100 pt-3 text-sm dark:border-ink-800">
                <div className="flex justify-between text-ink-500"><span>Subtotal</span><span className="tabular">{money(cartSubtotal)}</span></div>
                <p className="text-xs text-ink-400">GST, service charge and rounding are calculated by the server when the order is created.</p>
                <div className="flex justify-between pt-2 text-base font-extrabold"><span>Estimated</span><span className="tabular">{money(Math.max(0, cartSubtotal - (discountMajor ? toMinor(Number(discountMajor || 0)) : 0)))}</span></div>
              </div>
              <Button full size="lg" className="mt-4" icon={<ShoppingBag className="h-4 w-4" />} loading={createOrder.isPending} disabled={cart.length === 0 || !canCreate} onClick={() => createOrder.mutate()}>
                Create order
              </Button>
              {!canCreate && <p className="mt-2 text-center text-xs text-rose-500">You don't have permission to create orders.</p>}
            </>
          )}

          {activeOrder && (
            <>
              <div className="max-h-[42vh] space-y-1 overflow-y-auto">
                {activeOrder.lines.map((line) => (
                  <div key={line.id} className="flex items-start justify-between gap-2 rounded-lg px-2 py-2 odd:bg-ink-50 dark:odd:bg-ink-800/40">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{line.quantity} × {line.name}{line.variantName ? ` (${line.variantName})` : ''}</p>
                      <div className="flex flex-wrap gap-1">
                        {line.options?.map((option, index) => <span key={index} className="text-[11px] text-ink-400">{option.name}</span>)}
                        {line.instructions && <span className="text-[11px] italic text-ink-400">{line.instructions}</span>}
                        {line.dietary.includes('veg') && <Badge tone="success">Veg</Badge>}
                      </div>
                    </div>
                    <span className="tabular shrink-0 text-sm font-bold">{money(line.lineTotal)}</span>
                  </div>
                ))}
              </div>
              <div className="mt-4 space-y-1 border-t border-ink-100 pt-3 text-sm dark:border-ink-800">
                <Row label="Subtotal" value={money(activeOrder.totals.subtotal)} />
                <Row label="Discount" value={`− ${money(activeOrder.totals.discount)}`} />
                <Row label="GST / tax" value={money(activeOrder.totals.tax)} />
                <Row label="Service charge" value={money(activeOrder.totals.serviceCharge)} />
                <Row label="Rounding" value={money(activeOrder.totals.rounding)} />
                <div className="flex justify-between pt-2 text-base font-extrabold"><span>Order total</span><span className="tabular">{money(activeOrder.totals.total)}</span></div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {canDiscount && <Button size="sm" variant="outline" loading={applyDiscount.isPending} onClick={() => applyDiscount.mutate()}>Apply discount</Button>}
                <Button size="sm" variant="secondary" icon={<Receipt className="h-4 w-4" />} loading={generateInvoice.isPending} disabled={!canBill} onClick={() => generateInvoice.mutate()}>Generate invoice</Button>
                <Button size="sm" variant="outline" onClick={() => setOrder(null)}>New order</Button>
              </div>
            </>
          )}
        </Card>

        {/* ----------------------------- payments -------------------------------- */}
        <Card className="min-w-0 xl:block">
          <CardHeader title="Payments & summary" subtitle={activeOrder ? `${money(activeOrder.totals.total)} total` : 'Create an order to accept payments'} />
          <div className="space-y-4">
            <div className="rounded-xl bg-ink-50 p-4 dark:bg-ink-800/50">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Amount due</p>
              <p className="tabular mt-1 font-display text-3xl font-extrabold text-ink-900 dark:text-white">{money(orderDue)}</p>
              <p className="mt-1 text-xs text-ink-500">Paid {money(paidMinor)} · Balance {money(orderDue)}</p>
            </div>

            {activeOrder ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  {(['cash', 'upi', 'card', 'online'] as PaymentMethod[]).map((method) => (
                    <button
                      key={method}
                      onClick={() => { setPayMethod(method); setPayAmount(String(Math.max(0, orderDue) / 100)); setPayOpen(true); }}
                      disabled={!canPay || orderDue === 0}
                      className="flex flex-col items-center gap-1 rounded-xl border border-ink-100 p-3 text-xs font-semibold text-ink-600 transition hover:border-ember-300 hover:text-ember-600 disabled:opacity-40 dark:border-ink-800 dark:text-ink-300"
                    >
                      {PAYMENT_ICONS[method]}<span>{PAYMENT_LABELS[method]}</span>
                    </button>
                  ))}
                </div>
                {!canPay && <p className="text-xs text-rose-500">Payment permission required.</p>}

                <div>
                  <p className="mb-2 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-ink-400"><History className="h-3.5 w-3.5" /> Recent payments</p>
                  {paymentsQuery.isLoading ? <Skeleton className="h-20" /> : payments.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-ink-200 p-3 text-center text-xs text-ink-400 dark:border-ink-700">No payments recorded yet.</p>
                  ) : (
                    <div className="space-y-1">
                      {payments.slice(-5).reverse().map((payment) => (
                        <div key={payment.id} className="flex items-center justify-between rounded-lg bg-ink-50 px-2 py-2 text-xs dark:bg-ink-800/50">
                          <span className="flex items-center gap-1 font-semibold">{PAYMENT_ICONS[payment.method] ?? <Wallet className="h-3 w-3" />}{PAYMENT_LABELS[payment.method] ?? payment.method}</span>
                          <span className="flex items-center gap-2"><span className="tabular font-bold">{money(payment.amount)}</span><StatusPill status={payment.status} /></span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button size="sm" variant="outline" icon={<Split className="h-4 w-4" />} disabled={!canPay} onClick={() => { setSplitMode('equal'); setSplitOpen(true); }}>Split bill</Button>
                  <Button size="sm" variant="outline" icon={<Download className="h-4 w-4" />} disabled={!invoice?.id || !canBill} onClick={() => void openPdf(true)}>Download PDF</Button>
                  <Button size="sm" variant="outline" icon={<Receipt className="h-4 w-4" />} disabled={!invoice?.id || !canBill} onClick={() => void openPdf(false)}>Open PDF</Button>
                  <Button size="sm" variant="outline" icon={<Share2 className="h-4 w-4" />} disabled={!invoice?.id || !canBill || sendInvoice.isPending} loading={sendInvoice.isPending} onClick={() => sendInvoice.mutate()}>WhatsApp</Button>
                  {canRefund && <Button size="sm" variant="danger" className="col-span-2" onClick={() => setRefundOpen(true)}>Request refund</Button>}
                </div>
              </>
            ) : (
              <EmptyState title="No active order" description="Payments, invoices and refunds appear here after an order is created." icon={<Wallet className="h-5 w-5" />} />
            )}
          </div>
        </Card>
      </div>

      {/* ------------------------------- customizer ------------------------------ */}
      <Modal
        open={Boolean(customizing)}
        onClose={() => setCustomizing(null)}
        title={customizing?.name ?? 'Customize item'}
        size="md"
        footer={<><Button variant="ghost" onClick={() => setCustomizing(null)}>Cancel</Button><Button icon={<Plus className="h-4 w-4" />} onClick={addCustomizedItem}>Add to ticket</Button></>}
      >
        {customizing && (
          <div className="space-y-4">
            <p className="text-sm text-ink-500">{customizing.description}</p>
            {customizing.variants?.length > 0 && (
              <div>
                <p className="label">Variant</p>
                <div className="flex flex-wrap gap-2">
                  {customizing.variants.map((variant) => (
                    <button
                      key={variant.id}
                      disabled={!variant.available}
                      onClick={() => setVariantId(variant.id)}
                      className={cx('rounded-xl border px-3 py-2 text-xs font-semibold', variantId === variant.id ? 'border-ember-400 bg-ember-50 text-ember-700 dark:bg-ember-900/30' : 'border-ink-200 text-ink-500 dark:border-ink-700', !variant.available && 'opacity-40')}
                    >
                      {variant.name} {variant.priceDelta ? `+${money(variant.priceDelta)}` : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {customizing.optionGroups?.map((group) => (
              <div key={group.id}>
                <p className="label">{group.name} {group.required && <span className="text-rose-500">* required</span>}</p>
                <div className="flex flex-wrap gap-2">
                  {group.choices.map((choice) => (
                    <button
                      key={choice.id}
                      disabled={!choice.available}
                      onClick={() => toggleChoice(group.id, choice.id, group.type, group.required, group.min)}
                      className={cx('rounded-xl border px-3 py-2 text-xs font-semibold', choiceIds.includes(choice.id) ? 'border-ember-400 bg-ember-50 text-ember-700 dark:bg-ember-900/30' : 'border-ink-200 text-ink-500 dark:border-ink-700', !choice.available && 'opacity-40')}
                    >
                      {choice.name}{choice.priceDelta ? ` +${money(choice.priceDelta)}` : ''}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <Field label="Instructions"><Textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="e.g. less spicy, no onion" /></Field>
            <Field label="Quantity">
              <div className="flex items-center gap-3">
                <IconButton label="Decrease" onClick={() => setCustomQty((value) => Math.max(1, value - 1))}><Minus className="h-4 w-4" /></IconButton>
                <span className="tabular w-8 text-center text-lg font-extrabold">{customQty}</span>
                <IconButton label="Increase" onClick={() => setCustomQty((value) => value + 1)}><Plus className="h-4 w-4" /></IconButton>
              </div>
            </Field>
          </div>
        )}
      </Modal>

      {/* -------------------------------- payment ------------------------------- */}
      <Modal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        title={`Record ${PAYMENT_LABELS[payMethod]} payment`}
        footer={<><Button variant="ghost" onClick={() => setPayOpen(false)}>Cancel</Button>{useRazorpay
          ? <Button icon={<CreditCard className="h-4 w-4" />} loading={razorpayPayment.isPending} onClick={() => razorpayPayment.mutate()}>Pay with Razorpay</Button>
          : <Button icon={<CheckCircle2 className="h-4 w-4" />} loading={recordPayment.isPending} onClick={() => recordPayment.mutate()}>Record payment</Button>}</>}
      >
        <div className="space-y-3">
          <Field label="Amount (₹)" hint={`Outstanding: ${money(orderDue)}. Partial payments are supported.`}>
            <Input value={payAmount} onChange={(event) => setPayAmount(event.target.value)} inputMode="decimal" autoFocus />
          </Field>
          {useRazorpay && (
            <div className="rounded-xl border border-ember-500/30 bg-ember-500/10 p-3 text-xs text-ember-700 dark:text-ember-200">
              You’ll continue to Razorpay’s secure checkout (UPI, cards, netbanking, wallets). The payment is only recorded here after Razorpay verifies it.
            </div>
          )}
          {!useRazorpay && <Field label="Reference / UPI ID (optional)"><Input value={payReference} onChange={(event) => setPayReference(event.target.value)} placeholder="Transaction reference" /></Field>}
          <div className="rounded-xl bg-ink-50 p-3 text-xs text-ink-500 dark:bg-ink-800/50">Idempotency key: <span className="font-mono">{paymentKeyRef.current.slice(0, 18)}…</span></div>
        </div>
      </Modal>

      {/* --------------------------------- split -------------------------------- */}
      <Modal
        open={splitOpen}
        onClose={() => setSplitOpen(false)}
        title="Split bill"
        footer={<><Button variant="ghost" onClick={() => setSplitOpen(false)}>Cancel</Button><Button loading={splitBill.isPending} onClick={() => splitBill.mutate()}>Save split</Button></>}
      >
        <div className="space-y-4">
          <div className="flex gap-2">
            {(['equal', 'custom'] as const).map((mode) => (
              <Button key={mode} size="sm" variant={splitMode === mode ? 'primary' : 'outline'} onClick={() => setSplitMode(mode)}>{mode === 'equal' ? 'Equal parts' : 'Custom amounts'}</Button>
            ))}
          </div>
          {splitMode === 'equal' ? (
            <Field label="Number of parts">
              <Input type="number" min={2} max={20} value={splitParts} onChange={(event) => setSplitParts(Math.max(2, Number(event.target.value || 2)))} />
            </Field>
          ) : (
            <div className="space-y-2">
              {splitAmounts.map((amount, index) => (
                <Field key={index} label={`Part ${index + 1} (₹)`}>
                  <Input value={amount} inputMode="decimal" onChange={(event) => setSplitAmounts((current) => current.map((entry, position) => position === index ? event.target.value : entry))} />
                </Field>
              ))}
              <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setSplitAmounts((current) => [...current, ''])}>Add part</Button>
            </div>
          )}
        </div>
      </Modal>

      {/* -------------------------------- refund -------------------------------- */}
      <Modal
        open={refundOpen}
        onClose={() => setRefundOpen(false)}
        title="Request refund"
        footer={<><Button variant="ghost" onClick={() => setRefundOpen(false)}>Cancel</Button><Button variant="danger" loading={refund.isPending} onClick={() => refund.mutate()}>Submit refund</Button></>}
      >
        <div className="space-y-3">
          <Field label="Refund amount (₹)"><Input value={refundAmount} inputMode="decimal" onChange={(event) => setRefundAmount(event.target.value)} /></Field>
          <Field label="Reason"><Textarea value={refundReason} onChange={(event) => setRefundReason(event.target.value)} placeholder="Reason for refund" /></Field>
          <p className="text-xs text-ink-500">Refunds require the refund.approve permission.</p>
        </div>
      </Modal>

      {/* ------------------------------ print view ------------------------------- */}
      {printOrder && (
        <div className="pos-print hidden print:block">
          <h1 className="text-xl font-black">Receipt</h1>
          <p className="text-sm">{printOrder.orderNo} · {dateTime(printOrder.createdAt)}</p>
          {printOrder.customerName && <p className="text-sm">{printOrder.customerName}</p>}
          <hr className="my-2" />
          {printOrder.lines.map((line) => (
            <p key={line.id} className="flex justify-between text-sm"><span>{line.quantity} × {line.name}</span><span>{money(line.lineTotal)}</span></p>
          ))}
          <hr className="my-2" />
          <p className="flex justify-between text-sm"><span>Subtotal</span><span>{money(printOrder.totals.subtotal)}</span></p>
          <p className="flex justify-between text-sm"><span>Discount</span><span>{money(printOrder.totals.discount)}</span></p>
          <p className="flex justify-between text-sm"><span>Tax</span><span>{money(printOrder.totals.tax)}</span></p>
          <p className="flex justify-between text-sm"><span>Service charge</span><span>{money(printOrder.totals.serviceCharge)}</span></p>
          <p className="flex justify-between text-lg font-black"><span>Total</span><span>{money(printOrder.totals.total)}</span></p>
          <p className="mt-4 text-center text-xs">Thank you for dining with us</p>
        </div>
      )}

      {/* draft-only quick add for keyboard users */}
      {!activeOrder && filteredItems.length > 0 && cart.length === 0 && (
        <div className="hidden">
          {filteredItems.slice(0, 1).map((item) => <button key={item.id} onClick={() => addKnownItem(item)} />)}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between text-ink-500"><span>{label}</span><span className={cx('tabular', value.startsWith('−') && 'text-mint-600')}>{value}</span></div>;
}

function StatusPill({ status }: { status: string }) {
  return <span className={cx('chip capitalize', statusTone[status] ?? statusTone.neutral)}>{statusLabel(status)}</span>;
}
