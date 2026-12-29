import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { SUPPORTED_LOCALES, type Recommendation } from '@restro/shared';
import {
  BadgeCheck, BellRing, Check, ChevronRight, Clock3, Flame, MapPin, Minus, Moon,
  Plus, QrCode, Receipt, Search, ShieldAlert, ShoppingBag, Sparkles, Star, Sun, Tag,
  Trash2, UtensilsCrossed, X,
} from 'lucide-react';
import {
  Badge, Button, Drawer, EmptyState, Field, IconButton, Input, Modal, Skeleton, Textarea, Toggle, useToast,
} from '../../components/ui';
import { ApiError, api } from '../../lib/api';
import { cx, money } from '../../lib/format';

/* --------------------------------- types ---------------------------------- */
interface OptionChoice { id: string; name: string; priceDelta: number; available: boolean; dietary: string[] }
interface OptionGroup { id: string; name: string; required: boolean; min: number; max: number; type: string; choices: OptionChoice[] }
interface MenuItem {
  id: string; categoryId: string; name: string; description: string | null; imageUrl: string | null;
  price: number; basePrice: number; available: boolean; dietary: string[]; allergens: string[];
  spiciness: number; prepMinutes: number; badges: string[]; isCombo: boolean;
  variants: { id: string; name: string; priceDelta: number; available: boolean }[];
  optionGroups: OptionGroup[];
}
interface Category { id: string; name: string; description: string | null }
interface SessionData {
  restaurant: { id: string; name: string; logoUrl: string | null; currency: string; phone: string | null };
  branch: { id: string; name: string; phone: string | null };
  table: { id: string; code: string; label: string | null; seats: number; section: string | null };
  session: { id: string; guestId: string };
  geo: { enabled: boolean; required: boolean; radiusMeters: number | null; graceMeters: number | null };
  locales: string[];
}
interface MenuData {
  restaurant: { id: string; name: string; currency: string };
  table: { code: string; label: string | null };
  categories: Category[];
  items: MenuItem[];
  combos: { id: string; name: string; description: string | null; items: unknown; comboPrice: number }[];
}
interface OffersData {
  coupons: { id: string; code: string; title: string; type: string; value: number; minOrder: number; maxDiscount: number | null; validTo: string | null }[];
  combos: { id: string; name: string; description: string | null; items: unknown; comboPrice: number }[];
  loyalty: { guestOrders: number; guestSpend: number; pointsEarned: number; note: string };
}
interface CartItem {
  key: string; menuItemId: string; name: string; imageUrl: string | null;
  variantId: string | null; variantName: string | null;
  optionChoiceIds: string[]; optionNames: string[];
  instructions: string; quantity: number; unitPrice: number;
}
interface GeoCheck { verified: boolean; withinRadius: boolean; requiresFallback: boolean; reason: string | null; message: string }

const LOCALE_LABELS: Record<string, string> = { en: 'English', hi: 'हिन्दी', mr: 'मराठी' };
const REQUEST_TYPES = ['water', 'cutlery', 'tissues', 'assistance', 'general'] as const;
const DIETARY_FILTERS = [
  { id: 'all', label: 'All' }, { id: 'veg', label: 'Veg' }, { id: 'nonveg', label: 'Non-veg' },
];
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const lineKey = (menuItemId: string, variantId: string | null, choiceIds: string[], instructions: string) =>
  [menuItemId, variantId ?? '', [...choiceIds].sort().join('+'), instructions.trim().toLowerCase()].join('|');

function getPosition(): Promise<{ latitude: number; longitude: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Location is not supported on this device.')); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      (err) => reject(new Error(err.code === 1
        ? 'Location permission was denied. Allow location access and try again, or ask our staff for help.'
        : 'We could not determine your location. Please try again.')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
    );
  });
}

/* ------------------------------ small pieces ------------------------------- */
function DietMark({ dietary }: { dietary: string[] }) {
  const nonVeg = dietary.includes('nonveg');
  const veg = dietary.includes('veg') || dietary.includes('vegan');
  if (!nonVeg && !veg) return null;
  return (
    <span title={nonVeg ? 'Non-vegetarian' : 'Vegetarian'} className={cx('inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border-[1.5px]', nonVeg ? 'border-rose-600' : 'border-mint-600')}>
      <span className={cx('h-1.5 w-1.5 rounded-full', nonVeg ? 'bg-rose-600' : 'bg-mint-600')} />
    </span>
  );
}

function ItemImage({ src, name, className }: { src: string | null; name: string; className?: string }) {
  if (src) return <img src={src} alt={name} loading="lazy" className={cx('object-cover', className)} />;
  return (
    <div className={cx('grid place-items-center bg-gradient-to-br from-ember-100 via-amber-50 to-mint-100 text-ember-500 dark:from-ember-900/50 dark:via-ink-800 dark:to-mint-900/30', className)}>
      <span className="font-display text-2xl font-black opacity-70">{name.slice(0, 1).toUpperCase()}</span>
    </div>
  );
}

function SpiceMeter({ level }: { level: number }) {
  if (!level) return null;
  return <span className="inline-flex text-ember-500" title={`Spice level ${level}/3`}>{Array.from({ length: Math.min(3, level) }).map((_, i) => <Flame key={i} className="h-3.5 w-3.5" />)}</span>;
}

/* ---------------------------------- page ----------------------------------- */
export default function CustomerMenuPage() {
  const { qrToken: paramToken, tableCode } = useParams<{ qrToken?: string; tableCode?: string }>();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();

  const tableLookup = useQuery<{ token: string }>({
    queryKey: ['customer-table-link', tableCode],
    enabled: !paramToken && Boolean(tableCode),
    staleTime: Infinity,
    retry: false,
    queryFn: () => api(`/api/customer/table/${encodeURIComponent(tableCode ?? '')}${search.get('branch') ? `?branch=${encodeURIComponent(search.get('branch') ?? '')}` : ''}`, { auth: false }),
  });
  const qrToken = paramToken ?? tableLookup.data?.token ?? '';

  const [locale, setLocale] = useState('en');
  const [dietary, setDietary] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [itemQuery, setItemQuery] = useState('');

  const orderKeyRef = useRef(newKey());
  const [cart, setCart] = useState<CartItem[]>(() => {
    try { return JSON.parse(sessionStorage.getItem('restro_cart') ?? '[]') as CartItem[]; } catch { return []; }
  });
  useEffect(() => { sessionStorage.setItem('restro_cart', JSON.stringify(cart)); }, [cart]);
  useEffect(() => { if (!cart.length) orderKeyRef.current = newKey(); }, [cart.length]);

  const [cartOpen, setCartOpen] = useState(false);
  const [customizing, setCustomizing] = useState<MenuItem | null>(null);
  const [customVariant, setCustomVariant] = useState<string | null>(null);
  const [customChoices, setCustomChoices] = useState<string[]>([]);
  const [customInstructions, setCustomInstructions] = useState('');
  const [customQty, setCustomQty] = useState(1);

  const [couponCode, setCouponCode] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState('');
  const [customerName, setCustomerName] = useState(() => sessionStorage.getItem('restro_guest_name') ?? '');
  const [customerPhone, setCustomerPhone] = useState(() => sessionStorage.getItem('restro_guest_phone') ?? '');
  const [orderNotes, setOrderNotes] = useState('');
  const [serviceType, setServiceType] = useState<'dine_in' | 'takeaway'>('dine_in');
  const [payNow, setPayNow] = useState(false);
  const [offersOpen, setOffersOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestType, setRequestType] = useState<string>(REQUEST_TYPES[0]);
  const [requestNote, setRequestNote] = useState('');
  const [geoIssue, setGeoIssue] = useState<{ message: string; requiresFallback: boolean } | null>(null);
  const [geoCheck, setGeoCheck] = useState<GeoCheck | null>(null);
  const [checkingGeo, setCheckingGeo] = useState(false);
  const displayedRecsRef = useRef('');

  /* -------------------------------- queries -------------------------------- */
  const session = useQuery<SessionData>({
    queryKey: ['customer-session', qrToken],
    enabled: Boolean(qrToken),
    retry: false,
    queryFn: () => api('/api/customer/session', { auth: false, qrToken }),
  });

  const menu = useQuery<MenuData>({
    queryKey: ['customer-menu', qrToken, locale, dietary],
    enabled: Boolean(qrToken),
    retry: false,
    queryFn: () => {
      const params = new URLSearchParams({ locale });
      if (dietary !== 'all') params.set('dietary', dietary);
      return api(`/api/customer/menu?${params.toString()}`, { auth: false, qrToken });
    },
  });

  const offers = useQuery<OffersData>({
    queryKey: ['customer-offers', qrToken],
    enabled: Boolean(qrToken),
    queryFn: () => api('/api/customer/offers', { auth: false, qrToken }),
  });

  const recSourceIds = useMemo(() => Array.from(new Set(cart.map((c) => c.menuItemId))).sort(), [cart]);
  const recSourceKey = recSourceIds.join(',');
  const recommendations = useQuery<Recommendation[]>({
    queryKey: ['customer-recommendations', qrToken, recSourceKey],
    enabled: Boolean(qrToken),
    queryFn: () => api(`/api/customer/recommendations?limit=4${recSourceKey ? `&itemIds=${encodeURIComponent(recSourceKey)}` : ''}`, { auth: false, qrToken }),
  });

  const itemsById = useMemo(() => new Map((menu.data?.items ?? []).map((i) => [i.id, i])), [menu.data]);
  const recDisplayKey = useMemo(() => (recommendations.data ?? []).map((r) => `${r.type}:${r.title}`).join('|'), [recommendations.data]);

  useEffect(() => {
    if (!qrToken || !recDisplayKey || displayedRecsRef.current === recDisplayKey) return;
    displayedRecsRef.current = recDisplayKey;
    const recs = recommendations.data ?? [];
    void api('/api/customer/recommendations/event', {
      method: 'POST', auth: false, qrToken,
      body: { eventType: 'displayed', items: Array.from(new Set(recs.flatMap((r) => r.items.map((i) => i.menuItemId)))), sourceItemId: recSourceIds[0] ?? null },
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrToken, recDisplayKey]);

  /* --------------------------------- cart ---------------------------------- */
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);

  const applyCouponByCode = (raw: string): string => {
    const code = raw.trim().toUpperCase();
    if (!code) return '';
    setAppliedCoupon(code);
    setCouponCode(code);
    return code;
  };

  const selectedCoupon = (offers.data?.coupons ?? []).find((c) => c.code.toUpperCase() === appliedCoupon);
  const estimatedDiscount = useMemo(() => {
    if (!selectedCoupon || subtotal <= 0) return 0;
    if (subtotal < selectedCoupon.minOrder) return 0;
    if (selectedCoupon.type === 'percent') {
      const raw = Math.round((subtotal * selectedCoupon.value) / 100);
      return selectedCoupon.maxDiscount ? Math.min(raw, selectedCoupon.maxDiscount) : raw;
    }
    return Math.min(subtotal, selectedCoupon.value);
  }, [selectedCoupon, subtotal]);
  const couponNotYetEligible = Boolean(selectedCoupon && subtotal > 0 && subtotal < selectedCoupon.minOrder);

  const addLine = (line: Omit<CartItem, 'key'>) => {
    const key = lineKey(line.menuItemId, line.variantId, line.optionChoiceIds, line.instructions);
    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      if (existing) return prev.map((c) => (c.key === key ? { ...c, quantity: Math.min(50, c.quantity + line.quantity) } : c));
      return [...prev, { ...line, key }];
    });
  };

  const changeQty = (key: string, delta: number) => {
    setCart((prev) => prev.flatMap((item) => {
      if (item.key !== key) return [item];
      const quantity = item.quantity + delta;
      return quantity <= 0 ? [] : [{ ...item, quantity: Math.min(50, quantity) }];
    }));
  };

  const quickAdd = (item: MenuItem) => {
    if (item.optionGroups.length > 0 || item.variants.length > 0) { openCustomize(item); return; }
    addLine({
      menuItemId: item.id, name: item.name, imageUrl: item.imageUrl, variantId: null, variantName: null,
      optionChoiceIds: [], optionNames: [], instructions: '', quantity: 1, unitPrice: item.basePrice,
    });
  };

  const openCustomize = (item: MenuItem) => {
    setCustomizing(item);
    setCustomVariant(item.variants.find((v) => v.available)?.id ?? null);
    setCustomChoices([]);
    setCustomInstructions('');
    setCustomQty(1);
  };

  const customUnitPrice = useMemo(() => {
    if (!customizing) return 0;
    const variant = customizing.variants.find((v) => v.id === customVariant);
    const choiceDelta = customizing.optionGroups.flatMap((g) => g.choices).filter((c) => customChoices.includes(c.id)).reduce((sum, c) => sum + c.priceDelta, 0);
    return customizing.basePrice + (variant?.priceDelta ?? 0) + choiceDelta;
  }, [customizing, customVariant, customChoices]);

  const customValid = useMemo(() => {
    if (!customizing) return false;
    return customizing.optionGroups.every((group) => {
      const count = group.choices.filter((c) => customChoices.includes(c.id)).length;
      const min = Math.max(group.min, group.required ? 1 : 0);
      return count >= min && count <= group.max;
    });
  }, [customizing, customChoices]);

  const toggleChoice = (group: OptionGroup, choiceId: string) => {
    setCustomChoices((prev) => {
      const selected = prev.includes(choiceId);
      const inGroup = group.choices.filter((c) => prev.includes(c.id));
      if (selected) return prev.filter((id) => id !== choiceId);
      if (group.max <= 1) return [...prev.filter((id) => !group.choices.some((c) => c.id === id)), choiceId];
      if (inGroup.length >= group.max) return prev;
      return [...prev, choiceId];
    });
  };

  const confirmCustomize = () => {
    if (!customizing || !customValid) return;
    const variant = customizing.variants.find((v) => v.id === customVariant);
    const options = customizing.optionGroups.flatMap((g) => g.choices).filter((c) => customChoices.includes(c.id));
    addLine({
      menuItemId: customizing.id, name: customizing.name, imageUrl: customizing.imageUrl,
      variantId: variant?.id ?? null, variantName: variant?.name ?? null,
      optionChoiceIds: options.map((o) => o.id), optionNames: options.map((o) => o.name),
      instructions: customInstructions.trim(), quantity: customQty, unitPrice: customUnitPrice,
    });
    setCustomizing(null);
    toast(`${customizing.name} added`, `${customQty} × ${money(customUnitPrice)}`);
  };

  const addRecommendation = (rec: Recommendation) => {
    const first = rec.items[0];
    if (!first) return;
    if (rec.type === 'combo' && rec.items.length > 1) {
      rec.items.forEach((recItem) => {
        addLine({
          menuItemId: recItem.menuItemId, name: recItem.name, imageUrl: recItem.imageUrl, variantId: null, variantName: null,
          optionChoiceIds: [], optionNames: [], instructions: '', quantity: 1, unitPrice: recItem.price,
        });
      });
      void api('/api/customer/recommendations/event', {
        method: 'POST', auth: false, qrToken,
        body: { eventType: 'combo_accepted', items: rec.items.map((i) => ({ menuItemId: i.menuItemId, quantity: 1 })), comboPrice: rec.comboPrice ?? null, sourceItemId: recSourceIds[0] ?? null },
      }).catch(() => undefined);
      toast('Combo added to cart', rec.title);
      return;
    }
    const menuItem = itemsById.get(first.menuItemId);
    if (menuItem) {
      if (menuItem.optionGroups.length || menuItem.variants.length) openCustomize(menuItem); else quickAdd(menuItem);
    } else {
      addLine({
        menuItemId: first.menuItemId, name: first.name, imageUrl: first.imageUrl, variantId: null, variantName: null,
        optionChoiceIds: [], optionNames: [], instructions: '', quantity: 1, unitPrice: first.price,
      });
    }
    void api('/api/customer/recommendations/event', {
      method: 'POST', auth: false, qrToken,
      body: { eventType: 'accepted', items: [{ menuItemId: first.menuItemId, quantity: 1 }], sourceItemId: recSourceIds[0] ?? null },
    }).catch(() => undefined);
  };

  /* -------------------------------- requests ------------------------------- */
  const waiterRequest = useMutation({
    mutationFn: async (type: string) => api('/api/customer/requests', {
      method: 'POST', auth: false, qrToken, body: { requestType: type, note: type === 'bill' ? null : requestNote.trim() || null },
    }),
    onSuccess: (_data, type) => {
      setRequestOpen(false); setRequestNote('');
      toast(type === 'bill' ? 'Bill requested' : 'Request sent', 'Our team has been notified and will be right with you.');
    },
    onError: (error: unknown) => toast('Could not send request', error instanceof Error ? error.message : 'Please try again.', 'error'),
  });

  /* --------------------------------- order --------------------------------- */
  const placeOrder = useMutation({
    mutationFn: async (coords?: { latitude: number; longitude: number }) => {
      const body: Record<string, unknown> = {
        serviceType, lines: cart.map((line) => ({
          menuItemId: line.menuItemId, variantId: line.variantId, quantity: line.quantity,
          optionChoiceIds: line.optionChoiceIds, instructions: line.instructions || null,
        })),
        couponCode: appliedCoupon || null,
        customerName: customerName.trim() || null, customerPhone: customerPhone.trim() || null,
        notes: orderNotes.trim() || null,
        payNow, paymentMethod: payNow ? 'upi' : undefined,
      };
      if (coords) body.location = coords;
      return api<{ publicId: string; orderNo: string; trackingUrl: string }>('/api/customer/orders', {
        method: 'POST', auth: false, qrToken, headers: { 'idempotency-key': orderKeyRef.current }, body,
      });
    },
    onSuccess: (order) => {
      sessionStorage.setItem('restro_guest_name', customerName.trim());
      sessionStorage.setItem('restro_guest_phone', customerPhone.trim());
      setCart([]); setCartOpen(false); setAppliedCoupon(''); setCouponCode(''); setOrderNotes('');
      toast('Order placed!', `Order ${order.orderNo} sent to the kitchen.`);
      void navigate(`/o/${order.publicId}?qr=${encodeURIComponent(qrToken)}`);
    },
    onError: async (error: unknown) => {
      if (error instanceof ApiError && error.code === 'LOCATION_REQUIRED') {
        toast('Share your location', 'We need your location once to confirm you are at the restaurant.', 'info');
        try {
          const coords = await getPosition();
          placeOrder.mutate(coords);
        } catch (geoError) {
          setGeoIssue({ message: geoError instanceof Error ? geoError.message : 'Location is required to place this order.', requiresFallback: true });
        }
        return;
      }
      if (error instanceof ApiError && error.code === 'GEOFENCE_BLOCKED') {
        const details = (error.details ?? {}) as { requiresFallback?: boolean };
        setGeoIssue({ message: error.message, requiresFallback: Boolean(details.requiresFallback) });
        return;
      }
      if (error instanceof ApiError && error.code === 'COUPON_INVALID') {
        toast('Coupon not applied', error.message, 'error');
        return;
      }
      toast('Could not place order', error instanceof Error ? error.message : 'Please try again.', 'error');
    },
  });

  const verifyLocation = async () => {
    setCheckingGeo(true);
    try {
      const coords = await getPosition();
      const result = await api<GeoCheck>('/api/customer/location/verify', { method: 'POST', auth: false, qrToken, body: coords });
      setGeoCheck(result);
      if (result.verified) toast('Location verified', 'You are checked in at the restaurant.');
      else toast('Location not verified', result.message || 'We could not confirm you are at the restaurant.', 'error');
    } catch (error) {
      toast('Location check failed', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally { setCheckingGeo(false); }
  };

  const submitOrder = async () => {
    if (!cart.length) return;
    if (session.data?.geo.required) {
      try {
        const coords = await getPosition();
        placeOrder.mutate(coords);
      } catch (error) {
        setGeoIssue({ message: error instanceof Error ? error.message : 'Location is required to place this order.', requiresFallback: true });
      }
      return;
    }
    placeOrder.mutate(undefined);
  };

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('restro_theme', next ? 'dark' : 'light');
  };

  /* -------------------------------- derived -------------------------------- */
  const allItems = menu.data?.items ?? [];
  const visibleItems = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return allItems.filter((item) => {
      if (activeCategory !== 'all' && item.categoryId !== activeCategory) return false;
      if (!term) return true;
      return item.name.toLowerCase().includes(term) || (item.description ?? '').toLowerCase().includes(term);
    });
  }, [allItems, activeCategory, searchTerm]);
  const groups = useMemo(() => (menu.data?.categories ?? [])
    .map((category) => ({ category, items: visibleItems.filter((i) => i.categoryId === category.id) }))
    .filter((group) => group.items.length > 0), [menu.data, visibleItems]);

  const sessionError = session.error;
  const linkError = !paramToken && tableLookup.error ? tableLookup.error : null;

  /* --------------------------------- render -------------------------------- */
  if (!paramToken && !tableCode) {
    return (
      <div className="mx-auto min-h-screen max-w-lg px-4 py-16">
        <EmptyState icon={<QrCode className="h-5 w-5" />} title="Scan the QR code on your table"
          description="This page opens the digital menu for a specific table. Scan the QR code placed on your table to start ordering."
          action={<Button onClick={() => navigate('/')}>Back to home</Button>} />
      </div>
    );
  }

  if (linkError || sessionError) {
    const err = (linkError ?? sessionError) as Error;
    return (
      <div className="mx-auto min-h-screen max-w-lg px-4 py-16">
        <EmptyState icon={<QrCode className="h-5 w-5" />} title="This menu link is no longer valid"
          description={err.message || 'Please scan the QR code on your table again to start a fresh session.'}
          action={<Button onClick={() => { tableLookup.refetch().catch(() => undefined); session.refetch().catch(() => undefined); }}>Try again</Button>} />
      </div>
    );
  }

  if (!qrToken || session.isPending || menu.isPending) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 px-4 py-8">
        <Skeleton className="h-36 w-full rounded-3xl" />
        <Skeleton className="h-10 w-full" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
      </div>
    );
  }

  const s = session.data!;
  const brand = s.restaurant.name;
  const heroImage = menu.data?.items.find((i) => i.imageUrl)?.imageUrl ?? null;

  return (
    <div className="min-h-screen bg-ink-50 pb-28 dark:bg-ink-950">
      {/* top bar */}
      <header className="sticky top-0 z-30 border-b border-ink-200/70 bg-white/90 backdrop-blur-xl dark:border-ink-800 dark:bg-ink-950/90">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {s.restaurant.logoUrl
              ? <img src={s.restaurant.logoUrl} alt={brand} className="h-9 w-9 rounded-xl object-cover" />
              : <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-ember-500 to-ember-700 font-display text-base font-black text-white">{brand.slice(0, 1)}</div>}
            <div className="min-w-0">
              <p className="truncate font-display text-base font-extrabold leading-tight text-ink-900 dark:text-white">{brand}</p>
              <p className="flex items-center gap-1 truncate text-[11px] font-semibold text-ink-400"><MapPin className="h-3 w-3" />{s.table.label ?? `Table ${s.table.code}`} · {s.branch.name}</p>
            </div>
          </div>
          <select aria-label="Language" value={locale} onChange={(e) => setLocale(e.target.value)} className="h-9 rounded-xl border border-ink-200 bg-white px-2 text-xs font-semibold dark:border-ink-700 dark:bg-ink-900">
            {SUPPORTED_LOCALES.map((code) => <option key={code} value={code}>{LOCALE_LABELS[code] ?? code}</option>)}
          </select>
          <IconButton label="Call waiter" onClick={() => setRequestOpen(true)} className="text-ember-600"><BellRing className="h-5 w-5" /></IconButton>
          <IconButton label="Toggle theme" onClick={toggleTheme}>{dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}</IconButton>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pt-4">
        {/* hero */}
        <section className="relative overflow-hidden rounded-3xl bg-ink-900 text-white shadow-soft">
          {heroImage && <img src={heroImage} alt="" className="absolute inset-0 h-full w-full object-cover opacity-35" />}
          <div className="absolute inset-0 bg-gradient-to-r from-ink-950 via-ink-950/85 to-ember-900/60" />
          <div className="relative flex flex-col gap-4 p-5 sm:flex-row sm:items-end sm:justify-between sm:p-7">
            <div>
              <p className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[.16em] text-ember-200 backdrop-blur"><Sparkles className="h-3 w-3" />Order from your table</p>
              <h1 className="mt-3 font-display text-3xl font-extrabold leading-tight sm:text-4xl">Fresh from the kitchen,<br className="hidden sm:block" /> straight to {s.table.label ?? `Table ${s.table.code}`}.</h1>
              <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold text-white/80">
                <span className="rounded-full bg-white/10 px-3 py-1">Dine-in · {s.table.code}</span>
                <span className="rounded-full bg-white/10 px-3 py-1">{s.table.section ?? s.branch.name}</span>
                {offers.data?.loyalty && offers.data.loyalty.guestOrders > 0 && (
                  <span className="rounded-full bg-mint-500/20 px-3 py-1 text-mint-200">Returning guest · {offers.data.loyalty.pointsEarned} pts</span>
                )}
              </div>
            </div>
            {offers.data && (offers.data.coupons.length > 0 || offers.data.combos.length > 0) && (
              <button onClick={() => setOffersOpen(true)} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-ink-900 transition hover:bg-ember-50">
                <Tag className="h-4 w-4 text-ember-600" />Offers & combos<ChevronRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </section>

        {/* search + filters */}
        <div className="sticky top-[57px] z-20 -mx-4 mt-3 bg-ink-50/95 px-4 py-3 backdrop-blur dark:bg-ink-950/95">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} placeholder={`Search ${brand}'s menu…`} className="pl-10" aria-label="Search menu" />
              {searchTerm && <button aria-label="Clear search" onClick={() => setSearchTerm('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-400"><X className="h-4 w-4" /></button>}
            </div>
            <div className="flex gap-1.5">
              {DIETARY_FILTERS.map((filter) => (
                <button key={filter.id} onClick={() => setDietary(filter.id)}
                  className={cx('rounded-xl px-3.5 py-2 text-xs font-bold transition', dietary === filter.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-white text-ink-600 ring-1 ring-ink-200 dark:bg-ink-900 dark:text-ink-300 dark:ring-ink-700')}>
                  {filter.label}
                </button>
              ))}
            </div>
          </div>
          <div className="no-scrollbar mt-2.5 flex gap-2 overflow-x-auto pb-0.5">
            <button onClick={() => setActiveCategory('all')} className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition', activeCategory === 'all' ? 'bg-ember-500 text-white' : 'bg-white text-ink-600 ring-1 ring-ink-200 dark:bg-ink-900 dark:text-ink-300 dark:ring-ink-700')}>All</button>
            {(menu.data?.categories ?? []).map((category) => (
              <button key={category.id} onClick={() => setActiveCategory(category.id)} className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition', activeCategory === category.id ? 'bg-ember-500 text-white' : 'bg-white text-ink-600 ring-1 ring-ink-200 dark:bg-ink-900 dark:text-ink-300 dark:ring-ink-700')}>
                {category.name}
              </button>
            ))}
          </div>
        </div>

        {/* geofence hint */}
        {s.geo.required && (
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs font-medium text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
            <span className="flex items-center gap-2"><MapPin className="h-4 w-4" />Location check is on — we verify you are seated at the restaurant when you place an order.</span>
            <div className="flex items-center gap-2">
              {geoCheck?.verified && <span className="inline-flex items-center gap-1 font-bold text-mint-700 dark:text-mint-300"><BadgeCheck className="h-4 w-4" />Verified</span>}
              <Button size="sm" variant="outline" loading={checkingGeo} onClick={() => void verifyLocation()}>Verify now</Button>
            </div>
          </div>
        )}

        {/* recommendations */}
        {(recommendations.data ?? []).length > 0 && (
          <section className="mt-5">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 font-display text-lg font-extrabold text-ink-900 dark:text-white"><Sparkles className="h-4 w-4 text-ember-500" />Picked for you</h2>
              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Smart suggestions</span>
            </div>
            <div className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
              {(recommendations.data ?? []).map((rec) => (
                <div key={`${rec.type}-${rec.title}`} className="flex w-[270px] shrink-0 flex-col rounded-2xl border border-ink-200/70 bg-white p-3.5 shadow-soft dark:border-ink-800 dark:bg-ink-900">
                  <div className="flex items-center gap-2">
                    <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-ember-50 dark:bg-ember-900/30">
                      {rec.items[0]?.imageUrl
                        ? <img src={rec.items[0].imageUrl} alt="" className="h-full w-full object-cover" />
                        : <Sparkles className="h-5 w-5 text-ember-500" />}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-ink-900 dark:text-white">{rec.title}</p>
                      <p className="line-clamp-2 text-[11px] font-medium text-ink-500">{rec.reason}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div>
                      {rec.comboPrice != null ? (
                        <p className="text-sm font-extrabold text-ink-900 dark:text-white">{money(rec.comboPrice)}{rec.savings ? <span className="ml-1.5 text-[11px] font-bold text-mint-600">Save {money(rec.savings)}</span> : null}</p>
                      ) : <p className="text-sm font-extrabold text-ink-900 dark:text-white">{money(rec.items[0]?.price ?? 0)}</p>}
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">{rec.type === 'combo' ? 'Combo deal' : rec.type === 'popular' ? 'Bestseller' : rec.type === 'personalized' ? 'For you' : 'Pairs well'}</p>
                    </div>
                    <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => addRecommendation(rec)}>Add</Button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* menu */}
        {groups.length === 0 ? (
          <div className="mt-8">
            <EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="No dishes match your filters"
              description="Try clearing the search or switching the dietary filter."
              action={<Button variant="outline" onClick={() => { setSearchTerm(''); setDietary('all'); setActiveCategory('all'); }}>Clear filters</Button>} />
          </div>
        ) : (
          <div className="mt-4 space-y-8">
            {groups.map(({ category, items }) => (
              <section key={category.id}>
                <div className="mb-3 flex items-end justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl font-extrabold text-ink-900 dark:text-white">{category.name}</h2>
                    {category.description && <p className="mt-0.5 text-xs text-ink-500">{category.description}</p>}
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-ink-400">{items.length} dishes</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {items.map((item) => {
                    const qtyInCart = cart.filter((c) => c.menuItemId === item.id).reduce((sum, c) => sum + c.quantity, 0);
                    const customisable = item.optionGroups.length > 0 || item.variants.length > 0;
                    return (
                      <article key={item.id} className={cx('group relative flex gap-3 rounded-2xl border border-ink-200/70 bg-white p-3.5 shadow-soft transition hover:border-ember-200 dark:border-ink-800 dark:bg-ink-900 dark:hover:border-ember-900', !item.available && 'opacity-60')}>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <div className="flex items-start gap-1.5">
                            <DietMark dietary={item.dietary} />
                            <h3 className="text-sm font-bold leading-snug text-ink-900 dark:text-white">{item.name}</h3>
                            {item.badges.includes('bestseller') && <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />}
                          </div>
                          {item.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-500">{item.description}</p>}
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-medium text-ink-400">
                            <span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />{item.prepMinutes} min</span>
                            <SpiceMeter level={item.spiciness} />
                            {item.badges.filter((b) => b !== 'bestseller').slice(0, 2).map((badge) => (
                              <span key={badge} className="rounded-full bg-mint-50 px-2 py-0.5 font-bold text-mint-700 dark:bg-mint-900/30 dark:text-mint-300">{badge}</span>
                            ))}
                            {item.dietary.includes('jain') && <span className="rounded-full bg-sky-50 px-2 py-0.5 font-bold text-sky-700 dark:bg-sky-900/30 dark:text-sky-300">Jain</span>}
                          </div>
                          <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                            <div>
                              <span className="tabular text-sm font-extrabold text-ink-900 dark:text-white">{money(item.basePrice)}</span>
                              {item.variants.length > 0 && <span className="ml-1 text-[10px] font-semibold text-ink-400">onwards</span>}
                            </div>
                            {!item.available ? (
                              <Badge tone="neutral">Sold out</Badge>
                            ) : qtyInCart > 0 && !customisable ? (
                              <div className="flex items-center gap-1 rounded-xl bg-ember-500 p-0.5 text-white">
                                <button aria-label="Remove one" className="grid h-7 w-7 place-items-center rounded-lg hover:bg-white/15" onClick={() => {
                                  const line = cart.find((c) => c.menuItemId === item.id);
                                  if (line) changeQty(line.key, -1);
                                }}><Minus className="h-3.5 w-3.5" /></button>
                                <span className="tabular w-5 text-center text-xs font-extrabold">{qtyInCart}</span>
                                <button aria-label="Add one" className="grid h-7 w-7 place-items-center rounded-lg hover:bg-white/15" onClick={() => quickAdd(item)}><Plus className="h-3.5 w-3.5" /></button>
                              </div>
                            ) : (
                              <Button size="sm" variant={customisable ? 'outline' : 'primary'} icon={<Plus className="h-3.5 w-3.5" />} onClick={() => (customisable ? openCustomize(item) : quickAdd(item))}>
                                {customisable ? 'Customise' : 'Add'}
                              </Button>
                            )}
                          </div>
                        </div>
                        <ItemImage src={item.imageUrl} name={item.name} className="h-24 w-24 shrink-0 rounded-xl sm:h-28 sm:w-28" />
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}

        <p className="mt-10 pb-4 text-center text-[11px] text-ink-400">
          Prices in {s.restaurant.currency}. Taxes and charges are calculated at checkout. Allergies? Tell us in order notes — our kitchen will take care.
        </p>
      </main>

      {/* floating cart bar */}
      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button onClick={() => setCartOpen(true)} className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3 rounded-2xl bg-ink-900 px-5 py-3.5 text-white shadow-2xl transition hover:bg-ink-800 dark:bg-ember-500 dark:hover:bg-ember-600">
            <span className="flex items-center gap-2.5 text-sm font-bold"><ShoppingBag className="h-4.5 w-4.5" />{cartCount} {cartCount === 1 ? 'item' : 'items'} in cart</span>
            <span className="flex items-center gap-1.5 text-sm font-extrabold">{money(subtotal)}<ChevronRight className="h-4 w-4" /></span>
          </button>
        </div>
      )}

      {/* ---------------------------------- cart drawer -------------------------- */}
      <Drawer
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        title={`Your order · ${s.table.label ?? `Table ${s.table.code}`}`}
        footer={
          <div className="space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold text-ink-500">Item total</span>
              <span className="tabular font-extrabold text-ink-900 dark:text-white">{money(subtotal)}</span>
            </div>
            {estimatedDiscount > 0 && (
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold text-mint-700 dark:text-mint-300">Coupon {appliedCoupon} (est.)</span>
                <span className="tabular font-bold text-mint-700 dark:text-mint-300">− {money(estimatedDiscount)}</span>
              </div>
            )}
            <p className="text-[11px] text-ink-400">Taxes, service charge and the final coupon discount are applied securely when the order is placed.</p>
            <Button size="lg" full loading={placeOrder.isPending} icon={<Check className="h-4 w-4" />} disabled={!cart.length} onClick={() => void submitOrder()}>
              {payNow ? `Pay ${money(Math.max(0, subtotal - estimatedDiscount))} & place order` : 'Place order'}
            </Button>
          </div>
        }
      >
        {cart.length === 0 ? (
          <EmptyState icon={<ShoppingBag className="h-5 w-5" />} title="Your cart is empty" description="Add a few dishes from the menu to get started." action={<Button variant="outline" onClick={() => setCartOpen(false)}>Browse menu</Button>} />
        ) : (
          <div className="space-y-5">
            <div className="space-y-3">
              {cart.map((line) => (
                <div key={line.key} className="flex gap-3 rounded-2xl border border-ink-200/70 p-3 dark:border-ink-800">
                  <ItemImage src={line.imageUrl} name={line.name} className="h-14 w-14 shrink-0 rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-bold text-ink-900 dark:text-white">{line.name}{line.variantName ? <span className="font-medium text-ink-500"> · {line.variantName}</span> : null}</p>
                      <button aria-label={`Remove ${line.name}`} onClick={() => changeQty(line.key, -line.quantity)} className="text-ink-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
                    </div>
                    {line.optionNames.length > 0 && <p className="text-[11px] text-ink-500">{line.optionNames.join(', ')}</p>}
                    {line.instructions && <p className="text-[11px] italic text-ink-400">“{line.instructions}”</p>}
                    <div className="mt-2 flex items-center justify-between">
                      <div className="flex items-center gap-1 rounded-xl border border-ink-200 dark:border-ink-700">
                        <button aria-label="Decrease quantity" className="grid h-8 w-8 place-items-center text-ink-600 hover:text-ember-600" onClick={() => changeQty(line.key, -1)}><Minus className="h-3.5 w-3.5" /></button>
                        <span className="tabular w-6 text-center text-sm font-extrabold">{line.quantity}</span>
                        <button aria-label="Increase quantity" className="grid h-8 w-8 place-items-center text-ink-600 hover:text-ember-600" onClick={() => changeQty(line.key, 1)}><Plus className="h-3.5 w-3.5" /></button>
                      </div>
                      <span className="tabular text-sm font-extrabold text-ink-900 dark:text-white">{money(line.unitPrice * line.quantity)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button onClick={() => { setCartOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-ink-300 py-2.5 text-xs font-bold text-ink-600 hover:border-ember-400 hover:text-ember-600 dark:border-ink-700 dark:text-ink-300">
              <Plus className="h-4 w-4" />Add more dishes
            </button>

            {/* coupon */}
            <div>
              <p className="label">Coupon</p>
              {appliedCoupon ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-mint-200 bg-mint-50 px-3.5 py-2.5 dark:border-mint-900 dark:bg-mint-950/30">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-sm font-bold text-mint-800 dark:text-mint-200"><Tag className="h-4 w-4" />{appliedCoupon} applied</p>
                    <p className="text-[11px] text-mint-700/80 dark:text-mint-300/80">
                      {couponNotYetEligible ? `Add ${money(selectedCoupon!.minOrder - subtotal)} more to unlock this offer` : selectedCoupon ? selectedCoupon.title : 'Will be validated when you place the order'}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => { setAppliedCoupon(''); setCouponCode(''); }}>Remove</Button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Input value={couponCode} onChange={(e) => setCouponCode(e.target.value.toUpperCase())} placeholder="Enter coupon code" className="uppercase" />
                  <Button variant="outline" onClick={() => { const code = applyCouponByCode(couponCode); if (code) toast('Coupon added', `${code} will be applied at checkout.`); }}>Apply</Button>
                </div>
              )}
              {(offers.data?.coupons ?? []).length > 0 && !appliedCoupon && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {offers.data!.coupons.slice(0, 3).map((coupon) => (
                    <button key={coupon.id} onClick={() => { applyCouponByCode(coupon.code); toast('Coupon added', `${coupon.code} — ${coupon.title}`); }} className="rounded-full border border-dashed border-ember-300 px-2.5 py-1 text-[11px] font-bold text-ember-700 hover:bg-ember-50 dark:border-ember-800 dark:text-ember-300 dark:hover:bg-ember-900/20">
                      {coupon.code} · {coupon.title}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* service type + customer + notes */}
            <div className="grid grid-cols-2 gap-2">
              {(['dine_in', 'takeaway'] as const).map((type) => (
                <button key={type} onClick={() => setServiceType(type)} className={cx('rounded-xl border px-3 py-2.5 text-sm font-bold transition', serviceType === type ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-500 dark:border-ink-700')}>
                  {type === 'dine_in' ? 'Dine-in' : 'Takeaway'}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Your name"><Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Optional" autoComplete="name" /></Field>
              <Field label="Phone" hint="Link your phone to earn loyalty points."><Input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="+91…" type="tel" inputMode="tel" autoComplete="tel" /></Field>
            </div>
            <Field label="Notes for the kitchen" hint="Allergies, preferences, celebrations — anything we should know.">
              <Textarea value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} rows={2} placeholder="e.g. No onion in the curry, birthday candle please" />
            </Field>

            <div className="rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
              <Toggle checked={payNow} onChange={setPayNow} label="Pay now" description={payNow ? 'Pay securely via UPI when you place the order.' : 'Pay after your meal at the table or counter.'} />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl border border-ink-200/70 px-4 py-3 dark:border-ink-800">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-500"><Receipt className="h-4 w-4" />Need the bill at your table?</div>
              <Button size="sm" variant="outline" loading={waiterRequest.isPending && waiterRequest.variables === 'bill'} onClick={() => waiterRequest.mutate('bill')}>Request bill</Button>
            </div>
          </div>
        )}
      </Drawer>

      {/* -------------------------------- customize modal ----------------------- */}
      <Modal
        open={Boolean(customizing)}
        onClose={() => setCustomizing(null)}
        title={customizing?.name ?? ''}
        size="lg"
        footer={<>
          <Button variant="ghost" onClick={() => setCustomizing(null)}>Cancel</Button>
          <Button disabled={!customValid} loading={false} icon={<Plus className="h-4 w-4" />} onClick={confirmCustomize}>
            Add · {money(customUnitPrice * customQty)}
          </Button>
        </>}
      >
        {customizing && (
          <div className="space-y-5">
            <div className="flex gap-4">
              <ItemImage src={customizing.imageUrl} name={customizing.name} className="h-24 w-24 shrink-0 rounded-2xl" />
              <div>
                <div className="flex items-center gap-1.5"><DietMark dietary={customizing.dietary} /><p className="font-display text-lg font-bold">{customizing.name}</p></div>
                {customizing.description && <p className="mt-1 text-sm text-ink-500">{customizing.description}</p>}
                <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] font-semibold text-ink-400">
                  <span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />{customizing.prepMinutes} min</span>
                  <SpiceMeter level={customizing.spiciness} />
                  {customizing.allergens.length > 0 && <span>Contains: {customizing.allergens.join(', ')}</span>}
                </div>
              </div>
            </div>

            {customizing.variants.length > 0 && (
              <div>
                <p className="label">Choose a size / variant <span className="font-normal normal-case text-ink-400">(required)</span></p>
                <div className="flex flex-wrap gap-2">
                  {customizing.variants.filter((v) => v.available).map((variant) => (
                    <button key={variant.id} onClick={() => setCustomVariant(variant.id)}
                      className={cx('rounded-xl border px-3.5 py-2 text-sm font-semibold transition', customVariant === variant.id ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-600 dark:border-ink-700 dark:text-ink-300')}>
                      {variant.name}{variant.priceDelta ? <span className="ml-1 text-xs font-bold text-ink-400">+{money(variant.priceDelta)}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {customizing.optionGroups.map((group) => {
              const selectedCount = group.choices.filter((c) => customChoices.includes(c.id)).length;
              const min = Math.max(group.min, group.required ? 1 : 0);
              return (
                <div key={group.id}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <p className="label mb-0">{group.name}</p>
                    <span className="text-[11px] font-semibold text-ink-400">
                      {group.required ? 'Required' : 'Optional'} · choose {min === group.max ? min : `${min}–${group.max}`}
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {group.choices.filter((c) => c.available).map((choice) => {
                      const active = customChoices.includes(choice.id);
                      const maxed = !active && group.max > 1 && selectedCount >= group.max;
                      return (
                        <button key={choice.id} disabled={maxed} onClick={() => toggleChoice(group, choice.id)}
                          className={cx('flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition disabled:opacity-40', active ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ember-300 dark:border-ink-700')}>
                          <span className="flex items-center gap-2 font-semibold text-ink-800 dark:text-ink-100"><DietMark dietary={choice.dietary} />{choice.name}</span>
                          <span className="flex items-center gap-2">
                            {choice.priceDelta > 0 && <span className="text-xs font-bold text-ink-500">+{money(choice.priceDelta)}</span>}
                            <span className={cx('grid h-5 w-5 place-items-center rounded-full border-2', active ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-300 text-transparent dark:border-ink-600')}><Check className="h-3 w-3" /></span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            <Field label="Special instructions" hint="We'll pass this to the chef.">
              <Textarea value={customInstructions} onChange={(e) => setCustomInstructions(e.target.value)} rows={2} maxLength={300} placeholder="e.g. Less spicy, no garlic" />
            </Field>

            <div className="flex items-center justify-between rounded-2xl bg-ink-50 px-4 py-3 dark:bg-ink-950">
              <span className="text-sm font-bold">Quantity</span>
              <div className="flex items-center gap-2 rounded-xl bg-white p-1 ring-1 ring-ink-200 dark:bg-ink-900 dark:ring-ink-700">
                <IconButton label="Decrease quantity" onClick={() => setCustomQty((q) => Math.max(1, q - 1))}><Minus className="h-4 w-4" /></IconButton>
                <span className="tabular w-8 text-center font-display text-lg font-extrabold">{customQty}</span>
                <IconButton label="Increase quantity" onClick={() => setCustomQty((q) => Math.min(50, q + 1))}><Plus className="h-4 w-4" /></IconButton>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* -------------------------------- offers modal -------------------------- */}
      <Modal open={offersOpen} onClose={() => setOffersOpen(false)} title="Offers & combos" size="lg">
        <div className="space-y-5">
          {(offers.data?.coupons ?? []).length > 0 && (
            <div>
              <p className="label">Available coupons</p>
              <div className="space-y-2">
                {offers.data!.coupons.map((coupon) => (
                  <div key={coupon.id} className="flex items-center justify-between gap-3 rounded-2xl border border-dashed border-ember-300 bg-ember-50/50 p-3.5 dark:border-ember-800 dark:bg-ember-900/10">
                    <div className="min-w-0">
                      <p className="font-display text-base font-extrabold tracking-wide text-ember-700 dark:text-ember-300">{coupon.code}</p>
                      <p className="text-xs font-semibold text-ink-600 dark:text-ink-300">{coupon.title}{coupon.minOrder > 0 ? ` · min order ${money(coupon.minOrder)}` : ''}{coupon.maxDiscount ? ` · up to ${money(coupon.maxDiscount)}` : ''}</p>
                      {coupon.validTo && <p className="mt-0.5 text-[11px] text-ink-400">Valid till {new Date(coupon.validTo).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</p>}
                    </div>
                    <Button size="sm" onClick={() => { applyCouponByCode(coupon.code); setOffersOpen(false); setCartOpen(true); toast('Coupon applied', `${coupon.code} — ${coupon.title}`); }}>Apply</Button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {(offers.data?.combos ?? []).length > 0 && (
            <div>
              <p className="label">Value combos</p>
              <div className="space-y-2">
                {offers.data!.combos.map((combo) => (
                  <div key={combo.id} className="rounded-2xl border border-ink-200/70 p-3.5 dark:border-ink-800">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-bold text-ink-900 dark:text-white">{combo.name}</p>
                        {combo.description && <p className="mt-0.5 text-xs text-ink-500">{combo.description}</p>}
                      </div>
                      <span className="tabular shrink-0 font-display text-base font-extrabold text-ink-900 dark:text-white">{money(combo.comboPrice)}</span>
                    </div>
                    {(() => {
                      const entries = (Array.isArray(combo.items) ? combo.items : []) as { menuItemId?: string; quantity?: number }[];
                      const resolved = entries.map((entry) => ({ entry, item: itemsById.get(String(entry.menuItemId ?? '')) }));
                      if (!resolved.length || resolved.some((r) => !r.item)) return null;
                      const regular = resolved.reduce((sum, r) => sum + r.item!.basePrice * (r.entry.quantity ?? 1), 0);
                      return (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-[11px] font-semibold text-ink-500">{resolved.map((r) => `${r.entry.quantity ?? 1}× ${r.item!.name}`).join(' + ')}{regular > combo.comboPrice ? <span className="ml-1.5 text-mint-600">Save {money(regular - combo.comboPrice)}</span> : null}</p>
                          <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => {
                            resolved.forEach((r) => addLine({
                              menuItemId: r.item!.id, name: r.item!.name, imageUrl: r.item!.imageUrl, variantId: null, variantName: null,
                              optionChoiceIds: [], optionNames: [], instructions: '', quantity: r.entry.quantity ?? 1, unitPrice: r.item!.basePrice,
                            }));
                            void api('/api/customer/recommendations/event', {
                              method: 'POST', auth: false, qrToken,
                              body: { eventType: 'combo_accepted', items: resolved.map((r) => ({ menuItemId: r.item!.id, quantity: r.entry.quantity ?? 1 })), comboPrice: combo.comboPrice },
                            }).catch(() => undefined);
                            setOffersOpen(false); setCartOpen(true); toast('Combo added', combo.name);
                          }}>Add combo</Button>
                        </div>
                      );
                    })()}
                  </div>
                ))}
              </div>
            </div>
          )}
          {offers.data?.loyalty && (
            <div className="rounded-2xl bg-gradient-to-br from-ink-900 to-ember-900 p-4 text-white">
              <p className="flex items-center gap-2 text-sm font-bold"><Star className="h-4 w-4 text-amber-300" />Loyalty rewards</p>
              <p className="mt-1 text-xs text-white/80">{offers.data.loyalty.note}</p>
              <p className="mt-2 text-xs font-semibold text-ember-200">This table's visits: {offers.data.loyalty.guestOrders} · Spend {money(offers.data.loyalty.guestSpend)} · {offers.data.loyalty.pointsEarned} points earned</p>
            </div>
          )}
          {!offers.data?.coupons.length && !offers.data?.combos.length && <p className="text-sm text-ink-500">No active offers right now — check back soon.</p>}
        </div>
      </Modal>

      {/* -------------------------------- waiter request modal ------------------ */}
      <Modal open={requestOpen} onClose={() => setRequestOpen(false)} title="Call a waiter"
        footer={<><Button variant="ghost" onClick={() => setRequestOpen(false)}>Cancel</Button><Button loading={waiterRequest.isPending} icon={<BellRing className="h-4 w-4" />} onClick={() => waiterRequest.mutate(requestType)}>Send request</Button></>}>
        <div className="space-y-4">
          <Field label="What do you need?">
            <div className="flex flex-wrap gap-2">
              {REQUEST_TYPES.map((type) => (
                <button key={type} type="button" onClick={() => setRequestType(type)}
                  className={cx('rounded-full border px-3.5 py-2 text-sm font-semibold capitalize transition', requestType === type ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-200 text-ink-600 hover:border-ember-300 dark:border-ink-700 dark:text-ink-300')}>
                  {type}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Note (optional)"><Textarea value={requestNote} onChange={(e) => setRequestNote(e.target.value)} rows={3} placeholder={`e.g. Extra napkins for ${s.table.label ?? `Table ${s.table.code}`}`} /></Field>
        </div>
      </Modal>

      {/* -------------------------------- geofence issue modal ------------------ */}
      <Modal open={Boolean(geoIssue)} onClose={() => setGeoIssue(null)} title="Location check needed"
        footer={<>
          <Button variant="ghost" onClick={() => { setGeoIssue(null); setCartOpen(false); setRequestOpen(true); }}>Ask staff for help</Button>
          <Button icon={<MapPin className="h-4 w-4" />} loading={placeOrder.isPending} onClick={() => { setGeoIssue(null); void submitOrder(); }}>Retry location check</Button>
        </>}>
        <div className="flex gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-amber-100 text-amber-600 dark:bg-amber-900/30"><ShieldAlert className="h-5 w-5" /></span>
          <div>
            <p className="text-sm font-semibold text-ink-800 dark:text-ink-100">{geoIssue?.message}</p>
            <p className="mt-2 text-xs text-ink-500">
              {geoIssue?.requiresFallback
                ? 'If you are seated at the restaurant and location isn’t working, call a waiter using the button below — they can place the order for you or verify your table.'
                : 'Please make sure location access is allowed for this browser, and that you are seated at the restaurant, then try again.'}
            </p>
          </div>
        </div>
      </Modal>
    </div>
  );
}
