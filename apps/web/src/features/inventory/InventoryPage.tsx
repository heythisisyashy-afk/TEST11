import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight, ArrowUpDown, Boxes, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardList, Clock3,
  FileWarning, FlaskConical, Layers, Minus, Package, PackagePlus, Pencil, Plus, RefreshCw, Search, ShoppingCart,
  Trash2, TrendingDown, TriangleAlert, Truck, Utensils, Warehouse,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Select, Skeleton, StatCard, Table, Textarea,
  Toggle, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, relativeTime } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
type TabId = 'stock' | 'forecast' | 'purchase' | 'recipes' | 'ingredients' | 'suppliers' | 'movements';

interface StockItem {
  stockId: string | null; ingredientId: string; name: string; unit: string; category: string | null;
  quantity: number; minQuantity: number; costPerUnit: number; stockValue: number; expiryDate: string | null;
  status: 'ok' | 'low' | 'out'; updatedAt: string | null;
}
interface StockResponse { branchId: string; items: StockItem[]; summary: { total: number; low: number; out: number; totalValue: number } }

interface Ingredient {
  id: string; name: string; unit: string; category: string | null; costPerUnit: number; shelfLifeDays: number | null;
  supplierId: string | null; supplierName?: string | null; active: boolean; recipeCount?: number; createdAt?: string;
}
interface Supplier {
  id: string; name: string; phone: string | null; email: string | null; gstin: string | null; address: Record<string, unknown>;
  active: boolean; ingredientCount?: number; purchaseOrderCount?: number; createdAt?: string;
}
interface ForecastIngredient {
  ingredientId: string; name: string; unit: string; currentQty: number; minQuantity: number; consumedLast30Days: number;
  avgDailyUsage: number; daysUntilStockout: number | null; suggestedOrderQty: number; costPerUnit: number; estimatedCost: number;
  urgency: 'critical' | 'soon' | 'low' | 'ok';
}
interface ForecastResponse {
  days: number; windowDays: number; generatedAt: string;
  summary: { totalIngredients: number; critical: number; soon: number; low: number; totalEstimatedCost: number };
  ingredients: ForecastIngredient[];
}
interface PoItem { id: string; ingredientId: string; ingredientName: string; unit: string; quantity: number; unitPrice: number; receivedQuantity: number; lineTotal: number }
interface PurchaseOrder {
  id: string; poNo: string; status: string; total: number; expectedAt: string | null; supplierId: string; supplierName: string;
  branchId: string; branchName: string; branchCode: string; createdByName: string | null; createdAt: string; items: PoItem[];
}
interface Recipe {
  id: string; menuItemId: string; menuItemName: string; ingredientId: string; ingredientName: string; quantity: number;
  unit: string; ingredientUnit: string; wastePercent: number; costPerUnit: number; costContribution: number;
}
interface Movement {
  id: string; ingredientId: string; ingredientName: string; unit: string; movementType: string; quantity: number;
  referenceType: string | null; referenceId: string | null; note: string | null; actorName: string | null; createdAt: string;
}
interface MovementsResponse { page: number; limit: number; total: number; items: Movement[] }
interface MenuItemLite { id: string; name: string; basePrice: number; categoryId: string; available: boolean }
interface MenuResponse { categories: { id: string; name: string }[]; items: MenuItemLite[] }

/* --------------------------------- helpers -------------------------------- */
function toMinor(value: string | number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
function toMajor(minor: number): string {
  return (Number(minor || 0) / 100).toFixed(2).replace(/\.00$/, '');
}
function errMessage(error: unknown, fallback = 'Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function qty(n: number): string {
  const rounded = Math.round(Number(n) * 1000) / 1000;
  return rounded.toLocaleString(undefined, { maximumFractionDigits: 3 });
}
const INPUT_CLASS = 'input w-full';

const MOVEMENT_META: Record<string, { label: string; tone: 'success' | 'danger' | 'info' | 'warning' | 'neutral' | 'ember' }> = {
  purchase: { label: 'Purchase', tone: 'success' },
  consumption: { label: 'Order use', tone: 'info' },
  adjustment: { label: 'Adjustment', tone: 'warning' },
  wastage: { label: 'Wastage', tone: 'danger' },
  transfer_in: { label: 'Transfer in', tone: 'ember' },
  transfer_out: { label: 'Transfer out', tone: 'ember' },
};
const URGENCY_META: Record<ForecastIngredient['urgency'], { label: string; tone: 'danger' | 'warning' | 'info' | 'success' }> = {
  critical: { label: 'Critical', tone: 'danger' },
  soon: { label: 'Order soon', tone: 'warning' },
  low: { label: 'Below minimum', tone: 'info' },
  ok: { label: 'Healthy', tone: 'success' },
};
const STOCK_STATUS: Record<StockItem['status'], { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  ok: { label: 'In stock', tone: 'success' },
  low: { label: 'Low', tone: 'warning' },
  out: { label: 'Out of stock', tone: 'danger' },
};

/* ================================== page ================================== */
export default function InventoryPage() {
  const { hasPerm, branches, activeBranchId } = useAuth();
  const canRead = hasPerm('inventory.manage', 'order.view', 'report.view');
  const canWrite = hasPerm('inventory.manage');
  const [tab, setTab] = useState<TabId>('stock');
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';
  const queryClient = useQueryClient();

  const invalidate = () => {
    for (const key of ['inv-stock', 'inv-forecast', 'inv-movements', 'inv-pos', 'inv-ingredients']) void queryClient.invalidateQueries({ queryKey: [key] });
  };

  if (!canRead) {
    return (
      <>
        <PageHeader title="Inventory" subtitle="Stock, recipes, purchasing and wastage." />
        <Card><EmptyState icon={<Boxes className="h-5 w-5" />} title="Inventory is restricted" description="Your role doesn't include inventory access. Ask an owner or manager to grant it." /></Card>
      </>
    );
  }

  const tabs: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: 'stock', label: 'Stock', icon: <Warehouse className="h-4 w-4" /> },
    { id: 'forecast', label: 'Reorder forecast', icon: <TrendingDown className="h-4 w-4" /> },
    { id: 'purchase', label: 'Purchase orders', icon: <ShoppingCart className="h-4 w-4" /> },
    { id: 'recipes', label: 'Recipes', icon: <FlaskConical className="h-4 w-4" /> },
    { id: 'ingredients', label: 'Ingredients', icon: <Layers className="h-4 w-4" /> },
    { id: 'suppliers', label: 'Suppliers', icon: <Truck className="h-4 w-4" /> },
    { id: 'movements', label: 'Stock ledger', icon: <ClipboardList className="h-4 w-4" /> },
  ];

  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle={`Live stock for ${branchName}, recipe-linked usage, purchase orders, wastage and reorder forecasting.`}
        actions={!canWrite ? <Badge tone="neutral">View only</Badge> : undefined}
      />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>
      {tab === 'stock' && <StockTab canWrite={canWrite} branchId={activeBranchId} branchName={branchName} onChanged={invalidate} />}
      {tab === 'forecast' && <ForecastTab branchId={activeBranchId} onChanged={invalidate} canWrite={canWrite} />}
      {tab === 'purchase' && <PurchaseTab canWrite={canWrite} onChanged={invalidate} />}
      {tab === 'recipes' && <RecipesTab canWrite={canWrite} branchId={activeBranchId} />}
      {tab === 'ingredients' && <IngredientsTab canWrite={canWrite} onChanged={invalidate} />}
      {tab === 'suppliers' && <SuppliersTab canWrite={canWrite} onChanged={invalidate} />}
      {tab === 'movements' && <MovementsTab branchId={activeBranchId} />}
    </>
  );
}

/* --------------------------------- stock ---------------------------------- */
function StockTab({ canWrite, branchId, branchName, onChanged }: { canWrite: boolean; branchId: string | null; branchName: string; onChanged: () => void }) {
  const { toast } = useToast();
  const { branches } = useAuth();
  const [lowOnly, setLowOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [adjusting, setAdjusting] = useState<StockItem | null>(null);
  const [wasteOpen, setWasteOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);

  const stock = useQuery<StockResponse>({
    queryKey: ['inv-stock', branchId, lowOnly],
    queryFn: () => api(`/api/inventory/stock${lowOnly ? '?lowStock=true' : ''}`),
  });
  const ingredients = useQuery<Ingredient[]>({ queryKey: ['inv-ingredients'], queryFn: () => api('/api/inventory/ingredients') });

  const items = useMemo(() => {
    const all = stock.data?.items ?? [];
    const term = search.trim().toLowerCase();
    return term ? all.filter((i) => i.name.toLowerCase().includes(term) || (i.category ?? '').toLowerCase().includes(term)) : all;
  }, [stock.data, search]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Stock value" value={money(stock.data?.summary.totalValue ?? 0)} delta="On-hand quantity × unit cost" icon={<Package className="h-5 w-5" />} tone="ember" />
        <StatCard label="Ingredients tracked" value={stock.data?.summary.total ?? 0} delta={branchName} icon={<Boxes className="h-5 w-5" />} tone="sky" />
        <StatCard label="Low stock" value={stock.data?.summary.low ?? 0} delta="At or below minimum level" icon={<TriangleAlert className="h-5 w-5" />} tone="rose" />
        <StatCard label="Out of stock" value={stock.data?.summary.out ?? 0} delta="Zero quantity on hand" icon={<FileWarning className="h-5 w-5" />} tone="rose" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ingredients…" className="pl-9" />
            </div>
            <button type="button" onClick={() => setLowOnly((v) => !v)} className={cx('inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition', lowOnly ? 'border-rose-400 bg-rose-50 text-rose-700 dark:bg-rose-900/20 dark:text-rose-300' : 'border-ink-200 text-ink-500 hover:border-ink-300 dark:border-ink-700')}>
              <TriangleAlert className="h-3.5 w-3.5" />Low stock only
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <>
                <Button size="sm" variant="outline" icon={<FileWarning className="h-3.5 w-3.5" />} onClick={() => setWasteOpen(true)}>Record wastage</Button>
                {branches.length > 1 && <Button size="sm" variant="outline" icon={<ArrowLeftRight className="h-3.5 w-3.5" />} onClick={() => setTransferOpen(true)}>Transfer</Button>}
              </>
            )}
            <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', stock.isFetching && 'animate-spin')} />} onClick={() => void stock.refetch()}>Refresh</Button>
          </div>
        </div>

        {stock.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-11 w-full" />)}</div>
        ) : stock.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load stock" description={errMessage(stock.error)} action={<Button onClick={() => void stock.refetch()}>Retry</Button>} /></div>
        ) : items.length === 0 ? (
          <div className="p-5"><EmptyState icon={<Warehouse className="h-5 w-5" />} title={search || lowOnly ? 'Nothing matches these filters' : 'No ingredients yet'} description={search || lowOnly ? 'Try clearing the search or the low-stock filter.' : 'Add ingredients under the Ingredients tab to start tracking stock for this outlet.'} action={!search && !lowOnly && canWrite ? <Badge tone="neutral">Open the Ingredients tab to begin</Badge> : undefined} /></div>
        ) : (
          <Table headers={['Ingredient', 'Status', 'On hand', 'Minimum', 'Unit cost', 'Stock value', 'Updated', '']}>
            {items.map((item) => {
              const st = STOCK_STATUS[item.status];
              return (
                <tr key={item.ingredientId}>
                  <td className="px-3 py-3">
                    <p className="text-sm font-bold">{item.name}</p>
                    {item.category && <p className="text-[11px] text-ink-400">{item.category}</p>}
                  </td>
                  <td className="px-3 py-3"><Badge tone={st.tone}>{st.label}</Badge></td>
                  <td className="tabular px-3 py-3 text-sm font-extrabold">{qty(item.quantity)} <span className="text-[11px] font-normal text-ink-400">{item.unit}</span></td>
                  <td className="tabular px-3 py-3 text-xs text-ink-500">{qty(item.minQuantity)} {item.unit}</td>
                  <td className="tabular px-3 py-3 text-xs text-ink-500">{money(item.costPerUnit)}</td>
                  <td className="tabular px-3 py-3 text-sm font-bold">{money(item.stockValue)}</td>
                  <td className="px-3 py-3 text-xs text-ink-500" title={item.updatedAt ? dateTime(item.updatedAt) : undefined}>{item.updatedAt ? relativeTime(item.updatedAt) : '—'}</td>
                  <td className="px-3 py-3 text-right">{canWrite && <Button size="sm" variant="outline" icon={<ArrowUpDown className="h-3.5 w-3.5" />} onClick={() => setAdjusting(item)}>Adjust</Button>}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>

      {adjusting && (
        <AdjustStockModal item={adjusting} onClose={() => setAdjusting(null)} onSaved={() => { setAdjusting(null); onChanged(); }} />
      )}
      {wasteOpen && (
        <WastageModal ingredients={ingredients.data ?? []} onClose={() => setWasteOpen(false)} onSaved={() => { setWasteOpen(false); onChanged(); toast('Wastage recorded', 'Stock has been reduced and the wastage was logged.'); }} />
      )}
      {transferOpen && branchId && (
        <TransferModal ingredients={ingredients.data ?? []} fromBranchName={branchName} onClose={() => setTransferOpen(false)} onSaved={(destName) => { setTransferOpen(false); onChanged(); toast('Stock transferred', `Destination outlet (${destName}) stock has been updated.`); }} />
      )}
    </div>
  );
}

function AdjustStockModal({ item, onClose, onSaved }: { item: StockItem; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [mode, setMode] = useState<'add' | 'remove' | 'set'>('add');
  const [amount, setAmount] = useState('');
  const [minQuantity, setMinQuantity] = useState(String(item.minQuantity));
  const [expiryDate, setExpiryDate] = useState(item.expiryDate ? String(item.expiryDate).slice(0, 10) : '');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setMode('add'); setAmount(''); setMinQuantity(String(item.minQuantity));
    setExpiryDate(item.expiryDate ? String(item.expiryDate).slice(0, 10) : ''); setNote('');
  }, [item]);

  const parsedAmount = Number(amount);
  const parsedMin = Number(minQuantity);
  const preview = useMemo(() => {
    if (amount.trim() === '' || !Number.isFinite(parsedAmount)) return item.quantity;
    if (mode === 'set') return parsedAmount;
    if (mode === 'add') return item.quantity + parsedAmount;
    return item.quantity - parsedAmount;
  }, [amount, mode, item.quantity, parsedAmount]);

  const save = async () => {
    const body: Record<string, unknown> = {};
    let quantityChanged = false;
    if (amount.trim() !== '') {
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) { toast('Invalid quantity', 'Enter a quantity of zero or more.', 'error'); return; }
      if (mode === 'set') { body.quantity = parsedAmount; quantityChanged = parsedAmount !== item.quantity; }
      if (mode === 'add' && parsedAmount !== 0) { body.adjustment = parsedAmount; quantityChanged = true; }
      if (mode === 'remove' && parsedAmount !== 0) { body.adjustment = -parsedAmount; quantityChanged = true; }
      if ((mode === 'add' || mode === 'remove') && parsedAmount === 0) { toast('Nothing to change', 'Enter a quantity greater than zero, or use “Set to”.', 'error'); return; }
      if (!Number.isFinite(parsedMin) || parsedMin < 0) { toast('Invalid minimum level', 'Minimum stock must be zero or more.', 'error'); return; }
      if (minQuantity.trim() !== '' && parsedMin !== item.minQuantity) body.minQuantity = parsedMin;
      if (expiryDate !== (item.expiryDate ? String(item.expiryDate).slice(0, 10) : '')) body.expiryDate = expiryDate || null;
      if (note.trim()) body.note = note.trim();
    } else {
      if (minQuantity.trim() === '' || !Number.isFinite(parsedMin) || parsedMin < 0) { toast('Invalid minimum level', 'Enter a minimum stock level of zero or more.', 'error'); return; }
      if (expiryDate !== (item.expiryDate ? String(item.expiryDate).slice(0, 10) : '')) body.expiryDate = expiryDate || null;
      if (parsedMin === item.minQuantity && !('expiryDate' in body)) { toast('Nothing to update', 'Change the quantity, minimum level or expiry date first.', 'error'); return; }
      body.minQuantity = parsedMin;
    }
    setSaving(true);
    try {
      await api(`/api/inventory/stock/${item.ingredientId}`, { method: 'PATCH', body });
      toast(quantityChanged ? 'Stock updated' : 'Stock settings saved', `${item.name}: ${qty(preview)} ${item.unit} on hand.`);
      onSaved();
    } catch (error) { toast('Could not update stock', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Adjust stock · ${item.name}`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>Save change</Button></div>}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3 rounded-2xl bg-ink-50 p-3 text-center dark:bg-ink-950">
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">On hand</p><p className="tabular mt-0.5 font-display text-lg font-extrabold">{qty(item.quantity)} <span className="text-xs font-normal text-ink-400">{item.unit}</span></p></div>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">Minimum</p><p className="tabular mt-0.5 font-display text-lg font-extrabold">{qty(item.minQuantity)}</p></div>
          <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">After change</p><p className={cx('tabular mt-0.5 font-display text-lg font-extrabold', preview < 0 ? 'text-rose-600' : preview <= parsedMin ? 'text-amber-600' : 'text-mint-600')}>{qty(preview)}</p></div>
        </div>
        <div>
          <p className="label">Adjustment type</p>
          <div className="grid grid-cols-3 gap-2">
            {([
              { id: 'add', label: 'Add stock', hint: 'Purchase / return', icon: <Plus className="h-3.5 w-3.5" /> },
              { id: 'remove', label: 'Remove stock', hint: 'Usage / waste', icon: <Minus className="h-3.5 w-3.5" /> },
              { id: 'set', label: 'Set to', hint: 'Stock count', icon: <Pencil className="h-3.5 w-3.5" /> },
            ] as const).map((m) => (
              <button key={m.id} type="button" onClick={() => setMode(m.id)} className={cx('rounded-xl border p-2.5 text-left transition', mode === m.id ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                <p className="flex items-center gap-1.5 text-xs font-extrabold">{m.icon}{m.label}</p>
                <p className="mt-0.5 text-[10px] text-ink-400">{m.hint}</p>
              </button>
            ))}
          </div>
        </div>
        <Field label={mode === 'set' ? `New quantity (${item.unit})` : `Quantity to ${mode === 'add' ? 'add' : 'remove'} (${item.unit})`} hint={mode === 'set' ? 'Use this after a physical stock count.' : 'A stock ledger entry is created automatically.'}>
          <Input type="number" min={0} step="0.001" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" autoFocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`Minimum level (${item.unit})`}><Input type="number" min={0} step="0.001" inputMode="decimal" value={minQuantity} onChange={(e) => setMinQuantity(e.target.value)} /></Field>
          <Field label="Expiry date (optional)"><Input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} /></Field>
        </div>
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Weekly delivery, physical count, spoilage" maxLength={300} /></Field>
      </div>
    </Modal>
  );
}

function WastageModal({ ingredients, onClose, onSaved }: { ingredients: Ingredient[]; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [ingredientId, setIngredientId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = ingredients.find((i) => i.id === ingredientId);

  const save = async () => {
    if (!ingredientId) { toast('Choose an ingredient', 'Select which ingredient was wasted.', 'error'); return; }
    const q = Number(quantity);
    if (!Number.isFinite(q) || q <= 0) { toast('Invalid quantity', 'Enter how much was wasted.', 'error'); return; }
    if (reason.trim().length < 2) { toast('Reason is required', 'e.g. Spoiled, Burnt, Dropped, Expired.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/inventory/wastage', { method: 'POST', body: { ingredientId, quantity: q, reason: reason.trim() } });
      onSaved();
    } catch (error) { toast('Could not record wastage', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="Record wastage" size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={saving} icon={<FileWarning className="h-4 w-4" />} onClick={() => void save()}>Record wastage</Button></div>}
    >
      <div className="space-y-4">
        <p className="rounded-2xl bg-rose-50 p-3 text-xs leading-relaxed text-rose-700 dark:bg-rose-900/20 dark:text-rose-300">Wastage reduces stock immediately and is stored in the stock ledger. It is used in the reorder forecast so usage spikes are reflected in future suggested quantities.</p>
        <Field label="Ingredient">
          <Select value={ingredientId} onChange={(e) => setIngredientId(e.target.value)}>
            <option value="">Select ingredient…</option>
            {ingredients.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
          </Select>
        </Field>
        <Field label={`Quantity wasted${selected ? ` (${selected.unit})` : ''}`}>
          <Input type="number" min={0} step="0.001" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="0" />
        </Field>
        <Field label="Reason">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Spoiled in storage, burnt batch, dropped tray" maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}

function TransferModal({ ingredients, fromBranchName, onClose, onSaved }: { ingredients: Ingredient[]; fromBranchName: string; onClose: () => void; onSaved: (destName: string) => void }) {
  const { toast } = useToast();
  const { branches, activeBranchId } = useAuth();
  const others = branches.filter((b) => b.id !== activeBranchId);
  const [toBranchId, setToBranchId] = useState(others[0]?.id ?? '');
  const [ingredientId, setIngredientId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = ingredients.find((i) => i.id === ingredientId);
  const dest = branches.find((b) => b.id === toBranchId);

  const save = async () => {
    if (!toBranchId) { toast('Choose a destination', 'Select the outlet receiving the stock.', 'error'); return; }
    if (!ingredientId) { toast('Choose an ingredient', 'Select which ingredient to transfer.', 'error'); return; }
    const q = Number(quantity);
    if (!Number.isFinite(q) || q <= 0) { toast('Invalid quantity', 'Enter a quantity greater than zero.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/inventory/transfers', { method: 'POST', body: { toBranchId, ingredientId, quantity: q, ...(note.trim() ? { note: note.trim() } : {}) } });
      onSaved(dest?.name ?? 'destination');
    } catch (error) { toast('Could not transfer stock', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="Transfer stock between outlets" size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => void save()}>Transfer stock</Button></div>}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From"><Input value={fromBranchName} disabled /></Field>
          <Field label="To">
            <Select value={toBranchId} onChange={(e) => setToBranchId(e.target.value)}>
              {others.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Ingredient">
          <Select value={ingredientId} onChange={(e) => setIngredientId(e.target.value)}>
            <option value="">Select ingredient…</option>
            {ingredients.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
          </Select>
        </Field>
        <Field label={`Quantity${selected ? ` (${selected.unit})` : ''}`} hint="Stock leaves the source outlet and arrives at the destination immediately.">
          <Input type="number" min={0} step="0.001" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="0" />
        </Field>
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Weekend stock support" maxLength={300} /></Field>
      </div>
    </Modal>
  );
}

/* -------------------------------- forecast -------------------------------- */
function ForecastTab({ branchId, onChanged, canWrite }: { branchId: string | null; onChanged: () => void; canWrite: boolean }) {
  const [days, setDays] = useState(7);
  const [urgency, setUrgency] = useState<string>('reorder');
  const query = useQuery<ForecastResponse>({
    queryKey: ['inv-forecast', branchId, days],
    queryFn: () => api(`/api/inventory/forecast?days=${days}`),
  });
  const rows = useMemo(() => {
    const all = query.data?.ingredients ?? [];
    if (urgency === 'all') return all;
    if (urgency === 'reorder') return all.filter((i) => i.urgency !== 'ok');
    return all.filter((i) => i.urgency === urgency);
  }, [query.data, urgency]);

  if (query.isPending) return <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div><Skeleton className="h-72 w-full" /></div>;
  if (query.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not build the reorder forecast" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  const d = query.data!;

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Reorder forecast</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">Average daily usage comes from the last {d.windowDays} days of order consumption and wastage. The suggested order quantity covers the next {d.days} day{d.days > 1 ? 's' : ''} of demand plus your minimum stock level.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
            {[3, 7, 14, 30, 60].map((x) => <option key={x} value={x}>Cover {x} days</option>)}
          </Select>
          <Select value={urgency} onChange={(e) => setUrgency(e.target.value)} className="w-40">
            <option value="reorder">Needs reorder</option>
            <option value="all">All ingredients</option>
            <option value="critical">Critical only</option>
            <option value="soon">Order soon</option>
            <option value="low">Below minimum</option>
            <option value="ok">Healthy</option>
          </Select>
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Critical" value={d.summary.critical} delta="Stockout within 2 days" icon={<CircleAlert className="h-5 w-5" />} tone="rose" />
        <StatCard label="Order soon" value={d.summary.soon} delta={`Runs out within ${d.days} days`} icon={<Clock3 className="h-5 w-5" />} tone="ember" />
        <StatCard label="Below minimum" value={d.summary.low} delta="At or under reorder level" icon={<TriangleAlert className="h-5 w-5" />} tone="sky" />
        <StatCard label="Estimated purchase cost" value={money(d.summary.totalEstimatedCost)} delta={`${d.summary.totalIngredients} ingredients tracked`} icon={<ShoppingCart className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="p-5 pb-3">
          <p className="font-display text-base font-extrabold">Suggested purchase list</p>
          <p className="text-xs text-ink-400">Generated {relativeTime(d.generatedAt)} · raise a purchase order from the Purchase orders tab to replenish.</p>
        </div>
        {rows.length === 0 ? (
          <div className="p-5 pt-0"><EmptyState icon={<Check className="h-5 w-5" />} title={urgency === 'reorder' ? 'Stock levels look healthy' : 'No ingredients match this filter'} description={urgency === 'reorder' ? `Nothing needs reordering to cover the next ${d.days} days. Check back after a busy service.` : 'Try another urgency filter.'} /></div>
        ) : (
          <Table headers={['Ingredient', 'On hand', 'Min', 'Avg use / day', 'Days left', 'Urgency', 'Suggested order', 'Est. cost', '']}>
            {rows.map((ing) => {
              const meta = URGENCY_META[ing.urgency];
              return (
                <tr key={ing.ingredientId}>
                  <td className="px-3 py-3 text-sm font-bold">{ing.name}</td>
                  <td className="tabular px-3 py-3 text-sm font-bold">{qty(ing.currentQty)} <span className="text-[11px] font-normal text-ink-400">{ing.unit}</span></td>
                  <td className="tabular px-3 py-3 text-xs text-ink-500">{qty(ing.minQuantity)}</td>
                  <td className="tabular px-3 py-3 text-xs text-ink-500">{qty(ing.avgDailyUsage)}</td>
                  <td className="tabular px-3 py-3 text-sm font-bold">{ing.daysUntilStockout === null ? <span className="text-ink-400">—</span> : <span className={ing.daysUntilStockout <= 2 ? 'text-rose-600' : ing.daysUntilStockout <= d.days ? 'text-amber-600' : ''}>{ing.daysUntilStockout}d</span>}</td>
                  <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                  <td className="tabular px-3 py-3 text-sm font-extrabold">{ing.suggestedOrderQty > 0 ? `${qty(ing.suggestedOrderQty)} ${ing.unit}` : '—'}</td>
                  <td className="tabular px-3 py-3 text-sm">{ing.estimatedCost > 0 ? money(ing.estimatedCost) : '—'}</td>
                  <td className="px-3 py-3 text-right text-[10px] text-ink-400">{canWrite ? '' : ''}</td>
                </tr>
              );
            })}
          </Table>
        )}
        <p className="border-t border-ink-100 px-5 py-3 text-[11px] text-ink-400 dark:border-ink-800">Tip: record wastage and run stock adjustments so the average daily usage stays accurate. Ingredients without recipe links or recent consumption show “—”.</p>
      </Card>
    </div>
  );
}

/* -------------------------------- purchase -------------------------------- */
function PurchaseTab({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const pos = useQuery<PurchaseOrder[]>({ queryKey: ['inv-pos'], queryFn: () => api('/api/inventory/purchase-orders') });

  const receive = async (po: PurchaseOrder) => {
    setReceivingId(po.id);
    try {
      await api(`/api/inventory/purchase-orders/${po.id}/receive`, { method: 'POST', body: {} });
      toast('Purchase order received', `${po.poNo} — stock has been updated for all remaining items.`);
      await pos.refetch();
      onChanged();
    } catch (error) { toast('Could not receive purchase order', errMessage(error), 'error'); }
    finally { setReceivingId(null); }
  };

  if (pos.isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>;
  if (pos.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load purchase orders" description={errMessage(pos.error)} action={<Button onClick={() => void pos.refetch()}>Retry</Button>} /></Card>;

  const all = pos.data ?? [];
  const openOrders = all.filter((p) => p.status === 'draft' || p.status === 'partial');
  const rows = statusFilter === 'all' ? all : all.filter((p) => p.status === statusFilter);
  const openValue = openOrders.reduce((sum, p) => sum + p.total, 0);
  const receivedCount = all.filter((p) => p.status === 'received').length;
  const statusTone: Record<string, 'neutral' | 'warning' | 'success' | 'danger' | 'info'> = { draft: 'neutral', partial: 'warning', received: 'success', cancelled: 'danger' };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Open purchase orders" value={openOrders.length} delta={`${money(openValue)} committed value`} icon={<ShoppingCart className="h-5 w-5" />} tone="ember" />
        <StatCard label="Received orders" value={receivedCount} delta="Stock added to inventory" icon={<PackagePlus className="h-5 w-5" />} tone="mint" />
        <StatCard label="Total orders" value={all.length} delta="Across all outlets" icon={<ClipboardList className="h-5 w-5" />} tone="sky" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-base font-extrabold">Purchase orders</p>
            <p className="text-xs text-ink-400">Raise orders with suppliers and receive them into the active outlet's stock.</p>
          </div>
          <div className="flex items-center gap-2">
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-36">
              <option value="all">All statuses</option><option value="draft">Draft</option><option value="partial">Partial</option><option value="received">Received</option>
            </Select>
            <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', pos.isFetching && 'animate-spin')} />} onClick={() => void pos.refetch()}>Refresh</Button>
            {canWrite && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New purchase order</Button>}
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="p-5"><EmptyState icon={<ShoppingCart className="h-5 w-5" />} title={statusFilter === 'all' ? 'No purchase orders yet' : 'No orders with this status'} description={statusFilter === 'all' ? 'Create a purchase order to replenish ingredients from a supplier. Receiving it adds stock to your outlet.' : 'Try another status filter.'} action={canWrite && statusFilter === 'all' ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New purchase order</Button> : undefined} /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead>
                <tr className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-400 dark:border-ink-800">
                  <th className="w-8 px-3 py-3" /><th className="px-3 py-3 font-semibold">PO number</th><th className="px-3 py-3 font-semibold">Supplier</th>
                  <th className="px-3 py-3 font-semibold">Outlet</th><th className="px-3 py-3 font-semibold">Expected</th><th className="px-3 py-3 font-semibold">Items</th>
                  <th className="px-3 py-3 font-semibold">Total</th><th className="px-3 py-3 font-semibold">Status</th><th className="px-3 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                {rows.map((po) => {
                  const isOpen = expanded === po.id;
                  const remaining = po.items.some((it) => it.receivedQuantity < it.quantity);
                  return (
                    <Fragment key={po.id}>
                      <tr>
                        <td className="px-3 py-3">
                          <button onClick={() => setExpanded(isOpen ? null : po.id)} className="grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-ink-100 dark:hover:bg-ink-800" aria-label="Toggle details">
                            {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </button>
                        </td>
                        <td className="px-3 py-3"><p className="font-mono text-xs font-bold">{po.poNo}</p><p className="text-[10px] text-ink-400">{relativeTime(po.createdAt)}</p></td>
                        <td className="px-3 py-3 text-sm font-bold">{po.supplierName}</td>
                        <td className="px-3 py-3 text-xs text-ink-500">{po.branchName}</td>
                        <td className="px-3 py-3 text-xs text-ink-500">{po.expectedAt ? String(po.expectedAt).slice(0, 10) : <span className="text-ink-400">—</span>}</td>
                        <td className="tabular px-3 py-3 text-sm">{po.items.length}</td>
                        <td className="tabular px-3 py-3 text-sm font-extrabold">{money(po.total)}</td>
                        <td className="px-3 py-3"><Badge tone={statusTone[po.status] ?? 'neutral'}>{po.status}</Badge></td>
                        <td className="px-3 py-3 text-right">
                          {canWrite && (po.status === 'draft' || po.status === 'partial') && (
                            <Button size="sm" variant="outline" loading={receivingId === po.id} disabled={!remaining} icon={<PackagePlus className="h-3.5 w-3.5" />} onClick={() => void receive(po)}>{po.status === 'partial' ? 'Receive rest' : 'Receive all'}</Button>
                          )}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-ink-50/60 dark:bg-ink-950/40">
                          <td />
                          <td colSpan={8} className="px-3 py-3">
                            <table className="w-full text-left text-xs">
                              <thead><tr className="text-[10px] uppercase tracking-wide text-ink-400"><th className="py-1.5 pr-3 font-semibold">Ingredient</th><th className="py-1.5 pr-3 font-semibold">Ordered</th><th className="py-1.5 pr-3 font-semibold">Received</th><th className="py-1.5 pr-3 font-semibold">Remaining</th><th className="py-1.5 pr-3 font-semibold">Unit price</th><th className="py-1.5 font-semibold">Line total</th></tr></thead>
                              <tbody>
                                {po.items.map((it) => (
                                  <tr key={it.id} className="border-t border-ink-200/60 dark:border-ink-800">
                                    <td className="py-1.5 pr-3 font-bold">{it.ingredientName}</td>
                                    <td className="tabular py-1.5 pr-3">{qty(it.quantity)} {it.unit}</td>
                                    <td className="tabular py-1.5 pr-3">{qty(it.receivedQuantity)} {it.unit}</td>
                                    <td className={cx('tabular py-1.5 pr-3 font-bold', it.receivedQuantity < it.quantity ? 'text-amber-600' : 'text-mint-600')}>{qty(Math.max(0, it.quantity - it.receivedQuantity))} {it.unit}</td>
                                    <td className="tabular py-1.5 pr-3">{money(it.unitPrice)}</td>
                                    <td className="tabular py-1.5 font-bold">{money(it.lineTotal)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            <p className="mt-2 text-[10px] text-ink-400">Created by {po.createdByName ?? 'system'} · {dateTime(po.createdAt)}</p>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {createOpen && <PoModal onClose={() => setCreateOpen(false)} onSaved={async (poNo) => { setCreateOpen(false); toast('Purchase order created', `${poNo} is ready to be sent to the supplier.`); await pos.refetch(); }} />}
    </div>
  );
}

function PoModal({ onClose, onSaved }: { onClose: () => void; onSaved: (poNo: string) => void }) {
  const { toast } = useToast();
  const suppliers = useQuery<Supplier[]>({ queryKey: ['inv-suppliers'], queryFn: () => api('/api/inventory/suppliers') });
  const ingredients = useQuery<Ingredient[]>({ queryKey: ['inv-ingredients'], queryFn: () => api('/api/inventory/ingredients') });
  const [supplierId, setSupplierId] = useState('');
  const [expectedAt, setExpectedAt] = useState('');
  const [lines, setLines] = useState<{ ingredientId: string; quantity: string; unitPrice: string }[]>([{ ingredientId: '', quantity: '', unitPrice: '' }]);
  const [saving, setSaving] = useState(false);
  const activeSuppliers = (suppliers.data ?? []).filter((s) => s.active);
  const activeIngredients = ingredients.data ?? [];

  useEffect(() => { if (!supplierId && activeSuppliers.length) setSupplierId(activeSuppliers[0]!.id); }, [activeSuppliers, supplierId]);

  const setLine = (index: number, patch: Partial<{ ingredientId: string; quantity: string; unitPrice: string }>) => {
    setLines((ls) => ls.map((l, i) => {
      if (i !== index) return l;
      const next = { ...l, ...patch };
      if (patch.ingredientId && !l.unitPrice) {
        const ing = activeIngredients.find((x) => x.id === patch.ingredientId);
        if (ing && ing.costPerUnit > 0) next.unitPrice = toMajor(ing.costPerUnit);
      }
      return next;
    }));
  };
  const total = lines.reduce((sum, l) => sum + Math.round((Number(l.quantity) || 0) * toMinor(l.unitPrice || 0)), 0);

  const save = async () => {
    if (!supplierId) { toast('Choose a supplier', 'Select who you are ordering from.', 'error'); return; }
    const parsed = lines.filter((l) => l.ingredientId).map((l) => ({ ingredientId: l.ingredientId, quantity: Number(l.quantity), unitPrice: toMinor(l.unitPrice) }));
    if (!parsed.length) { toast('Add at least one item', 'Pick an ingredient and enter the quantity being ordered.', 'error'); return; }
    if (parsed.some((p) => !Number.isFinite(p.quantity) || p.quantity <= 0)) { toast('Invalid quantity', 'Every line needs a quantity greater than zero.', 'error'); return; }
    if (parsed.some((p) => !Number.isFinite(p.unitPrice) || p.unitPrice < 0)) { toast('Invalid unit price', 'Unit price cannot be negative.', 'error'); return; }
    const seen = new Set<string>();
    for (const p of parsed) { if (seen.has(p.ingredientId)) { toast('Duplicate ingredient', 'Combine lines that use the same ingredient.', 'error'); return; } seen.add(p.ingredientId); }
    setSaving(true);
    try {
      const created = await api<PurchaseOrder>('/api/inventory/purchase-orders', { method: 'POST', body: { supplierId, expectedAt: expectedAt || null, items: parsed } });
      onSaved(created.poNo);
    } catch (error) { toast('Could not create purchase order', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="New purchase order" size="lg"
      footer={<div className="flex items-center justify-between gap-2"><p className="text-sm font-extrabold">Total <span className="ml-1 text-ember-600">{money(total)}</span></p><div className="flex gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<ShoppingCart className="h-4 w-4" />} onClick={() => void save()}>Create purchase order</Button></div></div>}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Supplier" hint={suppliers.isPending ? 'Loading suppliers…' : activeSuppliers.length === 0 ? 'Add an active supplier first.' : undefined}>
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Select supplier…</option>
              {activeSuppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Expected delivery (optional)"><Input type="date" value={expectedAt} onChange={(e) => setExpectedAt(e.target.value)} /></Field>
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between"><p className="label mb-0">Order items</p><Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setLines((ls) => [...ls, { ingredientId: '', quantity: '', unitPrice: '' }])}>Add line</Button></div>
          <div className="space-y-2">
            {lines.map((line, i) => (
              <div key={i} className="grid grid-cols-12 items-center gap-2">
                <div className="col-span-5">
                  <Select value={line.ingredientId} onChange={(e) => setLine(i, { ingredientId: e.target.value })} aria-label="Ingredient">
                    <option value="">Ingredient…</option>
                    {activeIngredients.map((ing) => <option key={ing.id} value={ing.id}>{ing.name} ({ing.unit})</option>)}
                  </Select>
                </div>
                <div className="col-span-3"><Input type="number" min={0} step="0.001" inputMode="decimal" value={line.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} placeholder="Qty" aria-label="Quantity" /></div>
                <div className="col-span-3"><Input type="number" min={0} step="0.01" inputMode="decimal" value={line.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} placeholder="₹ / unit" aria-label="Unit price" /></div>
                <div className="col-span-1 flex justify-end"><button type="button" onClick={() => setLines((ls) => ls.length === 1 ? ls : ls.filter((_, idx) => idx !== i))} disabled={lines.length === 1} className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30" aria-label="Remove line"><Trash2 className="h-4 w-4" /></button></div>
              </div>
            ))}
          </div>
        </div>
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Purchase orders are created as <strong>draft</strong> for the active outlet. Use “Receive” on the order to add the delivered quantities to stock — you can also receive partially and finish later.</p>
      </div>
    </Modal>
  );
}

/* --------------------------------- recipes -------------------------------- */
function RecipesTab({ canWrite, branchId }: { canWrite: boolean; branchId: string | null }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [modalItem, setModalItem] = useState<{ menuItemId: string; dishName: string } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const recipes = useQuery<Recipe[]>({ queryKey: ['inv-recipes'], queryFn: () => api('/api/inventory/recipes') });
  const menu = useQuery<MenuResponse>({ queryKey: ['inv-menu', branchId], queryFn: () => api('/api/restaurant/menu-items?includeUnavailable=true') });

  const grouped = useMemo(() => {
    const map = new Map<string, Recipe[]>();
    for (const r of recipes.data ?? []) {
      const arr = map.get(r.menuItemId) ?? [];
      arr.push(r);
      map.set(r.menuItemId, arr);
    }
    return map;
  }, [recipes.data]);

  const dishRows = useMemo(() => {
    const items = menu.data?.items ?? [];
    const term = search.trim().toLowerCase();
    return items
      .map((it) => {
        const entries = grouped.get(it.id) ?? [];
        const cost = entries.reduce((sum, e) => sum + e.costContribution, 0);
        return { item: it, entries, cost };
      })
      .filter((row) => !term || row.item.name.toLowerCase().includes(term))
      .sort((a, b) => b.entries.length - a.entries.length || a.item.name.localeCompare(b.item.name));
  }, [menu.data, grouped, search]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['inv-recipes'] });
    void queryClient.invalidateQueries({ queryKey: ['inv-ingredients'] });
  };

  const removeEntry = async (entry: Recipe) => {
    setDeletingId(entry.id);
    try {
      await api(`/api/inventory/recipes/${entry.id}`, { method: 'DELETE' });
      toast('Recipe updated', `${entry.ingredientName} removed from ${entry.menuItemName}.`);
      await queryClient.invalidateQueries({ queryKey: ['inv-recipes'] });
    } catch (error) { toast('Could not remove ingredient', errMessage(error), 'error'); }
    finally { setDeletingId(null); }
  };

  if (recipes.isPending || menu.isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (recipes.isError || menu.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load recipes" description={errMessage(recipes.error ?? menu.error)} action={<Button onClick={() => { void recipes.refetch(); void menu.refetch(); }}>Retry</Button>} /></Card>;

  const withRecipe = dishRows.filter((r) => r.entries.length > 0);
  const avgMargin = withRecipe.length ? Math.round(withRecipe.reduce((sum, r) => sum + (r.item.basePrice - r.cost), 0) / withRecipe.length) : 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Dishes with a recipe" value={withRecipe.length} delta={`of ${(menu.data?.items ?? []).length} menu items`} icon={<FlaskConical className="h-5 w-5" />} tone="ember" />
        <StatCard label="Recipe cost entries" value={(recipes.data ?? []).length} delta="Ingredient lines across all dishes" icon={<Layers className="h-5 w-5" />} tone="sky" />
        <StatCard label="Average gross margin" value={money(avgMargin)} delta="Per dish with a saved recipe" icon={<Utensils className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-base font-extrabold">Dish recipes</p>
            <p className="text-xs text-ink-400">Recipes link dishes to ingredients so stock is deducted on every order and true margins appear in menu intelligence.</p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search dishes…" className="pl-9" />
          </div>
        </div>

        {dishRows.length === 0 ? <div className="p-5"><EmptyState icon={<Utensils className="h-5 w-5" />} title="No menu items found" description="Add dishes in the Menu tab first, then map their ingredients here." /></div> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-400 dark:border-ink-800">
                  <th className="w-8 px-3 py-3" /><th className="px-3 py-3 font-semibold">Dish</th><th className="px-3 py-3 font-semibold">Selling price</th>
                  <th className="px-3 py-3 font-semibold">Recipe cost</th><th className="px-3 py-3 font-semibold">Gross margin</th><th className="px-3 py-3 font-semibold">Ingredients</th><th className="px-3 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                {dishRows.map(({ item, entries, cost }) => {
                  const isOpen = expanded === item.id;
                  const margin = item.basePrice - cost;
                  const marginPct = item.basePrice > 0 ? Math.round((margin / item.basePrice) * 1000) / 10 : 0;
                  return (
                    <Fragment key={item.id}>
                      <tr>
                        <td className="px-3 py-3">
                          {entries.length > 0 ? (
                            <button onClick={() => setExpanded(isOpen ? null : item.id)} className="grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-ink-100 dark:hover:bg-ink-800" aria-label="Toggle recipe">{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button>
                          ) : <span className="grid h-7 w-7 place-items-center text-ink-300"><Minus className="h-3.5 w-3.5" /></span>}
                        </td>
                        <td className="px-3 py-3"><p className="text-sm font-bold">{item.name}</p>{!item.available && <Badge tone="neutral">Unavailable</Badge>}</td>
                        <td className="tabular px-3 py-3 text-sm">{money(item.basePrice)}</td>
                        <td className="tabular px-3 py-3 text-sm font-bold">{entries.length > 0 ? money(cost) : <span className="text-ink-400">—</span>}</td>
                        <td className="px-3 py-3">{entries.length > 0 ? <span className={cx('tabular text-sm font-extrabold', marginPct >= 60 ? 'text-mint-600' : marginPct >= 40 ? 'text-ink-800 dark:text-ink-100' : 'text-rose-600')}>{money(margin)} <span className="text-xs font-semibold text-ink-400">· {marginPct}%</span></span> : <Badge tone="warning">No recipe</Badge>}</td>
                        <td className="tabular px-3 py-3 text-sm">{entries.length > 0 ? entries.length : <span className="text-ink-400">—</span>}</td>
                        <td className="px-3 py-3 text-right">{canWrite && <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setModalItem({ menuItemId: item.id, dishName: item.name })}>Add ingredient</Button>}</td>
                      </tr>
                      {isOpen && entries.length > 0 && (
                        <tr className="bg-ink-50/60 dark:bg-ink-950/40">
                          <td />
                          <td colSpan={6} className="px-3 py-3">
                            <table className="w-full text-left text-xs">
                              <thead><tr className="text-[10px] uppercase tracking-wide text-ink-400"><th className="py-1.5 pr-3 font-semibold">Ingredient</th><th className="py-1.5 pr-3 font-semibold">Quantity</th><th className="py-1.5 pr-3 font-semibold">Waste %</th><th className="py-1.5 pr-3 font-semibold">Cost / unit</th><th className="py-1.5 pr-3 font-semibold">Cost contribution</th><th className="py-1.5 text-right font-semibold" /></tr></thead>
                              <tbody>
                                {entries.map((e) => (
                                  <tr key={e.id} className="border-t border-ink-200/60 dark:border-ink-800">
                                    <td className="py-1.5 pr-3 font-bold">{e.ingredientName}</td>
                                    <td className="tabular py-1.5 pr-3">{qty(e.quantity)} {e.unit}</td>
                                    <td className="tabular py-1.5 pr-3">{e.wastePercent}%</td>
                                    <td className="tabular py-1.5 pr-3">{money(e.costPerUnit)}</td>
                                    <td className="tabular py-1.5 pr-3 font-bold">{money(e.costContribution)}</td>
                                    <td className="py-1.5 text-right">{canWrite && <button type="button" onClick={() => void removeEntry(e)} disabled={deletingId === e.id} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:hover:bg-rose-900/20"><Trash2 className="h-3 w-3" />Remove</button>}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {modalItem && <RecipeModal menuItemId={modalItem.menuItemId} name={modalItem.dishName} onClose={() => setModalItem(null)} onSaved={() => { setModalItem(null); invalidate(); toast('Recipe saved', 'Stock will now be deducted when this dish is ordered.'); }} />}
    </div>
  );
}

function RecipeModal({ menuItemId, name, onClose, onSaved }: { menuItemId: string; name: string; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const ingredients = useQuery<Ingredient[]>({ queryKey: ['inv-ingredients'], queryFn: () => api('/api/inventory/ingredients') });
  const [ingredientId, setIngredientId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [wastePercent, setWastePercent] = useState('0');
  const [costPerUnit, setCostPerUnit] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = (ingredients.data ?? []).find((i) => i.id === ingredientId);

  useEffect(() => {
    if (!selected) return;
    setUnit(selected.unit);
    if (!costPerUnit && selected.costPerUnit) setCostPerUnit(toMajor(selected.costPerUnit));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ingredientId]);

  const save = async () => {
    if (!ingredientId) { toast('Choose an ingredient', 'Select which ingredient goes into this dish.', 'error'); return; }
    const q = Number(quantity);
    if (!Number.isFinite(q) || q <= 0) { toast('Invalid quantity', 'Enter the quantity used per serving.', 'error'); return; }
    const waste = Number(wastePercent);
    if (!Number.isFinite(waste) || waste < 0 || waste > 100) { toast('Invalid waste %', 'Use a value between 0 and 100.', 'error'); return; }
    const body: Record<string, unknown> = { menuItemId, ingredientId, quantity: q, wastePercent: waste, ...(unit.trim() ? { unit: unit.trim() } : {}) };
    if (costPerUnit.trim() !== '') {
      const cpu = Number(costPerUnit);
      if (!Number.isFinite(cpu) || cpu < 0) { toast('Invalid cost per unit', 'Enter a cost of zero or more.', 'error'); return; }
      body.costPerUnit = toMinor(cpu);
    }
    setSaving(true);
    try {
      await api('/api/inventory/recipes', { method: 'POST', body });
      onSaved();
    } catch (error) { toast('Could not save recipe entry', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Add ingredient · ${name}`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>Save recipe entry</Button></div>}
    >
      <div className="space-y-4">
        <Field label="Ingredient">
          <Select value={ingredientId} onChange={(e) => { setIngredientId(e.target.value); setCostPerUnit(''); }}>
            <option value="">Select ingredient…</option>
            {(ingredients.data ?? []).filter((i) => i.active).map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Quantity per serving"><Input type="number" min={0} step="0.001" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. 0.15" /></Field>
          <Field label="Unit"><Input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder={selected?.unit ?? 'kg'} maxLength={20} /></Field>
          <Field label="Waste %" hint="Trimming / spillage"><Input type="number" min={0} max={100} step="0.1" value={wastePercent} onChange={(e) => setWastePercent(e.target.value)} /></Field>
        </div>
        <Field label="Ingredient cost per unit (₹, optional)" hint="Leave as-is to keep the current ingredient cost. Updating it here changes the cost used for all recipes.">
          <Input type="number" min={0} step="0.01" inputMode="decimal" value={costPerUnit} onChange={(e) => setCostPerUnit(e.target.value)} placeholder={selected ? toMajor(selected.costPerUnit) : '0.00'} />
        </Field>
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Saving the same ingredient again replaces its quantity in this dish. Cost contribution = quantity × (1 + waste%) × cost per unit.</p>
      </div>
    </Modal>
  );
}

/* ------------------------------- ingredients ------------------------------ */
function IngredientsTab({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState<{ mode: 'create' } | { mode: 'edit'; ingredient: Ingredient } | null>(null);
  const ingredients = useQuery<Ingredient[]>({ queryKey: ['inv-ingredients-with-inactive'], queryFn: () => api('/api/inventory/ingredients?includeInactive=true') });
  const suppliers = useQuery<Supplier[]>({ queryKey: ['inv-suppliers'], queryFn: () => api('/api/inventory/suppliers') });
  const [toggling, setToggling] = useState<string | null>(null);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = ingredients.data ?? [];
    return term ? all.filter((i) => i.name.toLowerCase().includes(term) || (i.category ?? '').toLowerCase().includes(term) || (i.supplierName ?? '').toLowerCase().includes(term)) : all;
  }, [ingredients.data, search]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['inv-ingredients-with-inactive'] });
    void queryClient.invalidateQueries({ queryKey: ['inv-ingredients'] });
    onChanged();
  };

  const toggleActive = async (ing: Ingredient) => {
    setToggling(ing.id);
    try {
      await api(`/api/inventory/ingredients/${ing.id}`, { method: 'PATCH', body: { active: !ing.active } });
      toast(ing.active ? 'Ingredient paused' : 'Ingredient reactivated', ing.name);
      refresh();
    } catch (error) { toast('Could not update ingredient', errMessage(error), 'error'); }
    finally { setToggling(null); }
  };

  return (
    <div className="space-y-4">
      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ingredients…" className="pl-9" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', ingredients.isFetching && 'animate-spin')} />} onClick={() => void ingredients.refetch()}>Refresh</Button>
            {canWrite && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ mode: 'create' })}>Add ingredient</Button>}
          </div>
        </div>
        {ingredients.isPending ? <div className="space-y-2 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          : ingredients.isError ? <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load ingredients" description={errMessage(ingredients.error)} action={<Button onClick={() => void ingredients.refetch()}>Retry</Button>} /></div>
            : rows.length === 0 ? <div className="p-5"><EmptyState icon={<Layers className="h-5 w-5" />} title={search ? 'No ingredients match your search' : 'No ingredients yet'} description={search ? 'Try a different name, category or supplier.' : 'Create your first ingredient to start tracking stock, recipes and purchasing.'} action={canWrite && !search ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ mode: 'create' })}>Add ingredient</Button> : undefined} /></div>
              : (
                <Table headers={['Ingredient', 'Category', 'Unit', 'Cost / unit', 'Supplier', 'Shelf life', 'Used in', 'Status', '']}>
                  {rows.map((ing) => (
                    <tr key={ing.id} className={ing.active ? undefined : 'opacity-60'}>
                      <td className="px-3 py-3 text-sm font-bold">{ing.name}</td>
                      <td className="px-3 py-3 text-xs text-ink-500">{ing.category ?? '—'}</td>
                      <td className="px-3 py-3 text-xs text-ink-500">{ing.unit}</td>
                      <td className="tabular px-3 py-3 text-sm font-bold">{money(ing.costPerUnit)}</td>
                      <td className="px-3 py-3 text-xs text-ink-500">{ing.supplierName ?? <span className="text-ink-400">—</span>}</td>
                      <td className="px-3 py-3 text-xs text-ink-500">{ing.shelfLifeDays ? `${ing.shelfLifeDays} days` : '—'}</td>
                      <td className="px-3 py-3 text-xs text-ink-500">{ing.recipeCount ? `${ing.recipeCount} recipe${ing.recipeCount === 1 ? '' : 's'}` : '—'}</td>
                      <td className="px-3 py-3"><Badge tone={ing.active ? 'success' : 'neutral'}>{ing.active ? 'Active' : 'Paused'}</Badge></td>
                      <td className="px-3 py-3 text-right">{canWrite && (
                        <div className="inline-flex gap-1">
                          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setModal({ mode: 'edit', ingredient: ing })}>Edit</Button>
                          <Button size="sm" variant="ghost" loading={toggling === ing.id} onClick={() => void toggleActive(ing)}>{ing.active ? 'Pause' : 'Activate'}</Button>
                        </div>
                      )}</td>
                    </tr>
                  ))}
                </Table>
              )}
      </Card>

      {modal && (
        <IngredientModal
          ingredient={modal.mode === 'edit' ? modal.ingredient : null}
          suppliers={suppliers.data ?? []}
          onClose={() => setModal(null)}
          onSaved={(name, created) => { setModal(null); refresh(); toast(created ? 'Ingredient created' : 'Ingredient updated', name); }}
        />
      )}
    </div>
  );
}

function IngredientModal({ ingredient, suppliers, onClose, onSaved }: { ingredient: Ingredient | null; suppliers: Supplier[]; onClose: () => void; onSaved: (name: string, created: boolean) => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    name: ingredient?.name ?? '', unit: ingredient?.unit ?? 'kg', category: ingredient?.category ?? '',
    costPerUnit: ingredient ? toMajor(ingredient.costPerUnit) : '', shelfLifeDays: ingredient?.shelfLifeDays != null ? String(ingredient.shelfLifeDays) : '',
    supplierId: ingredient?.supplierId ?? '', active: ingredient?.active ?? true,
  });
  const [saving, setSaving] = useState(false);
  const UNITS = ['kg', 'g', 'litre', 'ml', 'pcs', 'dozen', 'pack', 'box', 'bottle', 'portion'];

  const save = async () => {
    if (form.name.trim().length < 1) { toast('Name is required', 'Enter the ingredient name.', 'error'); return; }
    if (form.unit.trim().length < 1) { toast('Unit is required', 'e.g. kg, litre, pcs.', 'error'); return; }
    const cost = form.costPerUnit.trim() === '' ? 0 : Number(form.costPerUnit);
    if (!Number.isFinite(cost) || cost < 0) { toast('Invalid cost', 'Cost per unit must be zero or more.', 'error'); return; }
    const shelf = form.shelfLifeDays.trim() === '' ? null : Number(form.shelfLifeDays);
    if (shelf !== null && (!Number.isFinite(shelf) || shelf < 0 || shelf > 3650)) { toast('Invalid shelf life', 'Use a number of days between 0 and 3650.', 'error'); return; }
    const body = {
      name: form.name.trim(), unit: form.unit.trim(), category: form.category.trim() || null, costPerUnit: toMinor(cost),
      shelfLifeDays: shelf === null ? null : Math.round(shelf), supplierId: form.supplierId || null, active: form.active,
    };
    setSaving(true);
    try {
      if (ingredient) await api(`/api/inventory/ingredients/${ingredient.id}`, { method: 'PATCH', body });
      else await api('/api/inventory/ingredients', { method: 'POST', body });
      onSaved(body.name, !ingredient);
    } catch (error) { toast(ingredient ? 'Could not update ingredient' : 'Could not create ingredient', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={ingredient ? `Edit ${ingredient.name}` : 'Add ingredient'} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>{ingredient ? 'Save changes' : 'Create ingredient'}</Button></div>}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Paneer, Basmati rice" maxLength={120} autoFocus /></Field>
          <Field label="Category"><Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="e.g. Dairy, Grains, Produce" maxLength={80} /></Field>
          <Field label="Unit">
            <Input list="inv-unit-options" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="kg" maxLength={20} />
            <datalist id="inv-unit-options">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
          </Field>
          <Field label="Cost per unit (₹)" hint="Used for stock valuation and recipe costing."><Input type="number" min={0} step="0.01" inputMode="decimal" value={form.costPerUnit} onChange={(e) => setForm({ ...form, costPerUnit: e.target.value })} placeholder="0.00" /></Field>
          <Field label="Supplier">
            <Select value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
              <option value="">No default supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (paused)'}</option>)}
            </Select>
          </Field>
          <Field label="Shelf life (days)" hint="Optional — days the ingredient stays usable."><Input type="number" min={0} max={3650} value={form.shelfLifeDays} onChange={(e) => setForm({ ...form, shelfLifeDays: e.target.value })} placeholder="e.g. 7" /></Field>
        </div>
        {ingredient && <Toggle checked={form.active} onChange={(v) => setForm({ ...form, active: v })} label="Ingredient is active" description="Paused ingredients are hidden from stock lists, recipes and purchase ordering." />}
      </div>
    </Modal>
  );
}

/* -------------------------------- suppliers ------------------------------- */
function SuppliersTab({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [modal, setModal] = useState<{ mode: 'create' } | { mode: 'edit'; supplier: Supplier } | null>(null);
  const suppliers = useQuery<Supplier[]>({ queryKey: ['inv-suppliers'], queryFn: () => api('/api/inventory/suppliers') });

  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['inv-suppliers'] }); onChanged(); };

  const toggleActive = async (s: Supplier) => {
    try {
      await api(`/api/inventory/suppliers/${s.id}`, { method: 'PATCH', body: { active: !s.active } });
      toast(s.active ? 'Supplier paused' : 'Supplier reactivated', s.name);
      refresh();
    } catch (error) { toast('Could not update supplier', errMessage(error), 'error'); }
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div><p className="font-display text-base font-extrabold">Suppliers</p><p className="mt-1 text-xs text-ink-500">Keep contact and GST details for your vendors. Active suppliers can receive purchase orders.</p></div>
        {canWrite && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ mode: 'create' })}>Add supplier</Button>}
      </Card>

      {suppliers.isPending ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-44 w-full" />)}</div>
        : suppliers.isError ? <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load suppliers" description={errMessage(suppliers.error)} action={<Button onClick={() => void suppliers.refetch()}>Retry</Button>} /></Card>
          : (suppliers.data ?? []).length === 0 ? <Card><EmptyState icon={<Truck className="h-5 w-5" />} title="No suppliers yet" description="Add the vendors you buy ingredients from so you can raise purchase orders and track deliveries." action={canWrite ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ mode: 'create' })}>Add supplier</Button> : undefined} /></Card>
            : (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {(suppliers.data ?? []).map((s) => (
                  <Card key={s.id} className={s.active ? undefined : 'opacity-65'}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-3">
                        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><Truck className="h-5 w-5" /></span>
                        <div>
                          <p className="font-display text-base font-extrabold leading-tight">{s.name}</p>
                          {s.gstin ? <p className="mt-0.5 font-mono text-[11px] text-ink-400">{s.gstin}</p> : <p className="mt-0.5 text-[11px] text-ink-400">No GSTIN on file</p>}
                        </div>
                      </div>
                      <Badge tone={s.active ? 'success' : 'neutral'}>{s.active ? 'Active' : 'Paused'}</Badge>
                    </div>
                    <div className="mt-3 space-y-1.5 text-xs text-ink-500">
                      <p>{s.phone ?? <span className="text-ink-400">No phone</span>} · {s.email ?? 'no email'}</p>
                      <p className="flex gap-4 pt-1"><span><strong className="text-ink-800 dark:text-ink-100">{s.ingredientCount ?? 0}</strong> ingredients</span><span><strong className="text-ink-800 dark:text-ink-100">{s.purchaseOrderCount ?? 0}</strong> purchase orders</span></p>
                    </div>
                    {canWrite && (
                      <div className="mt-3 flex justify-end gap-1 border-t border-ink-100 pt-3 dark:border-ink-800">
                        <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setModal({ mode: 'edit', supplier: s })}>Edit</Button>
                        <Button size="sm" variant="ghost" onClick={() => void toggleActive(s)}>{s.active ? 'Pause' : 'Activate'}</Button>
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            )}

      {modal && (
        <SupplierModal
          supplier={modal.mode === 'edit' ? modal.supplier : null}
          onClose={() => setModal(null)}
          onSaved={(name, created) => { setModal(null); refresh(); toast(created ? 'Supplier added' : 'Supplier updated', name); }}
        />
      )}
    </div>
  );
}

function SupplierModal({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: (name: string, created: boolean) => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    name: supplier?.name ?? '', phone: supplier?.phone ?? '', email: supplier?.email ?? '', gstin: supplier?.gstin ?? '', active: supplier?.active ?? true,
  });
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (form.name.trim().length < 1) { toast('Name is required', 'Enter the supplier or company name.', 'error'); return; }
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) { toast('Invalid email', 'Enter a valid email address or leave it blank.', 'error'); return; }
    if (form.phone.trim() && form.phone.trim().length < 6) { toast('Invalid phone', 'Enter a valid phone number or leave it blank.', 'error'); return; }
    const body = {
      name: form.name.trim(), phone: form.phone.trim() || null, email: form.email.trim().toLowerCase() || null, gstin: form.gstin.trim().toUpperCase() || null, active: form.active,
    };
    setSaving(true);
    try {
      if (supplier) await api(`/api/inventory/suppliers/${supplier.id}`, { method: 'PATCH', body });
      else await api('/api/inventory/suppliers', { method: 'POST', body });
      onSaved(body.name, !supplier);
    } catch (error) { toast(supplier ? 'Could not update supplier' : 'Could not add supplier', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={supplier ? `Edit ${supplier.name}` : 'Add supplier'} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>{supplier ? 'Save changes' : 'Add supplier'}</Button></div>}
    >
      <div className="space-y-4">
        <Field label="Supplier / company name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. FreshFarm Produce" maxLength={160} autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+9122…" inputMode="tel" maxLength={20} /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="orders@supplier.com" maxLength={160} /></Field>
        </div>
        <Field label="GSTIN (optional)"><Input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} placeholder="27ABCDE1234F1Z5" maxLength={20} className="font-mono uppercase" /></Field>
        {supplier && <Toggle checked={form.active} onChange={(v) => setForm({ ...form, active: v })} label="Supplier is active" description="Paused suppliers can't be selected for new purchase orders." />}
      </div>
    </Modal>
  );
}

/* -------------------------------- movements ------------------------------- */
function MovementsTab({ branchId }: { branchId: string | null }) {
  const [type, setType] = useState('all');
  const [page, setPage] = useState(1);
  const limit = 25;
  const query = useQuery<MovementsResponse>({
    queryKey: ['inv-movements', branchId, type, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (type !== 'all') params.set('type', type);
      return api(`/api/inventory/stock-movements?${params.toString()}`);
    },
  });
  const totalPages = Math.max(1, Math.ceil((query.data?.total ?? 0) / limit));

  return (
    <Card className="p-0 sm:p-0">
      <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Stock ledger</p>
          <p className="text-xs text-ink-400">Every stock change for the active outlet — orders, purchases, wastage, transfers and manual adjustments.</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className="w-40">
            <option value="all">All movements</option>
            {Object.entries(MOVEMENT_META).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
          </Select>
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>
      </div>
      {query.isPending ? <div className="space-y-2 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        : query.isError ? <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load the stock ledger" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
          : (query.data?.items ?? []).length === 0 ? <div className="p-5"><EmptyState icon={<ClipboardList className="h-5 w-5" />} title="No stock movements yet" description="Stock changes from orders, purchase receipts, wastage, transfers and adjustments are recorded here." /></div>
            : (
              <>
                <Table headers={['When', 'Ingredient', 'Movement', 'Quantity', 'Reference', 'Note', 'By']}>
                  {(query.data?.items ?? []).map((m) => {
                    const meta = MOVEMENT_META[m.movementType] ?? { label: m.movementType, tone: 'neutral' as const };
                    return (
                      <tr key={m.id}>
                        <td className="whitespace-nowrap px-3 py-3 text-xs text-ink-500" title={dateTime(m.createdAt)}>{relativeTime(m.createdAt)}</td>
                        <td className="px-3 py-3 text-sm font-bold">{m.ingredientName}</td>
                        <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                        <td className={cx('tabular px-3 py-3 text-sm font-extrabold', m.quantity > 0 ? 'text-mint-600' : m.quantity < 0 ? 'text-rose-600' : 'text-ink-500')}>{m.quantity > 0 ? '+' : ''}{qty(m.quantity)} <span className="text-[11px] font-normal text-ink-400">{m.unit}</span></td>
                        <td className="px-3 py-3 text-xs capitalize text-ink-500">{m.referenceType ? m.referenceType.replace(/_/g, ' ') : '—'}</td>
                        <td className="max-w-[240px] px-3 py-3 text-xs text-ink-500">{m.note ?? <span className="text-ink-400">—</span>}</td>
                        <td className="px-3 py-3 text-xs text-ink-500">{m.actorName ?? <span className="text-ink-400">System</span>}</td>
                      </tr>
                    );
                  })}
                </Table>
                <div className="flex items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800">
                  <p>{query.data?.total ?? 0} movement{(query.data?.total ?? 0) === 1 ? '' : 's'} · page {page} of {totalPages}</p>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                    <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</Button>
                  </div>
                </div>
              </>
            )}
    </Card>
  );
}
