import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, Check, CheckCircle2, ChevronLeft, Clock3, Flame, Minus, Plus, Printer,
  QrCode, ShoppingBag, Sparkles, Store, Trash2, UtensilsCrossed,
} from 'lucide-react';
import { Badge, Button, EmptyState, Field, IconButton, Input, Modal, Select, Skeleton, Textarea, useToast } from '../../components/ui';
import { ApiError, api } from '../../lib/api';
import { cx, money, timeOnly } from '../../lib/format';

/* --------------------------------- types ---------------------------------- */
interface KioskChoice { id: string; name: string; priceDelta: number; available: boolean; dietary: string[] }
interface KioskGroup { id: string; name: string; required: boolean; min: number; max: number; type: string; choices: KioskChoice[] }
interface KioskItem {
  id: string; category_id: string; name: string; description: string | null; image_url: string | null;
  base_price: number; available: boolean; dietary: string[]; allergens: string[]; spiciness: number;
  prep_minutes: number; badges: string[];
  variants: { id: string; name: string; priceDelta: number; available: boolean }[];
  optionGroups: KioskGroup[];
}
interface KioskCategory { id: string; name: string; description: string | null }
interface KioskTable { id: string; code: string; label: string | null; seats: number; section: string | null }
interface Bootstrap {
  restaurant: { id: string; name: string; logo_url: string | null; currency: string; phone: string | null };
  branch: { id: string; code: string; name: string; address: Record<string, unknown> };
  categories: KioskCategory[];
  tables: KioskTable[];
  items: KioskItem[];
}
interface BranchOption { id: string; code: string; name: string; restaurantName: string; address: Record<string, unknown> }
interface OrderLine { menuItemId: string; variantId: string | null; variantName: string | null; optionChoiceIds: string[]; optionNames: string[]; quantity: number; instructions: string | null; unitPrice: number }
interface CartLine extends OrderLine { key: string; name: string; image_url: string | null }
interface PlacedOrder { id: string; orderNo: string; total: number; publicId?: string }
interface ReceiptData {
  order: { orderNo: string; totals: { total: number; subtotal: number; tax: number; discount: number } };
  restaurant: { name: string; logo_url?: string | null } | null;
  branch: { name: string; code?: string } | null;
  totalMinor: number; currency: string; qrDataUrl: string; receiptText: string; trackingToken: string;
}

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const lineKey = (menuItemId: string, variantId: string | null, choices: string[], instructions: string) =>
  [menuItemId, variantId ?? '', [...choices].sort().join('+'), instructions.trim().toLowerCase()].join('|');

function DietMark({ dietary }: { dietary: string[] }) {
  const nonVeg = dietary.includes('nonveg');
  const veg = dietary.includes('veg') || dietary.includes('vegan');
  if (!nonVeg && !veg) return null;
  return (
    <span className={cx('inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border-[1.5px]', nonVeg ? 'border-rose-600' : 'border-mint-600')}>
      <span className={cx('h-1.5 w-1.5 rounded-full', nonVeg ? 'bg-rose-600' : 'bg-mint-600')} />
    </span>
  );
}

function Thumb({ src, name, className }: { src: string | null; name: string; className?: string }) {
  if (src) return <img src={src} alt={name} className={cx('object-cover', className)} />;
  return (
    <div className={cx('grid place-items-center bg-gradient-to-br from-ember-100 via-amber-50 to-mint-100 font-display text-2xl font-black text-ember-500 dark:from-ember-900/50 dark:via-ink-800 dark:to-mint-900/30', className)}>
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}

/* ---------------------------------- page ----------------------------------- */
export default function KioskPage() {
  const { branchId } = useParams<{ branchId?: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();

  /* branch picker (when URL has no branch id) */
  const branches = useQuery<BranchOption[]>({
    queryKey: ['kiosk-branches'],
    enabled: !branchId,
    queryFn: () => api('/api/kiosk/branches', { auth: false }),
  });

  const bootstrap = useQuery<Bootstrap>({
    queryKey: ['kiosk-bootstrap', branchId],
    enabled: Boolean(branchId),
    retry: false,
    queryFn: () => api(`/api/kiosk/bootstrap?branchId=${encodeURIComponent(branchId ?? '')}`, { auth: false }),
  });

  const [categoryId, setCategoryId] = useState('all');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customizing, setCustomizing] = useState<KioskItem | null>(null);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [choiceIds, setChoiceIds] = useState<string[]>([]);
  const [instructions, setInstructions] = useState('');
  const [qty, setQty] = useState(1);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [serviceType, setServiceType] = useState<'dine_in' | 'takeaway'>('dine_in');
  const [tableId, setTableId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [placed, setPlaced] = useState<PlacedOrder | null>(null);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [now, setNow] = useState(() => new Date());
  const orderKeyRef = useRef(newKey());

  useEffect(() => {
    setCart([]); setPlaced(null); setReceipt(null); setCategoryId('all'); setTableId(''); orderKeyRef.current = newKey();
  }, [branchId]);
  useEffect(() => {
    if (!placed) return;
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [placed]);

  /* ------------------------------ order mutation --------------------------- */
  const placeOrder = useMutation({
    mutationFn: async () => {
      const body = {
        branchId,
        serviceType,
        tableId: serviceType === 'dine_in' && tableId ? tableId : null,
        lines: cart.map((line) => ({
          menuItemId: line.menuItemId, variantId: line.variantId, quantity: line.quantity,
          optionChoiceIds: line.optionChoiceIds, instructions: line.instructions,
        })),
        customerName: customerName.trim() || null,
        customerPhone: customerPhone.trim() || null,
        notes: notes.trim() || null,
        idempotencyKey: orderKeyRef.current,
      };
      return api<{ id: string; orderNo: string; totals: { total: number }; publicId?: string }>('/api/kiosk/orders', {
        method: 'POST', auth: false, headers: { 'idempotency-key': orderKeyRef.current }, body,
      });
    },
    onSuccess: async (order) => {
      setCheckoutOpen(false);
      setPlaced({ id: order.id, orderNo: order.orderNo, total: order.totals.total, publicId: order.publicId });
      setCart([]); setNotes(''); setCustomerName(''); setCustomerPhone(''); setTableId('');
      try {
        const data = await api<ReceiptData>(`/api/kiosk/orders/${order.id}/receipt`, { auth: false });
        setReceipt(data);
      } catch {
        setReceipt(null);
      }
    },
    onError: (error: unknown) => {
      toast('Order not placed', error instanceof ApiError ? error.message : 'Please try again or ask a team member for help.', 'error');
    },
  });

  const startOver = () => {
    orderKeyRef.current = newKey();
    setPlaced(null); setReceipt(null); setCheckoutOpen(false);
  };

  /* -------------------------------- derived -------------------------------- */
  const items = bootstrap.data?.items ?? [];
  const categories = bootstrap.data?.categories ?? [];
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const shownItems = useMemo(() => items.filter((i) => categoryId === 'all' || i.category_id === categoryId), [items, categoryId]);
  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = cart.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);

  const customPrice = useMemo(() => {
    if (!customizing) return 0;
    const variant = customizing.variants.find((v) => v.id === variantId);
    const delta = customizing.optionGroups.flatMap((g) => g.choices).filter((c) => choiceIds.includes(c.id)).reduce((sum, c) => sum + c.priceDelta, 0);
    return customizing.base_price + (variant?.priceDelta ?? 0) + delta;
  }, [customizing, variantId, choiceIds]);
  const customValid = useMemo(() => {
    if (!customizing) return false;
    return customizing.optionGroups.every((group) => {
      const count = group.choices.filter((c) => choiceIds.includes(c.id)).length;
      const min = Math.max(group.min, group.required ? 1 : 0);
      return count >= min && count <= group.max;
    });
  }, [customizing, choiceIds]);

  const addLine = (line: Omit<CartLine, 'key'>) => {
    const key = lineKey(line.menuItemId, line.variantId, line.optionChoiceIds, line.instructions ?? '');
    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      if (existing) return prev.map((c) => (c.key === key ? { ...c, quantity: Math.min(50, c.quantity + line.quantity) } : c));
      return [...prev, { ...line, key }];
    });
  };

  const openCustomize = (item: KioskItem) => {
    setCustomizing(item);
    setVariantId(item.variants.find((v) => v.available)?.id ?? null);
    setChoiceIds([]); setInstructions(''); setQty(1);
  };

  const quickAdd = (item: KioskItem) => {
    if (item.variants.length || item.optionGroups.length) { openCustomize(item); return; }
    addLine({ menuItemId: item.id, name: item.name, image_url: item.image_url, variantId: null, variantName: null, optionChoiceIds: [], optionNames: [], quantity: 1, instructions: null, unitPrice: item.base_price });
  };

  const toggleChoice = (group: KioskGroup, id: string) => {
    setChoiceIds((prev) => {
      if (prev.includes(id)) return prev.filter((c) => c !== id);
      const inGroup = group.choices.filter((c) => prev.includes(c.id));
      if (group.max <= 1) return [...prev.filter((c) => !group.choices.some((g) => g.id === c)), id];
      if (inGroup.length >= group.max) return prev;
      return [...prev, id];
    });
  };

  const confirmCustomize = () => {
    if (!customizing || !customValid) return;
    const variant = customizing.variants.find((v) => v.id === variantId);
    const options = customizing.optionGroups.flatMap((g) => g.choices).filter((c) => choiceIds.includes(c.id));
    addLine({
      menuItemId: customizing.id, name: customizing.name, image_url: customizing.image_url,
      variantId: variant?.id ?? null, variantName: variant?.name ?? null,
      optionChoiceIds: options.map((o) => o.id), optionNames: options.map((o) => o.name),
      quantity: qty, instructions: instructions.trim() || null, unitPrice: customPrice,
    });
    setCustomizing(null);
    toast('Added to your order', `${qty} × ${customizing.name}`);
  };

  const changeQty = (key: string, delta: number) => setCart((prev) => prev.flatMap((line) => {
    if (line.key !== key) return [line];
    const next = line.quantity + delta;
    return next <= 0 ? [] : [{ ...line, quantity: Math.min(50, next) }];
  }));

  const printReceipt = () => {
    if (!receipt) return;
    const win = window.open('', '_blank', 'width=380,height=640');
    if (!win) { toast('Pop-up blocked', 'Allow pop-ups to print the receipt.', 'error'); return; }
    const lines = receipt.receiptText.split('\n').map((l) => `<div>${l.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] ?? c))}</div>`).join('');
    win.document.write(`<!doctype html><html><head><title>${receipt.order.orderNo}</title><style>body{font-family:ui-monospace,monospace;font-size:13px;line-height:1.5;padding:12px;max-width:300px;margin:auto}div{white-space:pre-wrap}</style></head><body>${lines}</body></html>`);
    win.document.close();
    win.focus();
    win.print();
  };

  /* ------------------------------- branch picker --------------------------- */
  if (!branchId) {
    return (
      <div className="min-h-screen bg-ink-950 text-white">
        <div className="mx-auto flex min-h-screen max-w-4xl flex-col justify-center px-5 py-12">
          <div className="mb-8 text-center">
            <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold uppercase tracking-[.2em] text-ember-300"><Sparkles className="h-3.5 w-3.5" />Self-service kiosk</p>
            <h1 className="mt-4 font-display text-4xl font-extrabold sm:text-5xl">Welcome! Where are you ordering from?</h1>
            <p className="mt-2 text-sm text-ink-300">Pick your outlet to open the menu and order at your own pace.</p>
          </div>
          {branches.isPending ? (
            <div className="grid gap-3 sm:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-24 w-full bg-ink-800" />)}</div>
          ) : branches.isError ? (
            <EmptyState icon={<Store className="h-5 w-5" />} title="No outlets available" description={(branches.error as Error)?.message ?? 'The kiosk is temporarily unavailable.'} action={<Button onClick={() => void branches.refetch()}>Retry</Button>} />
          ) : (branches.data ?? []).length === 0 ? (
            <EmptyState icon={<Store className="h-5 w-5" />} title="No active outlets" description="Ask a team member to activate the kiosk for an outlet." />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {(branches.data ?? []).map((branch) => (
                <button key={branch.id} onClick={() => navigate(`/k/${branch.id}`)}
                  className="flex items-center gap-4 rounded-2xl border border-white/10 bg-white/5 p-5 text-left transition hover:border-ember-400 hover:bg-white/10 active:scale-[.99]">
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-ember-500 font-display text-xl font-black">{branch.restaurantName.slice(0, 1)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold uppercase tracking-wide text-ember-300">{branch.restaurantName}</span>
                    <span className="block truncate font-display text-lg font-bold">{branch.name}</span>
                    <span className="block truncate text-xs text-ink-400">Outlet code {branch.code}</span>
                  </span>
                  <ChevronLeft className="h-5 w-5 rotate-180 text-ink-400" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (bootstrap.isPending) {
    return <div className="grid min-h-screen place-items-center bg-ink-950"><div className="text-center"><div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-ember-900 border-t-ember-500" /><p className="mt-3 text-sm text-ink-400">Loading the menu…</p></div></div>;
  }
  if (bootstrap.isError || !bootstrap.data) {
    return (
      <div className="grid min-h-screen place-items-center bg-ink-950 px-4">
        <div className="w-full max-w-md">
          <EmptyState icon={<Store className="h-5 w-5" />} title="Kiosk unavailable" description={(bootstrap.error as Error)?.message ?? 'This kiosk is not active right now.'}
            action={<div className="flex gap-2"><Button variant="outline" onClick={() => navigate('/k')}>Choose another outlet</Button><Button onClick={() => void bootstrap.refetch()}>Retry</Button></div>} />
        </div>
      </div>
    );
  }

  const { restaurant, branch, tables } = bootstrap.data;

  /* ------------------------------- success screen -------------------------- */
  if (placed) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-ink-950 via-ink-900 to-ember-950 px-4 py-8 text-white">
        <div className="mx-auto max-w-lg text-center">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-mint-500 text-white shadow-xl shadow-mint-500/30"><Check className="h-8 w-8" /></span>
          <h1 className="mt-5 font-display text-3xl font-extrabold">Order confirmed!</h1>
          <p className="mt-1 text-sm text-ink-300">Show this slip at the counter. We'll start cooking right away.</p>

          <div className="mt-6 rounded-3xl bg-white p-6 text-left text-ink-900 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-dashed border-ink-200 pb-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[.18em] text-ink-400">{restaurant.name}</p>
                <p className="font-display text-2xl font-extrabold">{placed.orderNo}</p>
                <p className="mt-0.5 text-xs text-ink-500">{branch.name} · {timeOnly(now)}</p>
              </div>
              {receipt?.qrDataUrl && <img src={receipt.qrDataUrl} alt="Order QR" className="h-24 w-24 rounded-xl border border-ink-200" />}
            </div>
            {receipt ? (
              <>
                <div className="space-y-1.5 py-3 text-sm">
                  <div className="flex justify-between text-ink-500"><span>Subtotal</span><span className="tabular">{money(receipt.order.totals.subtotal, receipt.currency)}</span></div>
                  {receipt.order.totals.discount > 0 && <div className="flex justify-between text-mint-700"><span>Discount</span><span className="tabular">− {money(receipt.order.totals.discount, receipt.currency)}</span></div>}
                  <div className="flex justify-between text-ink-500"><span>Taxes</span><span className="tabular">{money(receipt.order.totals.tax, receipt.currency)}</span></div>
                </div>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-ink-50 p-3 font-mono text-[11px] leading-relaxed text-ink-700">{receipt.receiptText}</pre>
                <div className="mt-3 flex items-center justify-between border-t border-dashed border-ink-200 pt-3">
                  <span className="font-display text-base font-extrabold">Total paid at counter</span>
                  <span className="tabular font-display text-2xl font-black text-ember-600">{money(receipt.totalMinor, receipt.currency)}</span>
                </div>
              </>
            ) : (
              <div className="mt-3 flex items-center justify-between"><span className="text-sm font-semibold text-ink-500">Total</span><span className="tabular font-display text-2xl font-black text-ember-600">{money(placed.total)}</span></div>
            )}
          </div>

          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <Button size="lg" variant="outline" full icon={<Printer className="h-4 w-4" />} onClick={printReceipt}>Print receipt</Button>
            <Button size="lg" full icon={<QrCode className="h-4 w-4" />} onClick={() => { if (placed.publicId) window.open(`/o/${placed.publicId}`, '_blank'); }}>
              Track order
            </Button>
          </div>
          <p className="mt-3 text-xs font-semibold text-ink-400">This screen resets in a moment — or tap below to order again.</p>
          <Button size="lg" variant="ghost" className="mt-3 text-white hover:bg-white/10" onClick={startOver}>Start a new order</Button>
        </div>
      </div>
    );
  }

  /* ---------------------------------- menu --------------------------------- */
  return (
    <div className="min-h-screen bg-ink-100 dark:bg-ink-950 lg:h-screen lg:overflow-hidden">
      <div className="flex h-full min-h-screen flex-col lg:flex-row">
        {/* left: menu */}
        <div className="flex min-w-0 flex-1 flex-col lg:h-screen">
          <header className="flex items-center gap-3 border-b border-ink-200 bg-white px-4 py-3.5 dark:border-ink-800 dark:bg-ink-900 sm:px-6">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-ember-500 to-ember-700 font-display text-lg font-black text-white">{restaurant.name.slice(0, 1)}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-lg font-extrabold leading-tight text-ink-900 dark:text-white">{restaurant.name}</p>
              <p className="truncate text-xs font-semibold text-ink-400">{branch.name} · Self-service kiosk</p>
            </div>
            <Button variant="ghost" size="sm" icon={<ArrowLeft className="h-4 w-4" />} onClick={() => navigate('/k')}>Change outlet</Button>
          </header>

          <div className="no-scrollbar flex gap-2 overflow-x-auto border-b border-ink-200 bg-white px-4 py-3 dark:border-ink-800 dark:bg-ink-900 sm:px-6">
            <button onClick={() => setCategoryId('all')} className={cx('shrink-0 rounded-full px-4 py-2 text-sm font-bold transition', categoryId === 'all' ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-600 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>All dishes</button>
            {categories.map((category) => (
              <button key={category.id} onClick={() => setCategoryId(category.id)} className={cx('shrink-0 rounded-full px-4 py-2 text-sm font-bold transition', categoryId === category.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-600 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>{category.name}</button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-5 pb-28 sm:px-6 lg:pb-6">
            {shownItems.length === 0 ? (
              <EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="Nothing on the menu here yet" description="Please pick another category or ask a team member." />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {shownItems.map((item) => {
                  const inCart = cart.filter((l) => l.menuItemId === item.id).reduce((sum, l) => sum + l.quantity, 0);
                  const customisable = item.variants.length > 0 || item.optionGroups.length > 0;
                  return (
                    <article key={item.id} className={cx('flex flex-col overflow-hidden rounded-3xl border border-ink-200/70 bg-white shadow-soft transition hover:border-ember-300 dark:border-ink-800 dark:bg-ink-900', !item.available && 'opacity-60')}>
                      <div className="relative h-36 w-full sm:h-40">
                        <Thumb src={item.image_url} name={item.name} className="h-full w-full text-4xl" />
                        <div className="absolute left-3 top-3 flex gap-1.5">
                          {item.dietary.includes('bestseller') && <Badge tone="ember">Bestseller</Badge>}
                          {item.badges.filter((b) => b.toLowerCase() !== 'bestseller').slice(0, 2).map((badge) => <Badge key={badge} tone="success">{badge}</Badge>)}
                        </div>
                        {item.badges.includes('bestseller') && <span className="absolute right-3 top-3 rounded-full bg-amber-400 p-1.5 text-white"><Sparkles className="h-3.5 w-3.5" /></span>}
                      </div>
                      <div className="flex flex-1 flex-col p-4">
                        <div className="flex items-start gap-1.5">
                          <DietMark dietary={item.dietary} />
                          <h3 className="text-base font-bold leading-snug text-ink-900 dark:text-white">{item.name}</h3>
                        </div>
                        {item.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-500">{item.description}</p>}
                        <div className="mt-1.5 flex items-center gap-2 text-[11px] font-semibold text-ink-400">
                          <span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />{item.prep_minutes} min</span>
                          {item.spiciness > 0 && <span className="inline-flex text-ember-500">{Array.from({ length: Math.min(3, item.spiciness) }).map((_, i) => <Flame key={i} className="h-3.5 w-3.5" />)}</span>}
                        </div>
                        <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                          <span className="tabular font-display text-xl font-extrabold text-ink-900 dark:text-white">{money(item.base_price)}{customisable && <span className="ml-1 font-sans text-[10px] font-semibold text-ink-400">onwards</span>}</span>
                          {!item.available ? <Badge tone="neutral">Sold out</Badge> : (
                            <Button size="lg" icon={<Plus className="h-4 w-4" />} variant={inCart ? 'secondary' : 'primary'} onClick={() => quickAdd(item)}>
                              {inCart ? `${inCart} in order` : customisable ? 'Customise' : 'Add'}
                            </Button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* right: cart panel (desktop) */}
        <aside className="hidden w-[380px] shrink-0 flex-col border-l border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900 lg:flex lg:h-screen">
          <div className="flex items-center justify-between border-b border-ink-200 px-5 py-4 dark:border-ink-800">
            <h2 className="flex items-center gap-2 font-display text-lg font-extrabold text-ink-900 dark:text-white"><ShoppingBag className="h-5 w-5 text-ember-500" />Your order</h2>
            {cartCount > 0 && <Badge tone="ember">{cartCount} items</Badge>}
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">
            {cart.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <span className="grid h-16 w-16 place-items-center rounded-2xl bg-ink-100 text-ink-400 dark:bg-ink-800"><ShoppingBag className="h-7 w-7" /></span>
                <p className="mt-3 font-display font-bold text-ink-700 dark:text-ink-200">Your tray is empty</p>
                <p className="mt-1 max-w-[220px] text-xs text-ink-400">Tap dishes on the menu to add them here.</p>
              </div>
            ) : (
              <ul className="space-y-3">
                {cart.map((line) => (
                  <li key={line.key} className="flex gap-3 rounded-2xl border border-ink-200/70 p-3 dark:border-ink-800">
                    <Thumb src={line.image_url} name={line.name} className="h-14 w-14 shrink-0 rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-bold leading-snug text-ink-900 dark:text-white">{line.name}{line.variantName ? ` · ${line.variantName}` : ''}</p>
                        <button aria-label="Remove line" onClick={() => changeQty(line.key, -line.quantity)} className="text-ink-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
                      </div>
                      {line.optionNames.length > 0 && <p className="text-[11px] text-ink-500">{line.optionNames.join(', ')}</p>}
                      {line.instructions && <p className="text-[11px] italic text-ink-400">“{line.instructions}”</p>}
                      <div className="mt-2 flex items-center justify-between">
                        <div className="flex items-center gap-1 rounded-xl border border-ink-200 dark:border-ink-700">
                          <button aria-label="Decrease" className="grid h-8 w-8 place-items-center" onClick={() => changeQty(line.key, -1)}><Minus className="h-3.5 w-3.5" /></button>
                          <span className="tabular w-6 text-center text-sm font-extrabold">{line.quantity}</span>
                          <button aria-label="Increase" className="grid h-8 w-8 place-items-center" onClick={() => changeQty(line.key, 1)}><Plus className="h-3.5 w-3.5" /></button>
                        </div>
                        <span className="tabular text-sm font-extrabold">{money(line.unitPrice * line.quantity)}</span>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t border-ink-200 p-5 dark:border-ink-800">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-ink-500">Subtotal</span>
              <span className="tabular font-display text-2xl font-extrabold text-ink-900 dark:text-white">{money(subtotal)}</span>
            </div>
            <Button size="xl" full disabled={!cart.length} onClick={() => setCheckoutOpen(true)} icon={<CheckCircle2 className="h-5 w-5" />}>Review & place order</Button>
            <p className="mt-2 text-center text-[11px] text-ink-400">Taxes are added at checkout. Pay at the counter.</p>
          </div>
        </aside>
      </div>

      {/* mobile cart bar */}
      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white p-3 dark:border-ink-800 dark:bg-ink-900 lg:hidden">
          <Button size="lg" full icon={<ShoppingBag className="h-4 w-4" />} onClick={() => setCheckoutOpen(true)}>
            View order · {cartCount} {cartCount === 1 ? 'item' : 'items'} · {money(subtotal)}
          </Button>
        </div>
      )}

      {/* ------------------------------ customize modal --------------------- */}
      <Modal open={Boolean(customizing)} onClose={() => setCustomizing(null)} title={customizing?.name ?? ''} size="lg"
        footer={<><Button variant="ghost" size="lg" onClick={() => setCustomizing(null)}>Cancel</Button><Button size="lg" disabled={!customValid} icon={<Plus className="h-4 w-4" />} onClick={confirmCustomize}>Add {qty} · {money(customPrice * qty)}</Button></>}>
        {customizing && (
          <div className="space-y-5">
            <div className="flex gap-4">
              <Thumb src={customizing.image_url} name={customizing.name} className="h-24 w-24 shrink-0 rounded-2xl" />
              <div>
                <div className="flex items-center gap-1.5"><DietMark dietary={customizing.dietary} /><p className="font-display text-lg font-bold">{customizing.name}</p></div>
                {customizing.description && <p className="mt-1 text-sm text-ink-500">{customizing.description}</p>}
                <p className="mt-1.5 text-xs font-semibold text-ink-400">{customizing.prep_minutes} min · {money(customizing.base_price)}</p>
              </div>
            </div>
            {customizing.variants.length > 0 && (
              <div>
                <p className="label">Choose a variant</p>
                <div className="flex flex-wrap gap-2">
                  {customizing.variants.filter((v) => v.available).map((variant) => (
                    <button key={variant.id} onClick={() => setVariantId(variant.id)}
                      className={cx('rounded-xl border px-4 py-2.5 text-sm font-bold transition', variantId === variant.id ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-600 dark:border-ink-700')}>
                      {variant.name}{variant.priceDelta ? <span className="ml-1 text-xs font-semibold text-ink-400">+{money(variant.priceDelta)}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {customizing.optionGroups.map((group) => {
              const selected = group.choices.filter((c) => choiceIds.includes(c.id)).length;
              const min = Math.max(group.min, group.required ? 1 : 0);
              return (
                <div key={group.id}>
                  <div className="mb-1.5 flex items-center justify-between"><p className="label mb-0">{group.name}</p><span className="text-[11px] font-semibold text-ink-400">{group.required ? 'Required' : 'Optional'} · choose {min === group.max ? min : `${min}–${group.max}`}</span></div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {group.choices.filter((c) => c.available).map((choice) => {
                      const active = choiceIds.includes(choice.id);
                      const maxed = !active && group.max > 1 && selected >= group.max;
                      return (
                        <button key={choice.id} disabled={maxed} onClick={() => toggleChoice(group, choice.id)}
                          className={cx('flex items-center justify-between gap-2 rounded-xl border px-3.5 py-3 text-left text-sm font-semibold transition disabled:opacity-40', active ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 dark:border-ink-700')}>
                          <span className="flex items-center gap-2"><DietMark dietary={choice.dietary} />{choice.name}</span>
                          <span className="flex items-center gap-2">{choice.priceDelta > 0 && <span className="text-xs text-ink-500">+{money(choice.priceDelta)}</span>}<span className={cx('grid h-5 w-5 place-items-center rounded-full border-2', active ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-300 text-transparent')}><Check className="h-3 w-3" /></span></span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            <Field label="Any special instructions?"><Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={2} maxLength={300} placeholder="e.g. Less spicy, no onion" /></Field>
            <div className="flex items-center justify-between rounded-2xl bg-ink-50 px-4 py-3 dark:bg-ink-950">
              <span className="text-sm font-bold">Quantity</span>
              <div className="flex items-center gap-2 rounded-xl bg-white p-1 ring-1 ring-ink-200 dark:bg-ink-900 dark:ring-ink-700">
                <IconButton label="Decrease quantity" onClick={() => setQty((q) => Math.max(1, q - 1))}><Minus className="h-4 w-4" /></IconButton>
                <span className="tabular w-8 text-center font-display text-lg font-extrabold">{qty}</span>
                <IconButton label="Increase quantity" onClick={() => setQty((q) => Math.min(50, q + 1))}><Plus className="h-4 w-4" /></IconButton>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* ------------------------------ checkout modal ---------------------- */}
      <Modal open={checkoutOpen} onClose={() => setCheckoutOpen(false)} title="Review your order" size="lg"
        footer={<>
          <Button variant="ghost" size="lg" onClick={() => setCheckoutOpen(false)}>Add more</Button>
          <Button size="lg" loading={placeOrder.isPending} disabled={!cart.length} icon={<CheckCircle2 className="h-5 w-5" />} onClick={() => placeOrder.mutate()}>
            Place order · {money(subtotal)}
          </Button>
        </>}>
        <div className="space-y-5">
          {cart.length === 0 ? <p className="text-sm text-ink-500">Your order is empty.</p> : (
            <ul className="divide-y divide-ink-100 rounded-2xl border border-ink-200/70 px-4 dark:divide-ink-800 dark:border-ink-800">
              {cart.map((line) => (
                <li key={line.key} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold">{line.quantity} × {line.name}{line.variantName ? ` · ${line.variantName}` : ''}</p>
                    {line.optionNames.length > 0 && <p className="text-[11px] text-ink-500">{line.optionNames.join(', ')}</p>}
                    {line.instructions && <p className="text-[11px] italic text-ink-400">“{line.instructions}”</p>}
                  </div>
                  <div className="flex items-center gap-1 rounded-xl border border-ink-200 dark:border-ink-700">
                    <button aria-label="Decrease" className="grid h-8 w-8 place-items-center" onClick={() => changeQty(line.key, -1)}><Minus className="h-3.5 w-3.5" /></button>
                    <span className="tabular w-5 text-center text-xs font-extrabold">{line.quantity}</span>
                    <button aria-label="Increase" className="grid h-8 w-8 place-items-center" onClick={() => changeQty(line.key, 1)}><Plus className="h-3.5 w-3.5" /></button>
                  </div>
                  <span className="tabular w-20 text-right text-sm font-extrabold">{money(line.unitPrice * line.quantity)}</span>
                </li>
              ))}
            </ul>
          )}

          <div>
            <p className="label">How would you like it?</p>
            <div className="grid grid-cols-2 gap-2">
              {(['dine_in', 'takeaway'] as const).map((type) => (
                <button key={type} onClick={() => setServiceType(type)} className={cx('rounded-2xl border-2 px-4 py-3 text-left transition', serviceType === type ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 dark:border-ink-700')}>
                  <span className="block text-sm font-extrabold">{type === 'dine_in' ? 'Eat here' : 'Takeaway'}</span>
                  <span className="block text-xs text-ink-500">{type === 'dine_in' ? 'Serve at your table' : 'Pack it to go'}</span>
                </button>
              ))}
            </div>
          </div>

          {serviceType === 'dine_in' && tables.length > 0 && (
            <Field label="Table number" hint="Pick the table number printed on your table card.">
              <Select value={tableId} onChange={(e) => setTableId(e.target.value)}>
                <option value="">I'm not sure — assign at counter</option>
                {tables.map((table) => <option key={table.id} value={table.id}>{table.label ?? `Table ${table.code}`} · {table.seats} seats</option>)}
              </Select>
            </Field>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Your name (optional)"><Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Name for your order" /></Field>
            <Field label="Mobile number (optional)" hint="We'll send order updates."><Input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} type="tel" inputMode="tel" placeholder="+91…" /></Field>
          </div>
          <Field label="Order notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={500} placeholder="Allergies or anything else we should know" /></Field>

          <div className="flex items-center justify-between rounded-2xl bg-ink-900 px-5 py-4 text-white dark:bg-ember-600">
            <span className="text-sm font-semibold text-white/80">Amount payable at counter</span>
            <span className="tabular font-display text-2xl font-extrabold">{money(subtotal)}</span>
          </div>
        </div>
      </Modal>
    </div>
  );
}
