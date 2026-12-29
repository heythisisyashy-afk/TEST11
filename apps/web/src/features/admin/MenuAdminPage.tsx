import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toMinor } from '@restro/shared';
import {
  BadgePercent, ChefHat, Edit3, Eye, EyeOff, Flame, FolderOpen, Layers, Plus, RefreshCw, Search,
  Sparkles, Tag, Trash2, UtensilsCrossed, X,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Modal, Select, Skeleton, Table, Textarea, Toggle, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, plainMoney } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
interface Category { id: string; name: string; description: string | null; image_url: string | null; sort_order: number; active: boolean; item_count: number }
interface Variant { id?: string; name: string; priceDelta: number; available: boolean }
interface OptionChoice { id?: string; name: string; priceDelta: number; available: boolean; dietary: string[] }
interface OptionGroup { id?: string; name: string; required: boolean; min: number; max: number; type: 'single' | 'multiple'; choices: OptionChoice[] }
interface MenuItem {
  id: string; categoryId: string; name: string; description: string | null; imageUrl: string | null; price: number; basePrice: number;
  sku: string | null; available: boolean; dietary: string[]; allergens: string[]; spiciness: number; prepMinutes: number;
  badges: string[]; isCombo: boolean; stationId: string | null; sortOrder: number; variants: Variant[]; optionGroups: OptionGroup[];
}
interface MenuResponse { categories: Category[]; items: MenuItem[] }
interface Coupon { id: string; code: string; type: 'percent' | 'flat'; value: number; min_order: number; max_discount: number | null; usage_limit: number | null; used_count: number; valid_to: string | null; active: boolean; created_at: string }
interface Station { id: string; name: string; code: string; active: boolean; sort_order: number; sound_enabled: boolean }

const DIETARY_OPTIONS = ['veg', 'nonveg', 'vegan', 'jain', 'eggetarian', 'gluten_free', 'no_onion', 'no_garlic'];
const ALLERGEN_OPTIONS = ['dairy', 'nuts', 'peanuts', 'gluten', 'soy', 'egg', 'shellfish', 'mustard'];
const BADGE_OPTIONS = ['bestseller', 'chef_special', 'new', 'spicy', 'healthy', 'must_try'];

const DIET_LABEL: Record<string, string> = {
  veg: 'Veg', nonveg: 'Non-veg', vegan: 'Vegan', jain: 'Jain', eggetarian: 'Eggetarian', gluten_free: 'Gluten-free',
  no_onion: 'No onion', no_garlic: 'No garlic', dairy: 'Dairy', nuts: 'Nuts', peanuts: 'Peanuts', gluten: 'Gluten', soy: 'Soy', egg: 'Egg', shellfish: 'Shellfish', mustard: 'Mustard',
  bestseller: 'Bestseller', chef_special: 'Chef special', new: 'New', spicy: 'Spicy', healthy: 'Healthy', must_try: 'Must try',
};

const emptyItem = (categoryId: string): MenuItem => ({
  id: '', categoryId, name: '', description: '', imageUrl: '', price: 0, basePrice: 0, sku: '', available: true,
  dietary: ['veg'], allergens: [], spiciness: 0, prepMinutes: 10, badges: [], isCombo: false, stationId: null, sortOrder: 0, variants: [], optionGroups: [],
});

function ChipToggle({ options, value, onChange, labels = DIET_LABEL }: { options: string[]; value: string[]; onChange: (next: string[]) => void; labels?: Record<string, string> }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const active = value.includes(option);
        return (
          <button key={option} type="button" onClick={() => onChange(active ? value.filter((v) => v !== option) : [...value, option])}
            className={cx('rounded-full border px-3 py-1.5 text-xs font-bold transition', active ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-200 text-ink-500 hover:border-ink-300 dark:border-ink-700')}>
            {labels[option] ?? option}
          </button>
        );
      })}
    </div>
  );
}

/* ================================== page ================================== */
export default function MenuAdminPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId, hasPerm } = useAuth();
  const canManage = hasPerm('menu.manage');
  const canStations = hasPerm('kitchen.station.manage');
  const canDiscount = hasPerm('discount.apply');
  const [tab, setTab] = useState<'items' | 'categories' | 'coupons' | 'stations'>('items');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [availabilityFilter, setAvailabilityFilter] = useState('all');

  /* item editor */
  const [itemModal, setItemModal] = useState(false);
  const [draft, setDraft] = useState<MenuItem | null>(null);
  const [draftPrice, setDraftPrice] = useState('');
  const [saving, setSaving] = useState(false);
  /* category editor */
  const [catModal, setCatModal] = useState(false);
  const [catDraft, setCatDraft] = useState<{ id?: string; name: string; description: string; imageUrl: string; sortOrder: number; active: boolean }>({ name: '', description: '', imageUrl: '', sortOrder: 0, active: true });
  /* coupon editor */
  const [couponModal, setCouponModal] = useState(false);
  const [couponDraft, setCouponDraft] = useState({ code: '', type: 'percent' as 'percent' | 'flat', value: '10', minOrder: '0', maxDiscount: '', usageLimit: '', validTo: '', active: true });
  /* station editor */
  const [stationModal, setStationModal] = useState(false);
  const [stationDraft, setStationDraft] = useState({ name: '', code: '', soundEnabled: true });

  const menu = useQuery<MenuResponse>({
    queryKey: ['admin-menu', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/restaurant/menu-items?includeUnavailable=true'),
  });
  const stations = useQuery<Station[]>({
    queryKey: ['admin-stations', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/restaurant/kitchen-stations'),
  });
  const coupons = useQuery<Coupon[]>({
    queryKey: ['admin-coupons', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/restaurant/coupons'),
  });

  const invalidateMenu = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin-menu'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-coupons'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-stations'] });
  };

  const categories = useMemo(() => (menu.data?.categories ?? []).filter((c) => c.active !== false), [menu.data]);
  const allItems = menu.data?.items ?? [];
  const items = allItems.filter((item) =>
    (categoryFilter === 'all' || item.categoryId === categoryFilter) &&
    (availabilityFilter === 'all' || (availabilityFilter === 'available' ? item.available : !item.available)) &&
    (!search.trim() || item.name.toLowerCase().includes(search.trim().toLowerCase()) || (item.sku ?? '').toLowerCase().includes(search.trim().toLowerCase())),
  );
  const categoryName = (id: string) => categories.find((c) => c.id === id)?.name ?? 'Uncategorised';
  const stationName = (id: string | null) => (stations.data ?? []).find((s) => s.id === id)?.name;

  /* -------------------------------- items -------------------------------- */
  const openNewItem = () => {
    const cat = categories[0];
    if (!cat) { toast('Add a category first', 'Menu items need a category.', 'error'); setTab('categories'); return; }
    setDraft(emptyItem(cat.id)); setDraftPrice(''); setItemModal(true);
  };
  const openEditItem = (item: MenuItem) => {
    setDraft({ ...item, description: item.description ?? '', imageUrl: item.imageUrl ?? '', sku: item.sku ?? '', variants: item.variants ?? [], optionGroups: item.optionGroups ?? [] });
    setDraftPrice(plainMoney(item.basePrice ?? item.price)); setItemModal(true);
  };
  const patchDraft = (patch: Partial<MenuItem>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const saveItem = async () => {
    if (!draft) return;
    if (!draft.name.trim()) { toast('Name is required', 'Give the dish a name.', 'error'); return; }
    if (!draft.categoryId) { toast('Category is required', 'Pick a menu category.', 'error'); return; }
    const priceMinor = toMinor(Number(draftPrice));
    if (!Number.isFinite(priceMinor) || priceMinor < 0) { toast('Invalid price', 'Enter a valid price in rupees.', 'error'); return; }
    setSaving(true);
    const payload = {
      categoryId: draft.categoryId, name: draft.name.trim(), description: draft.description?.trim() || null,
      imageUrl: draft.imageUrl?.trim() ? draft.imageUrl.trim() : null, basePrice: priceMinor, sku: draft.sku?.trim() || null,
      available: draft.available, dietary: draft.dietary, allergens: draft.allergens, spiciness: draft.spiciness,
      prepMinutes: Math.max(1, Number(draft.prepMinutes) || 1), badges: draft.badges, stationId: draft.stationId || null, sortOrder: Number(draft.sortOrder) || 0,
      variants: draft.variants.map((v, i) => ({ name: v.name.trim(), priceDelta: Math.max(0, Number(v.priceDelta) || 0), available: v.available, sortOrder: i })).filter((v) => v.name),
      optionGroups: draft.optionGroups.map((g) => ({
        name: g.name.trim(), required: g.required, min: Number(g.min) || 0, max: Math.max(1, Number(g.max) || 1), type: g.type,
        choices: g.choices.map((c) => ({ name: c.name.trim(), priceDelta: Math.max(0, Number(c.priceDelta) || 0), available: c.available, dietary: c.dietary ?? [] })).filter((c) => c.name),
      })).filter((g) => g.name && g.choices.length > 0),
    };
    try {
      if (draft.id) await api(`/api/restaurant/menu-items/${draft.id}`, { method: 'PATCH', body: payload });
      else await api('/api/restaurant/menu-items', { method: 'POST', body: payload });
      toast(draft.id ? 'Dish updated' : 'Dish added', `${draft.name.trim()} saved to the menu.`);
      setItemModal(false); setDraft(null); invalidateMenu();
    } catch (error) { toast('Could not save dish', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSaving(false); }
  };

  const toggleAvailability = async (item: MenuItem) => {
    try {
      await api(`/api/restaurant/menu-items/${item.id}/availability`, { method: 'PATCH', body: { available: !item.available } });
      toast(item.available ? 'Marked sold out' : 'Back on the menu', item.name);
      invalidateMenu();
    } catch (error) { toast('Could not update availability', error instanceof Error ? error.message : 'Please try again.', 'error'); }
  };

  const archiveItem = async (item: MenuItem) => {
    if (!window.confirm(`Remove “${item.name}” from the menu? Existing orders are not affected.`)) return;
    try {
      await api(`/api/restaurant/menu-items/${item.id}`, { method: 'DELETE' });
      toast('Dish removed from menu', item.name);
      invalidateMenu();
    } catch (error) { toast('Could not remove dish', error instanceof Error ? error.message : 'Please try again.', 'error'); }
  };

  /* ------------------------------ variants UI ----------------------------- */
  const addVariant = () => patchDraft({ variants: [...(draft?.variants ?? []), { name: '', priceDelta: 0, available: true }] });
  const updateVariant = (index: number, patch: Partial<Variant>) => patchDraft({ variants: (draft?.variants ?? []).map((v, i) => (i === index ? { ...v, ...patch } : v)) });
  const removeVariant = (index: number) => patchDraft({ variants: (draft?.variants ?? []).filter((_, i) => i !== index) });
  const addGroup = () => patchDraft({ optionGroups: [...(draft?.optionGroups ?? []), { name: '', required: false, min: 0, max: 1, type: 'single', choices: [{ name: '', priceDelta: 0, available: true, dietary: [] }] }] });
  const updateGroup = (index: number, patch: Partial<OptionGroup>) => patchDraft({ optionGroups: (draft?.optionGroups ?? []).map((g, i) => (i === index ? { ...g, ...patch } : g)) });
  const removeGroup = (index: number) => patchDraft({ optionGroups: (draft?.optionGroups ?? []).filter((_, i) => i !== index) });
  const updateChoice = (gi: number, ci: number, patch: Partial<OptionChoice>) => {
    const groups = (draft?.optionGroups ?? []).map((g, i) => (i === gi ? { ...g, choices: g.choices.map((c, j) => (j === ci ? { ...c, ...patch } : c)) } : g));
    patchDraft({ optionGroups: groups });
  };
  const addChoice = (gi: number) => updateGroup(gi, { choices: [...(draft?.optionGroups[gi]?.choices ?? []), { name: '', priceDelta: 0, available: true, dietary: [] }] });
  const removeChoice = (gi: number, ci: number) => {
    const groups = (draft?.optionGroups ?? []).map((g, i) => (i === gi ? { ...g, choices: g.choices.filter((_, j) => j !== ci) } : g));
    patchDraft({ optionGroups: groups });
  };

  /* ------------------------------ categories ------------------------------ */
  const openNewCategory = () => { setCatDraft({ name: '', description: '', imageUrl: '', sortOrder: (menu.data?.categories.length ?? 0) * 10, active: true }); setCatModal(true); };
  const openEditCategory = (c: Category) => { setCatDraft({ id: c.id, name: c.name, description: c.description ?? '', imageUrl: c.image_url ?? '', sortOrder: c.sort_order ?? 0, active: c.active }); setCatModal(true); };
  const saveCategory = async () => {
    if (!catDraft.name.trim()) { toast('Name is required', 'Give the category a name.', 'error'); return; }
    setSaving(true);
    try {
      const body = { name: catDraft.name.trim(), description: catDraft.description.trim() || undefined, imageUrl: catDraft.imageUrl.trim() || undefined, sortOrder: Number(catDraft.sortOrder) || 0, active: catDraft.active };
      if (catDraft.id) await api(`/api/restaurant/categories/${catDraft.id}`, { method: 'PATCH', body });
      else await api('/api/restaurant/categories', { method: 'POST', body });
      toast(catDraft.id ? 'Category updated' : 'Category added', catDraft.name.trim());
      setCatModal(false); invalidateMenu();
    } catch (error) { toast('Could not save category', error instanceof Error ? error.message : 'Try again.', 'error'); }
    finally { setSaving(false); }
  };
  const toggleCategory = async (c: Category) => {
    try {
      if (c.active) await api(`/api/restaurant/categories/${c.id}`, { method: 'DELETE' });
      else await api(`/api/restaurant/categories/${c.id}`, { method: 'PATCH', body: { active: true } });
      toast(c.active ? 'Category hidden' : 'Category restored', c.name);
      invalidateMenu();
    } catch (error) { toast('Could not update category', error instanceof Error ? error.message : 'Try again.', 'error'); }
  };

  /* -------------------------------- coupons ------------------------------- */
  const openNewCoupon = () => { setCouponDraft({ code: '', type: 'percent', value: '10', minOrder: '0', maxDiscount: '', usageLimit: '', validTo: '', active: true }); setCouponModal(true); };
  const saveCoupon = async () => {
    const code = couponDraft.code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,30}$/.test(code)) { toast('Invalid coupon code', 'Use 2–30 letters, numbers, hyphens or underscores.', 'error'); return; }
    const rawValue = Number(couponDraft.value);
    if (!Number.isFinite(rawValue) || rawValue <= 0) { toast('Invalid value', 'Enter a discount value.', 'error'); return; }
    const value = couponDraft.type === 'percent' ? Math.round(rawValue) : Math.round(rawValue * 100);
    setSaving(true);
    try {
      await api('/api/restaurant/coupons', {
        method: 'POST',
        body: {
          code, type: couponDraft.type, value, minOrder: Math.max(0, toMinor(Number(couponDraft.minOrder) || 0)),
          maxDiscount: couponDraft.maxDiscount ? Math.max(0, toMinor(Number(couponDraft.maxDiscount))) : null,
          usageLimit: couponDraft.usageLimit ? Math.max(1, Math.round(Number(couponDraft.usageLimit))) : null,
          validTo: couponDraft.validTo ? new Date(`${couponDraft.validTo}T23:59:59`).toISOString() : null,
          active: couponDraft.active,
        },
      });
      toast('Coupon created', `${code} is ready to use.`);
      setCouponModal(false);
      void queryClient.invalidateQueries({ queryKey: ['admin-coupons'] });
    } catch (error) { toast('Could not create coupon', error instanceof Error ? error.message : 'Try again.', 'error'); }
    finally { setSaving(false); }
  };
  const toggleCoupon = async (coupon: Coupon) => {
    try {
      await api(`/api/restaurant/coupons/${coupon.id}`, { method: 'PATCH', body: { active: !coupon.active } });
      toast(coupon.active ? 'Coupon paused' : 'Coupon activated', coupon.code);
      void queryClient.invalidateQueries({ queryKey: ['admin-coupons'] });
    } catch (error) { toast('Could not update coupon', error instanceof Error ? error.message : 'Try again.', 'error'); }
  };

  /* ------------------------------- stations ------------------------------- */
  const openNewStation = () => { setStationDraft({ name: '', code: '', soundEnabled: true }); setStationModal(true); };
  const saveStation = async () => {
    if (!stationDraft.name.trim() || !stationDraft.code.trim()) { toast('Name and code are required', 'e.g. Tandoor / TANDOOR', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/restaurant/kitchen-stations', { method: 'POST', body: { name: stationDraft.name.trim(), code: stationDraft.code.trim().toUpperCase(), soundEnabled: stationDraft.soundEnabled } });
      toast('Station saved', stationDraft.name.trim());
      setStationModal(false);
      void queryClient.invalidateQueries({ queryKey: ['admin-stations'] });
    } catch (error) { toast('Could not save station', error instanceof Error ? error.message : 'Try again.', 'error'); }
    finally { setSaving(false); }
  };
  const toggleStation = async (station: Station) => {
    try {
      await api(`/api/restaurant/stations/${station.id}`, { method: 'PATCH', body: { active: !station.active } });
      void queryClient.invalidateQueries({ queryKey: ['admin-stations'] });
    } catch (error) { toast('Could not update station', error instanceof Error ? error.message : 'Try again.', 'error'); }
  };

  const TABS = [
    { id: 'items', label: 'Menu items', icon: <UtensilsCrossed className="h-4 w-4" />, count: allItems.length },
    { id: 'categories', label: 'Categories', icon: <FolderOpen className="h-4 w-4" />, count: categories.length },
    { id: 'coupons', label: 'Offers & coupons', icon: <Tag className="h-4 w-4" />, count: (coupons.data ?? []).length },
    { id: 'stations', label: 'Kitchen stations', icon: <ChefHat className="h-4 w-4" />, count: (stations.data ?? []).length },
  ] as const;

  return (
    <>
      <PageHeader title="Menu manager" subtitle="Dishes, prices, variants, diet tags, offers and kitchen routing for this outlet."
        actions={<Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', menu.isFetching && 'animate-spin')} />} onClick={() => { void menu.refetch(); void coupons.refetch(); void stations.refetch(); }}>Refresh</Button>} />

      {/* tab bar */}
      <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900 sm:grid-cols-4">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}<span className={cx('tabular rounded-full px-1.5 py-0.5 text-[10px] font-black', tab === t.id ? 'bg-white/20 dark:bg-ink-900/10' : 'bg-ink-100 dark:bg-ink-800')}>{t.count}</span>
          </button>
        ))}
      </div>

      {/* ------------------------------ menu items ---------------------------- */}
      {tab === 'items' && (
        <>
          <Card className="mb-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search dishes or SKU…" className="pl-10" />
              </div>
              <div className="flex flex-wrap gap-2">
                <Select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-auto min-w-[150px]">
                  <option value="all">All categories</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
                <Select value={availabilityFilter} onChange={(e) => setAvailabilityFilter(e.target.value)} className="w-auto">
                  <option value="all">Any availability</option>
                  <option value="available">Available</option>
                  <option value="unavailable">Sold out / hidden</option>
                </Select>
                {canManage && <Button icon={<Plus className="h-4 w-4" />} onClick={openNewItem}>Add dish</Button>}
              </div>
            </div>
          </Card>

          {menu.isPending ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div>
          ) : menu.isError ? (
            <Card><EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title="Could not load the menu" description={(menu.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void menu.refetch()}>Retry</Button>} /></Card>
          ) : items.length === 0 ? (
            <Card><EmptyState icon={<UtensilsCrossed className="h-5 w-5" />} title={allItems.length === 0 ? 'Your menu is empty' : 'No dishes match these filters'} description={allItems.length === 0 ? 'Add your first dish to start taking orders.' : 'Try clearing the search or filters.'}
              action={allItems.length === 0 && canManage ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNewItem}>Add your first dish</Button> : <Button variant="outline" onClick={() => { setSearch(''); setCategoryFilter('all'); setAvailabilityFilter('all'); }}>Clear filters</Button>} /></Card>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {items.map((item) => (
                <Card key={item.id} className={cx('flex gap-4 p-4', !item.available && 'opacity-70')}>
                  {item.imageUrl ? <img src={item.imageUrl} alt="" className="h-20 w-20 shrink-0 rounded-2xl object-cover" />
                    : <div className="grid h-20 w-20 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-ember-100 to-amber-50 font-display text-2xl font-black text-ember-500 dark:from-ember-900/40 dark:to-ink-800">{item.name.slice(0, 1)}</div>}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="font-display text-base font-extrabold leading-tight text-ink-900 dark:text-white">{item.name}</h3>
                          {item.dietary.includes('nonveg') ? <span className="grid h-3.5 w-3.5 place-items-center rounded-[3px] border border-rose-500"><span className="h-1.5 w-1.5 rounded-full bg-rose-500" /></span>
                            : item.dietary.includes('veg') || item.dietary.includes('vegan') ? <span className="grid h-3.5 w-3.5 place-items-center rounded-[3px] border border-mint-600"><span className="h-1.5 w-1.5 rounded-full bg-mint-600" /></span> : null}
                          {!item.available && <Badge tone="danger">Sold out</Badge>}
                        </div>
                        <p className="mt-0.5 text-xs font-semibold text-ink-400">{categoryName(item.categoryId)}{item.sku ? ` · ${item.sku}` : ''} · {item.prepMinutes} min{stationName(item.stationId) ? ` · ${stationName(item.stationId)}` : ''}</p>
                      </div>
                      <p className="tabular shrink-0 font-display text-lg font-extrabold text-ink-900 dark:text-white">{money(item.basePrice)}</p>
                    </div>
                    {item.description && <p className="mt-1 line-clamp-2 text-xs text-ink-500">{item.description}</p>}
                    <div className="mt-2 flex flex-wrap gap-1">
                      {item.variants.length > 0 && <Badge tone="neutral">{item.variants.length} variant{item.variants.length === 1 ? '' : 's'}</Badge>}
                      {item.optionGroups.length > 0 && <Badge tone="neutral">{item.optionGroups.length} option group{item.optionGroups.length === 1 ? '' : 's'}</Badge>}
                      {item.badges.map((b) => <Badge key={b} tone={b === 'bestseller' ? 'ember' : b === 'chef_special' ? 'warning' : 'success'}>{DIET_LABEL[b] ?? b}</Badge>)}
                      {item.dietary.filter((d) => !['veg', 'nonveg'].includes(d)).map((d) => <Badge key={d} tone="info">{DIET_LABEL[d] ?? d}</Badge>)}
                      {item.spiciness > 0 && <Badge tone="danger"><Flame className="h-3 w-3" />{Array.from({ length: item.spiciness }).map(() => '🌶').join('')}</Badge>}
                      {item.allergens.map((a) => <Badge key={a} tone="danger">{DIET_LABEL[a] ?? a}</Badge>)}
                    </div>
                    {canManage && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <Button size="sm" variant="outline" icon={<Edit3 className="h-3.5 w-3.5" />} onClick={() => openEditItem(item)}>Edit</Button>
                        <Button size="sm" variant={item.available ? 'outline' : 'success'} icon={item.available ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />} onClick={() => void toggleAvailability(item)}>{item.available ? 'Mark sold out' : 'Make available'}</Button>
                        <Button size="sm" variant="ghost" className="text-rose-600 dark:text-rose-300" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => void archiveItem(item)}>Remove</Button>
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      {/* ------------------------------ categories ---------------------------- */}
      {tab === 'categories' && (
        <>
          <div className="mb-4 flex items-center justify-between">
            <p className="text-sm text-ink-500">Organise your menu into sections like Starters, Mains and Desserts. Hidden categories don’t show on QR menus.</p>
            {canManage && <Button icon={<Plus className="h-4 w-4" />} onClick={openNewCategory}>Add category</Button>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {(menu.data?.categories ?? []).map((c) => (
              <Card key={c.id} className={cx('p-4', !c.active && 'opacity-60')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><h3 className="font-display text-lg font-extrabold">{c.name}</h3><p className="text-xs font-semibold text-ink-400">{c.item_count} dish{c.item_count === 1 ? '' : 'es'} · position {c.sort_order}</p></div>
                  <Badge tone={c.active ? 'success' : 'neutral'}>{c.active ? 'Visible' : 'Hidden'}</Badge>
                </div>
                {c.description && <p className="mt-2 text-xs text-ink-500">{c.description}</p>}
                {canManage && (
                  <div className="mt-3 flex gap-1.5">
                    <Button size="sm" variant="outline" icon={<Edit3 className="h-3.5 w-3.5" />} onClick={() => openEditCategory(c)}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => void toggleCategory(c)}>{c.active ? 'Hide' : 'Restore'}</Button>
                  </div>
                )}
              </Card>
            ))}
            {(menu.data?.categories ?? []).length === 0 && !menu.isPending && (
              <div className="sm:col-span-2 xl:col-span-3"><Card><EmptyState icon={<FolderOpen className="h-5 w-5" />} title="No categories yet" description="Create your first category to start adding dishes." action={canManage ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNewCategory}>Add category</Button> : undefined} /></Card></div>
            )}
          </div>
        </>
      )}

      {/* ------------------------------- coupons ------------------------------ */}
      {tab === 'coupons' && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-ink-500">Discount codes guests can apply from the QR menu, kiosk and POS.</p>
            {canDiscount && <Button icon={<Plus className="h-4 w-4" />} onClick={openNewCoupon}>Create coupon</Button>}
          </div>
          <Card className="p-0 sm:p-0">
            {coupons.isPending ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
              : (coupons.data ?? []).length === 0 ? <div className="p-5"><EmptyState icon={<Tag className="h-5 w-5" />} title="No coupons yet" description="Create a percentage or flat discount code to boost repeat orders." action={canDiscount ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNewCoupon}>Create coupon</Button> : undefined} /></div>
                : (
                  <Table headers={['Code', 'Discount', 'Min order', 'Usage', 'Valid until', 'Status', '']}>
                    {(coupons.data ?? []).map((c) => (
                      <tr key={c.id}>
                        <td className="px-3 py-3"><span className="inline-flex items-center gap-1.5 rounded-lg bg-ember-50 px-2.5 py-1 font-mono text-sm font-black text-ember-700 dark:bg-ember-900/30 dark:text-ember-300"><BadgePercent className="h-3.5 w-3.5" />{c.code}</span></td>
                        <td className="px-3 py-3 text-sm font-bold">{c.type === 'percent' ? `${c.value}% off` : `${money(c.value)} off`}{c.max_discount ? <span className="block text-[11px] font-normal text-ink-400">up to {money(c.max_discount)}</span> : null}</td>
                        <td className="tabular px-3 py-3 text-sm text-ink-500">{c.min_order ? money(c.min_order) : 'None'}</td>
                        <td className="tabular px-3 py-3 text-sm text-ink-500">{c.used_count}{c.usage_limit ? ` / ${c.usage_limit}` : ''}</td>
                        <td className="px-3 py-3 text-xs text-ink-500">{c.valid_to ? dateTime(c.valid_to) : 'No expiry'}</td>
                        <td className="px-3 py-3"><Badge tone={c.active ? 'success' : 'neutral'}>{c.active ? 'Active' : 'Paused'}</Badge></td>
                        <td className="px-3 py-3 text-right">{canDiscount && <Button size="sm" variant="ghost" onClick={() => void toggleCoupon(c)}>{c.active ? 'Pause' : 'Activate'}</Button>}</td>
                      </tr>
                    ))}
                  </Table>
                )}
          </Card>
        </>
      )}

      {/* ------------------------------- stations ----------------------------- */}
      {tab === 'stations' && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-ink-500">Route dishes to the right station. The Kitchen Display shows station tabs so chefs only see their tickets.</p>
            {canStations && <Button icon={<Plus className="h-4 w-4" />} onClick={openNewStation}>Add station</Button>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {(stations.data ?? []).map((s) => (
              <Card key={s.id} className={cx('p-4', !s.active && 'opacity-60')}>
                <div className="flex items-start justify-between gap-2">
                  <div><p className="font-display text-lg font-extrabold">{s.name}</p><p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Code {s.code}</p></div>
                  <Badge tone={s.active ? 'success' : 'neutral'}>{s.active ? 'Active' : 'Inactive'}</Badge>
                </div>
                <p className="mt-3 text-xs text-ink-500">{allItems.filter((i) => i.stationId === s.id).length} dishes routed here · {s.sound_enabled ? 'New-order sound on' : 'Sound off'}</p>
                {canStations && <div className="mt-3"><Button size="sm" variant="outline" onClick={() => void toggleStation(s)}>{s.active ? 'Deactivate' : 'Activate'}</Button></div>}
              </Card>
            ))}
            {(stations.data ?? []).length === 0 && !stations.isPending && (
              <div className="sm:col-span-2 xl:col-span-3"><Card><EmptyState icon={<ChefHat className="h-5 w-5" />} title="No kitchen stations yet" description="Add a station like Tandoor, Curry or Cold Section to route dishes." action={canStations ? <Button icon={<Plus className="h-4 w-4" />} onClick={openNewStation}>Add station</Button> : undefined} /></Card></div>
            )}
          </div>
        </>
      )}

      {/* ============================ item modal ============================ */}
      <Modal open={itemModal && Boolean(draft)} onClose={() => { setItemModal(false); setDraft(null); }} title={draft?.id ? 'Edit dish' : 'Add a new dish'} size="xl"
        footer={<><Button variant="ghost" onClick={() => { setItemModal(false); setDraft(null); }}>Cancel</Button><Button loading={saving} icon={<Sparkles className="h-4 w-4" />} onClick={() => void saveItem()}>{draft?.id ? 'Save changes' : 'Add dish to menu'}</Button></>}>
        {draft && (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Dish name"><Input value={draft.name} onChange={(e) => patchDraft({ name: e.target.value })} placeholder="e.g. Paneer Butter Masala" maxLength={120} /></Field>
              <Field label="Category">
                <Select value={draft.categoryId} onChange={(e) => patchDraft({ categoryId: e.target.value })}>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Selling price (₹)" hint="Base price before variants and add-ons.">
                <Input value={draftPrice} onChange={(e) => setDraftPrice(e.target.value)} type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" />
              </Field>
              <Field label="Preparation time (minutes)"><Input value={draft.prepMinutes} onChange={(e) => patchDraft({ prepMinutes: Math.max(1, Number(e.target.value) || 1) })} type="number" min={1} max={180} /></Field>
            </div>
            <Field label="Description"><Textarea rows={2} value={draft.description ?? ''} onChange={(e) => patchDraft({ description: e.target.value })} maxLength={1000} placeholder="Appears on the QR menu & kiosk" /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Image URL (optional)"><Input value={draft.imageUrl ?? ''} onChange={(e) => patchDraft({ imageUrl: e.target.value })} placeholder="https://…" /></Field>
              <Field label="SKU / kitchen code (optional)"><Input value={draft.sku ?? ''} onChange={(e) => patchDraft({ sku: e.target.value })} placeholder="e.g. PBM-01" maxLength={40} /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Kitchen station">
                <Select value={draft.stationId ?? ''} onChange={(e) => patchDraft({ stationId: e.target.value || null })}>
                  <option value="">Not routed to a specific station</option>
                  {(stations.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
                </Select>
              </Field>
              <Field label="Menu position" hint="Lower numbers appear first."><Input value={draft.sortOrder} onChange={(e) => patchDraft({ sortOrder: Number(e.target.value) || 0 })} type="number" /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Toggle checked={draft.available} onChange={(v) => patchDraft({ available: v })} label="Available for ordering" description="Turn off to mark sold out" />
              <Toggle checked={draft.dietary.includes('veg') && !draft.dietary.includes('nonveg')} onChange={(v) => {
                const rest = draft.dietary.filter((d) => !['veg', 'nonveg'].includes(d));
                patchDraft({ dietary: v ? [rest[0] === 'nonveg' ? 'veg' : 'veg', ...rest.filter((d) => d !== 'nonveg')] : rest });
              }} label="Vegetarian" description="Shows the green veg mark" />
              <Toggle checked={draft.dietary.includes('nonveg')} onChange={(v) => {
                const rest = draft.dietary.filter((d) => !['veg', 'nonveg'].includes(d));
                patchDraft({ dietary: v ? ['nonveg', ...rest] : rest });
              }} label="Non-vegetarian" description="Shows the red non-veg mark" />
            </div>
            <Field label="Dietary tags"><ChipToggle options={DIETARY_OPTIONS} value={draft.dietary} onChange={(next) => patchDraft({ dietary: next })} /></Field>
            <Field label="Allergens"><ChipToggle options={ALLERGEN_OPTIONS} value={draft.allergens} onChange={(next) => patchDraft({ allergens: next })} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Spice level">
                <div className="flex gap-1.5">{[0, 1, 2, 3].map((level) => (
                  <button key={level} type="button" onClick={() => patchDraft({ spiciness: level })} className={cx('flex-1 rounded-xl border-2 px-2 py-2 text-xs font-bold', draft.spiciness === level ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-500 dark:border-ink-700')}>
                    {level === 0 ? 'None' : '🌶'.repeat(level)}
                  </button>
                ))}</div>
              </Field>
              <Field label="Highlights / badges"><ChipToggle options={BADGE_OPTIONS} value={draft.badges} onChange={(next) => patchDraft({ badges: next })} /></Field>
            </div>

            {/* variants */}
            <div className="rounded-2xl border border-ink-200/70 p-4 dark:border-ink-800">
              <div className="mb-2 flex items-center justify-between"><div><p className="font-display text-sm font-extrabold">Variants</p><p className="text-xs text-ink-400">e.g. Half / Full or Regular / Large with a price difference in ₹.</p></div><Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={addVariant}>Add variant</Button></div>
              {draft.variants.length === 0 ? <p className="text-xs text-ink-400">No variants — guests order at the base price.</p> : (
                <div className="space-y-2">
                  {draft.variants.map((v, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input value={v.name} onChange={(e) => updateVariant(i, { name: e.target.value })} placeholder="Variant name (e.g. Large)" className="flex-1" />
                      <div className="relative w-32"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-ink-400">+₹</span><Input value={Number.isFinite(v.priceDelta) ? v.priceDelta / 100 : 0} onChange={(e) => updateVariant(i, { priceDelta: Math.round((Number(e.target.value) || 0) * 100) })} type="number" min="0" step="0.01" className="pl-8" /></div>
                      <IconButton label="Remove variant" onClick={() => removeVariant(i)}><X className="h-4 w-4" /></IconButton>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* option groups */}
            <div className="rounded-2xl border border-ink-200/70 p-4 dark:border-ink-800">
              <div className="mb-2 flex items-center justify-between"><div><p className="font-display text-sm font-extrabold">Add-on option groups</p><p className="text-xs text-ink-400">e.g. Choose a size, or pick add-ons like extra cheese, dips or drinks.</p></div><Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={addGroup}>Add group</Button></div>
              {draft.optionGroups.length === 0 ? <p className="text-xs text-ink-400">No option groups for this dish.</p> : (
                <div className="space-y-4">
                  {draft.optionGroups.map((g, gi) => (
                    <div key={gi} className="rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto]">
                        <Input value={g.name} onChange={(e) => updateGroup(gi, { name: e.target.value })} placeholder="Group name (e.g. Add-ons)" />
                        <Select value={g.type} onChange={(e) => { const type = e.target.value as 'single' | 'multiple'; updateGroup(gi, { type, max: type === 'single' ? 1 : Math.max(1, g.max) }); }} className="w-28" aria-label="Selection type">
                          <option value="single">Pick one</option><option value="multiple">Pick many</option>
                        </Select>
                        <Input value={g.min} onChange={(e) => updateGroup(gi, { min: Math.max(0, Number(e.target.value) || 0) })} type="number" min={0} className="w-16" aria-label="Minimum selections" title="Minimum selections" />
                        <Input value={g.max} onChange={(e) => updateGroup(gi, { max: Math.max(1, Number(e.target.value) || 1) })} type="number" min={1} className="w-16" aria-label="Maximum selections" title="Maximum selections" />
                        <IconButton label="Remove group" onClick={() => removeGroup(gi)}><X className="h-4 w-4" /></IconButton>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-ink-500">
                        <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={g.required} onChange={(e) => updateGroup(gi, { required: e.target.checked, min: e.target.checked ? Math.max(1, g.min) : 0 })} className="h-3.5 w-3.5 accent-ember-500" />Required</label>
                        <span>Min {g.min} · Max {g.max} selections</span>
                        <button type="button" onClick={() => addChoice(gi)} className="ml-auto inline-flex items-center gap-1 font-bold text-ember-600 hover:underline"><Plus className="h-3 w-3" />Add choice</button>
                      </div>
                      <div className="mt-2 space-y-1.5">
                        {g.choices.map((c, ci) => (
                          <div key={ci} className="flex items-center gap-2">
                            <Input value={c.name} onChange={(e) => updateChoice(gi, ci, { name: e.target.value })} placeholder="Choice name (e.g. Extra cheese)" className="flex-1" />
                            <div className="relative w-28"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-ink-400">+₹</span><Input value={Number.isFinite(c.priceDelta) ? c.priceDelta / 100 : 0} onChange={(e) => updateChoice(gi, ci, { priceDelta: Math.round((Number(e.target.value) || 0) * 100) })} type="number" min="0" step="0.01" className="pl-8" /></div>
                            <IconButton label="Remove choice" onClick={() => removeChoice(gi, ci)}><X className="h-4 w-4" /></IconButton>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* ========================== category modal ========================== */}
      <Modal open={catModal} onClose={() => setCatModal(false)} title={catDraft.id ? 'Edit category' : 'Add category'} size="md"
        footer={<><Button variant="ghost" onClick={() => setCatModal(false)}>Cancel</Button><Button loading={saving} onClick={() => void saveCategory()}>{catDraft.id ? 'Save category' : 'Add category'}</Button></>}>
        <div className="space-y-4">
          <Field label="Category name"><Input value={catDraft.name} onChange={(e) => setCatDraft({ ...catDraft, name: e.target.value })} placeholder="e.g. Starters" maxLength={80} /></Field>
          <Field label="Description (optional)"><Textarea rows={2} value={catDraft.description} onChange={(e) => setCatDraft({ ...catDraft, description: e.target.value })} maxLength={300} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Sort order" hint="Lower numbers appear first."><Input type="number" value={catDraft.sortOrder} onChange={(e) => setCatDraft({ ...catDraft, sortOrder: Number(e.target.value) || 0 })} /></Field>
            <Field label="Cover image URL (optional)"><Input value={catDraft.imageUrl} onChange={(e) => setCatDraft({ ...catDraft, imageUrl: e.target.value })} placeholder="https://…" /></Field>
          </div>
          {catDraft.id && <Toggle checked={catDraft.active} onChange={(v) => setCatDraft({ ...catDraft, active: v })} label="Visible on menus" description="Hidden categories are excluded from QR menus and kiosk." />}
        </div>
      </Modal>

      {/* =========================== coupon modal =========================== */}
      <Modal open={couponModal} onClose={() => setCouponModal(false)} title="Create coupon" size="md"
        footer={<><Button variant="ghost" onClick={() => setCouponModal(false)}>Cancel</Button><Button loading={saving} icon={<BadgePercent className="h-4 w-4" />} onClick={() => void saveCoupon()}>Create coupon</Button></>}>
        <div className="space-y-4">
          <Field label="Coupon code" hint="Guests type this at checkout. Letters, numbers, hyphen or underscore."><Input value={couponDraft.code} onChange={(e) => setCouponDraft({ ...couponDraft, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} placeholder="e.g. FESTIVE20" className="font-mono font-bold uppercase" maxLength={30} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Discount type">
              <Select value={couponDraft.type} onChange={(e) => setCouponDraft({ ...couponDraft, type: e.target.value as 'percent' | 'flat' })}>
                <option value="percent">Percentage off</option><option value="flat">Flat amount off</option>
              </Select>
            </Field>
            <Field label={couponDraft.type === 'percent' ? 'Percent off (%)' : 'Amount off (₹)'}><Input type="number" min="1" step={couponDraft.type === 'percent' ? 1 : 0.01} value={couponDraft.value} onChange={(e) => setCouponDraft({ ...couponDraft, value: e.target.value })} /></Field>
            <Field label="Minimum order value (₹)" hint="0 means no minimum."><Input type="number" min="0" step="0.01" value={couponDraft.minOrder} onChange={(e) => setCouponDraft({ ...couponDraft, minOrder: e.target.value })} /></Field>
            <Field label="Maximum discount (₹)" hint="Optional cap for percentage coupons."><Input type="number" min="0" step="0.01" value={couponDraft.maxDiscount} onChange={(e) => setCouponDraft({ ...couponDraft, maxDiscount: e.target.value })} placeholder="No cap" /></Field>
            <Field label="Usage limit" hint="Total redemptions allowed."><Input type="number" min="1" value={couponDraft.usageLimit} onChange={(e) => setCouponDraft({ ...couponDraft, usageLimit: e.target.value })} placeholder="Unlimited" /></Field>
            <Field label="Valid until"><Input type="date" value={couponDraft.validTo} onChange={(e) => setCouponDraft({ ...couponDraft, validTo: e.target.value })} /></Field>
          </div>
          <Toggle checked={couponDraft.active} onChange={(v) => setCouponDraft({ ...couponDraft, active: v })} label="Activate immediately" description="Pause anytime from the coupons table." />
        </div>
      </Modal>

      {/* =========================== station modal =========================== */}
      <Modal open={stationModal} onClose={() => setStationModal(false)} title="Add kitchen station" size="sm"
        footer={<><Button variant="ghost" onClick={() => setStationModal(false)}>Cancel</Button><Button loading={saving} icon={<Layers className="h-4 w-4" />} onClick={() => void saveStation()}>Save station</Button></>}>
        <div className="space-y-4">
          <Field label="Station name"><Input value={stationDraft.name} onChange={(e) => setStationDraft({ ...stationDraft, name: e.target.value })} placeholder="e.g. Tandoor" /></Field>
          <Field label="Short code" hint="Shown on KDS tickets. Uppercase letters and numbers."><Input value={stationDraft.code} onChange={(e) => setStationDraft({ ...stationDraft, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} placeholder="e.g. TANDOOR" maxLength={20} /></Field>
          <Toggle checked={stationDraft.soundEnabled} onChange={(v) => setStationDraft({ ...stationDraft, soundEnabled: v })} label="Play sound for new tickets" />
        </div>
      </Modal>
    </>
  );
}
