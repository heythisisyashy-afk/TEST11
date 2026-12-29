import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BadgeCheck, Cake, Check, ChevronLeft, ChevronRight, CircleAlert, CircleUser, Clock, Crown, Gift, Heart, History,
  Mail, Megaphone, MessageSquare, Pencil, Phone, Plus, RefreshCw, Search, Send, Sparkles, Star, Target, TrendingUp,
  UserPlus, Users, Wallet,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, Input, Modal, Select, Skeleton, StatCard, Table,
  Textarea, Toggle, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, initials, money, relativeTime, statusLabel } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ember';
type TabId = 'customers' | 'segments' | 'campaigns' | 'feedback';

interface CustomerStats { orders: number; totalSpend: number; avgOrderValue: number; lastOrderAt: string | null }
interface Customer {
  id: string; phone: string; name: string | null; email: string | null; dateOfBirth: string | null; anniversary: string | null;
  preferences: Record<string, unknown>; consent: Record<string, unknown>; loyaltyPoints: number; storeCredit: number;
  segment: string | null; segments: string[]; status: string; stats: CustomerStats; createdAt: string; updatedAt: string;
}
interface CustomersResponse { page: number; limit: number; total: number; customers: Customer[] }
interface CustomerOrder { id: string; orderNo: string; serviceType: string; status: string; paymentStatus: string; total: number; createdAt: string }
interface LoyaltyEntry { id: string; points: number; reason: string; referenceType: string | null; createdAt: string }
interface CustomerDetail extends Customer {
  recentOrders: CustomerOrder[];
  favoriteItems: { name: string; quantity: number; orders: number }[];
  loyaltyHistory: LoyaltyEntry[];
}
interface CustomerOrdersResponse {
  page: number; limit: number; total: number;
  orders: { id: string; orderNo: string; serviceType: string; source: string; status: string; paymentStatus: string; subtotal: number; discount: number; tax: number; total: number; createdAt: string; tableCode: string | null; itemCount: number }[];
}
interface LoyaltyCard {
  customer: Customer; memberCode: string; tier: string; nextTier: { name: string; minPoints: number } | null;
  lifetimePoints: number; pointsToNextTier: number; progressPercent: number;
  favoriteItem: { name: string; quantity: number } | null; restaurant: { name: string; logoUrl: string | null };
}
interface Segment { code: string; label: string; description: string; count: number; totalSpend: number; avgSpend: number }
interface SegmentsResponse { totalCustomers: number; segments: Segment[] }
interface Campaign {
  id: string; name: string; segment: { segment?: string; tags?: string[] } & Record<string, unknown>; channel: string;
  template: string; status: string; scheduledAt: string | null; createdByName: string | null; createdAt: string;
}
interface SendResult { campaignId: string; status: string; targeted: number; sent: number; failed: number; skipped: number; channel: string; note?: string }
interface FeedbackItem {
  id: string; rating: number; comment: string | null; orderId: string | null; orderNo: string | null; customerId: string | null;
  customerName: string | null; customerPhone: string | null; branchCode: string | null; createdAt: string;
}
interface FeedbackResponse {
  page: number; limit: number; total: number;
  summary: { averageRating: number; count: number; distribution: { stars: number; count: number; percent: number }[] };
  items: FeedbackItem[];
}

/* --------------------------------- helpers -------------------------------- */
/** 1 loyalty point = 10 paise (₹0.10) of store credit when redeemed. */
const POINT_VALUE_PAISE = 10;
const DIETARY_OPTIONS = ['Vegetarian', 'Vegan', 'Jain', 'Gluten-free', 'Nut allergy', 'Less spicy', 'No onion garlic'];
const MANUAL_SEGMENTS = ['all', 'new', 'regular', 'vip', 'loyal', 'high_spender', 'inactive', 'birthday_month', 'anniversary_month'];
const CHANNELS: { id: 'whatsapp' | 'email' | 'sms' | 'in_app'; label: string }[] = [
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'email', label: 'Email' },
  { id: 'sms', label: 'SMS' },
  { id: 'in_app', label: 'In-app' },
];

const SEGMENT_META: Record<string, { label: string; tone: BadgeTone; icon: ReactNode; hint: string }> = {
  all: { label: 'All customers', tone: 'neutral', icon: <Users className="h-5 w-5" />, hint: 'Every active customer' },
  new: { label: 'New guests', tone: 'info', icon: <Sparkles className="h-5 w-5" />, hint: 'Joined in the last 30 days' },
  regular: { label: 'Regulars', tone: 'success', icon: <Heart className="h-5 w-5" />, hint: '3+ orders' },
  vip: { label: 'VIPs', tone: 'ember', icon: <Crown className="h-5 w-5" />, hint: '10+ orders or ₹5,000+ spend' },
  loyal: { label: 'Loyalty members', tone: 'warning', icon: <Gift className="h-5 w-5" />, hint: '200+ points' },
  high_spender: { label: 'High spenders', tone: 'info', icon: <TrendingUp className="h-5 w-5" />, hint: 'Avg order ₹1,000+' },
  inactive: { label: 'At risk', tone: 'danger', icon: <Clock className="h-5 w-5" />, hint: 'No order in 60 days' },
  birthday_month: { label: 'Birthday this month', tone: 'ember', icon: <Cake className="h-5 w-5" />, hint: 'Celebrate with an offer' },
  anniversary_month: { label: 'Anniversary', tone: 'ember', icon: <Heart className="h-5 w-5" />, hint: 'Anniversary this month' },
};

const CAMPAIGN_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  sent: { label: 'Sent', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};

function segMeta(code: string) {
  return SEGMENT_META[code] ?? { label: statusLabel(code), tone: 'neutral' as BadgeTone, icon: <Users className="h-4 w-4" />, hint: '' };
}
function channelLabel(channel: string): string {
  return CHANNELS.find((c) => c.id === channel)?.label ?? statusLabel(channel);
}
function tierMeta(points: number): { name: string; tone: BadgeTone } {
  if (points >= 2000) return { name: 'Platinum', tone: 'ember' };
  if (points >= 500) return { name: 'Gold', tone: 'warning' };
  return { name: 'Silver', tone: 'neutral' };
}
function errMessage(error: unknown, fallback = 'Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function segmentFromObject(seg: Campaign['segment'] | undefined): string {
  if (!seg) return 'all';
  if (typeof seg.segment === 'string' && seg.segment) return seg.segment;
  if (Array.isArray(seg.tags) && seg.tags[0]) return seg.tags[0];
  return 'all';
}
function waLink(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`;
}
function toDateInput(value: string | null | undefined): string {
  return value ? String(value).slice(0, 10) : '';
}
function prefsOf(customer: Customer | null | undefined): { dietary: string[]; favourite: string; notes: string } {
  const raw = (customer?.preferences ?? {}) as Record<string, unknown>;
  return {
    dietary: Array.isArray(raw.dietary) ? raw.dietary.map(String) : typeof raw.dietary === 'string' ? [raw.dietary] : [],
    favourite: typeof raw.favourite === 'string' ? raw.favourite : '',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
  };
}
function consentOf(customer: Customer | null | undefined): { marketing: boolean; whatsapp: boolean; email: boolean } {
  const raw = (customer?.consent ?? {}) as Record<string, unknown>;
  return { marketing: raw.marketing !== false, whatsapp: raw.whatsapp !== false, email: raw.email !== false };
}

/* ================================== page ================================== */
export default function CrmPage() {
  const { hasPerm } = useAuth();
  const canRead = hasPerm('crm.manage', 'pos.access', 'order.view', 'report.view');
  const canManage = hasPerm('crm.manage');
  const [tab, setTab] = useState<TabId>('customers');
  const [segment, setSegment] = useState('');

  if (!canRead) {
    return (
      <>
        <PageHeader title="Customers & CRM" subtitle="Guest profiles, loyalty, campaigns and feedback." />
        <Card><EmptyState icon={<Users className="h-5 w-5" />} title="CRM is restricted" description="Your role doesn't include customer access. Ask an owner or manager to grant it." /></Card>
      </>
    );
  }

  const tabs: { id: TabId; label: string; icon: ReactNode }[] = [
    { id: 'customers', label: 'Customers', icon: <Users className="h-4 w-4" /> },
    { id: 'segments', label: 'Segments', icon: <Target className="h-4 w-4" /> },
    { id: 'campaigns', label: 'Campaigns', icon: <Megaphone className="h-4 w-4" /> },
    { id: 'feedback', label: 'Feedback', icon: <MessageSquare className="h-4 w-4" /> },
  ];

  return (
    <>
      <PageHeader
        title="Customers & CRM"
        subtitle="Guest profiles, loyalty tiers, smart segments, marketing campaigns and feedback — all in one place."
        actions={!canManage ? <Badge tone="neutral">View only</Badge> : undefined}
      />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {tab === 'customers' && (
        <CustomersTab canManage={canManage} segment={segment} onSegmentChange={setSegment} onBrowseSegments={() => setTab('segments')} />
      )}
      {tab === 'segments' && <SegmentsTab onView={(code) => { setSegment(code === 'all' ? '' : code); setTab('customers'); }} />}
      {tab === 'campaigns' && <CampaignsTab canManage={canManage} />}
      {tab === 'feedback' && <FeedbackTab canManage={canManage} />}
    </>
  );
}

/* ------------------------------- customers tab ----------------------------- */
function CustomersTab({ canManage, segment, onSegmentChange, onBrowseSegments }: {
  canManage: boolean; segment: string; onSegmentChange: (value: string) => void; onBrowseSegments: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const limit = 15;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => { setPage(1); }, [debounced, segment]);

  const segments = useQuery<SegmentsResponse>({ queryKey: ['crm-segments'], queryFn: () => api('/api/crm/segments') });
  const query = useQuery<CustomersResponse>({
    queryKey: ['crm-customers', debounced, segment, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (debounced.trim()) params.set('q', debounced.trim());
      if (segment) params.set('segment', segment);
      return api(`/api/crm/customers?${params.toString()}`);
    },
  });

  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const segStat = (code: string) => segments.data?.segments.find((s) => s.code === code)?.count ?? 0;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['crm-customers'] });
    void queryClient.invalidateQueries({ queryKey: ['crm-segments'] });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total customers" value={segments.data?.totalCustomers ?? total} delta="Active guest profiles" icon={<Users className="h-5 w-5" />} tone="ember" />
        <StatCard label="Regulars" value={segStat('regular')} delta="3 or more orders" icon={<Heart className="h-5 w-5" />} tone="mint" />
        <StatCard label="VIP guests" value={segStat('vip')} delta="10+ orders or ₹5,000+ spend" icon={<Crown className="h-5 w-5" />} tone="sky" />
        <StatCard label="At risk" value={segStat('inactive')} delta="No order in the last 60 days" icon={<Clock className="h-5 w-5" />} tone="rose" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, phone or email…" className="pl-9" />
            </div>
            <Select value={segment} onChange={(e) => onSegmentChange(e.target.value)} className="w-44" aria-label="Filter by segment">
              <option value="">All segments</option>
              {MANUAL_SEGMENTS.filter((c) => c !== 'all').map((c) => <option key={c} value={c}>{segMeta(c).label}</option>)}
            </Select>
            {segment && <Button size="sm" variant="ghost" onClick={() => onSegmentChange('')}>Clear</Button>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" icon={<Target className="h-3.5 w-3.5" />} onClick={onBrowseSegments}>Browse segments</Button>
            <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
            {canManage && <Button size="sm" icon={<UserPlus className="h-4 w-4" />} onClick={() => setFormOpen(true)}>Add customer</Button>}
          </div>
        </div>

        {query.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : query.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load customers" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
        ) : (query.data?.customers ?? []).length === 0 ? (
          <div className="p-5">
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title={debounced.trim() || segment ? 'No customers match these filters' : 'No customers yet'}
              description={debounced.trim() || segment ? 'Try a different search or clear the segment filter.' : 'Add your first guest, or let customers join automatically when they place an order.'}
              action={canManage && !debounced.trim() && !segment ? <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setFormOpen(true)}>Add customer</Button> : undefined}
            />
          </div>
        ) : (
          <>
            <Table headers={['Customer', 'Segments', 'Loyalty', 'Total spend', 'Orders', 'Last order', 'Status', '']}>
              {(query.data?.customers ?? []).map((c) => {
                const tier = tierMeta(c.loyaltyPoints);
                return (
                  <tr key={c.id} onClick={() => setOpenId(c.id)} className="cursor-pointer transition hover:bg-ink-50 dark:hover:bg-ink-800/50">
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ember-100 text-xs font-extrabold text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{initials(c.name || 'Guest')}</span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold">{c.name || 'Unnamed guest'}</p>
                          <p className="truncate text-[11px] text-ink-400">{c.phone}{c.email ? ` · ${c.email}` : ''}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        {c.segments.length === 0 ? <span className="text-xs text-ink-400">—</span> : c.segments.slice(0, 2).map((s) => <Badge key={s} tone={segMeta(s).tone}>{segMeta(s).label}</Badge>)}
                        {c.segments.length > 2 && <Badge tone="neutral">+{c.segments.length - 2}</Badge>}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <p className="tabular text-sm font-extrabold">{c.loyaltyPoints.toLocaleString()} <span className="text-[11px] font-medium text-ink-400">pts</span></p>
                      <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-400"><span className={cx('inline-block h-1.5 w-1.5 rounded-full', tier.name === 'Platinum' ? 'bg-ember-500' : tier.name === 'Gold' ? 'bg-amber-400' : 'bg-ink-300')} />{tier.name} · {money(c.storeCredit)} credit</p>
                    </td>
                    <td className="tabular px-3 py-3 text-sm font-bold">{money(c.stats.totalSpend)}</td>
                    <td className="tabular px-3 py-3 text-sm">{c.stats.orders}</td>
                    <td className="px-3 py-3 text-xs text-ink-500" title={c.stats.lastOrderAt ? dateTime(c.stats.lastOrderAt) : undefined}>{c.stats.lastOrderAt ? relativeTime(c.stats.lastOrderAt) : <span className="text-ink-400">Never</span>}</td>
                    <td className="px-3 py-3"><Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{statusLabel(c.status)}</Badge></td>
                    <td className="px-3 py-3 text-right"><ChevronRight className="ml-auto h-4 w-4 text-ink-300" /></td>
                  </tr>
                );
              })}
            </Table>
            <div className="flex flex-col items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800 sm:flex-row">
              <p>{total} customer{total === 1 ? '' : 's'}{segment ? ` in “${segMeta(segment).label}”` : ''} · page {page} of {totalPages}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" icon={<ChevronLeft className="h-3.5 w-3.5" />} disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next<ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {openId && <CustomerDrawer id={openId} canManage={canManage} onClose={() => setOpenId(null)} />}

      {formOpen && (
        <CustomerFormModal
          customer={null}
          onClose={() => setFormOpen(false)}
          onSaved={(name, phone) => { setFormOpen(false); refresh(); toast('Customer added', `${name || phone} is now in your guest list.`); }}
        />
      )}
    </div>
  );
}

/* ------------------------------ customer drawer ---------------------------- */
function CustomerDrawer({ id, canManage, onClose }: { id: string; canManage: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [loyaltyMode, setLoyaltyMode] = useState<'adjust' | 'redeem' | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const detail = useQuery<CustomerDetail>({ queryKey: ['crm-customer', id], queryFn: () => api(`/api/crm/customers/${id}`) });
  const card = useQuery<LoyaltyCard>({ queryKey: ['crm-card', id], queryFn: () => api(`/api/crm/customers/${id}/card`) });
  const allOrders = useQuery<CustomerOrdersResponse>({
    queryKey: ['crm-customer-orders', id],
    enabled: showAllOrders,
    queryFn: () => api(`/api/crm/customers/${id}/orders?page=1&limit=30`),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['crm-customer', id] });
    void queryClient.invalidateQueries({ queryKey: ['crm-card', id] });
    void queryClient.invalidateQueries({ queryKey: ['crm-customer-orders', id] });
    void queryClient.invalidateQueries({ queryKey: ['crm-customers'] });
    void queryClient.invalidateQueries({ queryKey: ['crm-segments'] });
  };

  const c = detail.data;

  return (
    <Drawer
      open
      onClose={onClose}
      title={c ? (c.name || 'Guest profile') : 'Guest profile'}
      footer={c && canManage ? (
        <div className="grid grid-cols-3 gap-2">
          <Button size="sm" variant="outline" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditOpen(true)}>Edit</Button>
          <Button size="sm" variant="outline" icon={<Gift className="h-3.5 w-3.5" />} onClick={() => setLoyaltyMode('redeem')}>Redeem</Button>
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setLoyaltyMode('adjust')}>Points</Button>
        </div>
      ) : undefined}
    >
      {detail.isPending ? (
        <div className="space-y-3"><Skeleton className="h-40 w-full" /><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>
      ) : detail.isError || !c ? (
        <EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load this customer" description={errMessage(detail.error)} action={<Button onClick={() => void detail.refetch()}>Retry</Button>} />
      ) : (
        <div className="space-y-5">
          {/* identity */}
          <div className="flex items-start gap-3">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-ember-100 font-display text-lg font-black text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{initials(c.name || 'Guest')}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-lg font-extrabold">{c.name || 'Unnamed guest'}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500">
                <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" />{c.phone}</span>
                {c.email && <span className="inline-flex items-center gap-1 truncate"><Mail className="h-3.5 w-3.5" /><span className="truncate">{c.email}</span></span>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                <Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{statusLabel(c.status)}</Badge>
                {c.segments.map((s) => <Badge key={s} tone={segMeta(s).tone}>{segMeta(s).label}</Badge>)}
              </div>
            </div>
          </div>

          {/* loyalty card */}
          {card.data ? <LoyaltyCardPreview card={card.data} /> : card.isPending ? <Skeleton className="h-44 w-full" /> : null}

          {/* stats */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Orders</p><p className="tabular mt-1 font-display text-xl font-extrabold">{c.stats.orders}</p></div>
            <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Total spend</p><p className="tabular mt-1 font-display text-xl font-extrabold">{money(c.stats.totalSpend)}</p></div>
            <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Avg order value</p><p className="tabular mt-1 font-display text-xl font-extrabold">{money(c.stats.avgOrderValue)}</p></div>
            <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Store credit</p><p className="tabular mt-1 font-display text-xl font-extrabold text-ember-600">{money(c.storeCredit)}</p></div>
          </div>

          {/* contact / important dates */}
          <div className="rounded-2xl border border-ink-100 p-4 text-sm dark:border-ink-800">
            <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><BadgeCheck className="h-4 w-4" />Guest details</p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              <div><dt className="text-ink-400">Birthday</dt><dd className="mt-0.5 font-semibold">{c.dateOfBirth ? dateTime(c.dateOfBirth) : '—'}</dd></div>
              <div><dt className="text-ink-400">Anniversary</dt><dd className="mt-0.5 font-semibold">{c.anniversary ? dateTime(c.anniversary) : '—'}</dd></div>
              <div><dt className="text-ink-400">Last order</dt><dd className="mt-0.5 font-semibold">{c.stats.lastOrderAt ? dateTime(c.stats.lastOrderAt) : 'Never'}</dd></div>
              <div><dt className="text-ink-400">Customer since</dt><dd className="mt-0.5 font-semibold">{dateTime(c.createdAt)}</dd></div>
            </dl>
            {(prefsOf(c).dietary.length > 0 || prefsOf(c).favourite || prefsOf(c).notes) && (
              <div className="mt-3 space-y-2 border-t border-ink-100 pt-3 dark:border-ink-800">
                {prefsOf(c).dietary.length > 0 && <div className="flex flex-wrap gap-1">{prefsOf(c).dietary.map((d) => <Badge key={d} tone="info">{d}</Badge>)}</div>}
                {prefsOf(c).favourite && <p className="text-xs text-ink-500"><span className="font-semibold text-ink-700 dark:text-ink-200">Favourite:</span> {prefsOf(c).favourite}</p>}
                {prefsOf(c).notes && <p className="text-xs text-ink-500"><span className="font-semibold text-ink-700 dark:text-ink-200">Notes:</span> {prefsOf(c).notes}</p>}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800">
              <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1.5 rounded-lg bg-ink-100 px-2.5 py-1.5 text-[11px] font-bold text-ink-700 transition hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-200"><Phone className="h-3 w-3" />Call</a>
              <a href={waLink(c.phone)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-mint-100 px-2.5 py-1.5 text-[11px] font-bold text-mint-700 transition hover:bg-mint-200 dark:bg-mint-900/40 dark:text-mint-300"><MessageSquare className="h-3 w-3" />WhatsApp</a>
              <span className="ml-auto inline-flex items-center gap-1 self-center text-[10px] text-ink-400"><span className={cx('h-1.5 w-1.5 rounded-full', consentOf(c).marketing ? 'bg-mint-500' : 'bg-ink-300')} />Marketing {consentOf(c).marketing ? 'opted in' : 'opted out'}</span>
            </div>
          </div>

          {/* favourites */}
          <div>
            <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><Heart className="h-4 w-4" />Favourite items</p>
            {c.favoriteItems.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-ink-200 p-3 text-xs text-ink-400 dark:border-ink-700">No orders yet — favourites appear after a few visits.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {c.favoriteItems.map((f) => <span key={f.name} className="rounded-full bg-ember-50 px-3 py-1.5 text-xs font-semibold text-ember-700 dark:bg-ember-900/30 dark:text-ember-300">{f.name} <span className="opacity-60">×{f.quantity}</span></span>)}
              </div>
            )}
          </div>

          {/* recent orders */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><History className="h-4 w-4" />Orders</p>
              <button onClick={() => setShowAllOrders((v) => !v)} className="text-[11px] font-bold text-ember-600 hover:underline">{showAllOrders ? 'Show recent only' : 'Show all orders'}</button>
            </div>
            {showAllOrders ? (
              allOrders.isPending ? <Skeleton className="h-24 w-full" />
                : allOrders.isError ? <p className="text-xs text-rose-600">{errMessage(allOrders.error)}</p>
                  : (allOrders.data?.orders ?? []).length === 0 ? <p className="text-xs text-ink-400">No orders yet.</p>
                    : (
                      <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                        {(allOrders.data?.orders ?? []).map((o) => (
                          <li key={o.id} className="flex items-center justify-between gap-2 py-2">
                            <div className="min-w-0"><p className="truncate text-xs font-bold">{o.orderNo} <span className="font-normal text-ink-400">· {statusLabel(o.serviceType)} · {o.itemCount} item{o.itemCount === 1 ? '' : 's'}</span></p><p className="text-[11px] text-ink-400">{dateTime(o.createdAt)} · {statusLabel(o.status)} · {statusLabel(o.paymentStatus)}</p></div>
                            <span className="tabular shrink-0 text-xs font-extrabold">{money(o.total)}</span>
                          </li>
                        ))}
                      </ul>
                    )
            ) : c.recentOrders.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-ink-200 p-3 text-xs text-ink-400 dark:border-ink-700">No orders yet.</p>
            ) : (
              <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                {c.recentOrders.map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0"><p className="truncate text-xs font-bold">{o.orderNo} <span className="font-normal text-ink-400">· {statusLabel(o.serviceType)}</span></p><p className="text-[11px] text-ink-400">{dateTime(o.createdAt)} · {statusLabel(o.status)} · {statusLabel(o.paymentStatus)}</p></div>
                    <span className="tabular shrink-0 text-xs font-extrabold">{money(o.total)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* loyalty history */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><History className="h-4 w-4" />Loyalty history</p>
              {c.loyaltyHistory.length > 5 && <button onClick={() => setShowHistory((v) => !v)} className="text-[11px] font-bold text-ember-600 hover:underline">{showHistory ? 'Show less' : `Show all ${c.loyaltyHistory.length}`}</button>}
            </div>
            {c.loyaltyHistory.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-ink-200 p-3 text-xs text-ink-400 dark:border-ink-700">No loyalty activity yet. Points are earned automatically on every paid order.</p>
            ) : (
              <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                {(showHistory ? c.loyaltyHistory : c.loyaltyHistory.slice(0, 5)).map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0"><p className="truncate text-xs font-semibold">{l.reason}</p><p className="text-[11px] text-ink-400">{dateTime(l.createdAt)}{l.referenceType ? ` · ${statusLabel(l.referenceType)}` : ''}</p></div>
                    <span className={cx('tabular shrink-0 text-xs font-extrabold', l.points > 0 ? 'text-mint-600' : 'text-rose-600')}>{l.points > 0 ? '+' : ''}{l.points.toLocaleString()} pts</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <p className="text-center text-[10px] text-ink-400">1 loyalty point = ₹0.10 store credit when redeemed.</p>
        </div>
      )}

      {c && loyaltyMode && (
        <LoyaltyModal
          customer={c}
          mode={loyaltyMode}
          onClose={() => setLoyaltyMode(null)}
          onDone={(message) => { setLoyaltyMode(null); refresh(); toast(loyaltyMode === 'redeem' ? 'Points redeemed' : 'Loyalty updated', message); }}
        />
      )}
      {c && editOpen && (
        <CustomerFormModal
          customer={c}
          onClose={() => setEditOpen(false)}
          onSaved={(name, phone) => { setEditOpen(false); refresh(); toast('Customer updated', `${name || phone} saved.`); }}
        />
      )}
    </Drawer>
  );
}

function LoyaltyCardPreview({ card }: { card: LoyaltyCard }) {
  const tierTone = card.tier === 'Platinum' ? 'bg-ember-500/20 text-ember-100 border-ember-300/40' : card.tier === 'Gold' ? 'bg-amber-400/20 text-amber-100 border-amber-300/40' : 'bg-white/15 text-white border-white/25';
  return (
    <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-ink-900 via-ink-800 to-ember-900 p-5 text-white shadow-soft">
      <div className="pointer-events-none absolute -right-10 -top-14 h-40 w-40 rounded-full bg-ember-500/30 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-16 -left-10 h-40 w-40 rounded-full bg-amber-400/20 blur-3xl" />
      <div className="relative">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[.2em] text-white/60">{card.restaurant.name || 'Loyalty card'}</p>
            <p className="mt-0.5 font-display text-base font-extrabold">Member rewards</p>
          </div>
          <span className={cx('inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider', tierTone)}><Crown className="h-3 w-3" />{card.tier}</span>
        </div>
        <p className="mt-5 font-mono text-sm font-bold tracking-[.18em] text-white/90">{card.memberCode}</p>
        <div className="mt-3 flex items-end justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-white/50">Available points</p>
            <p className="tabular font-display text-3xl font-black leading-none">{card.customer.loyaltyPoints.toLocaleString()}</p>
          </div>
          <div className="text-right">
            <p className="text-[10px] uppercase tracking-wider text-white/50">Store credit</p>
            <p className="tabular font-display text-lg font-extrabold leading-tight">{money(card.customer.storeCredit)}</p>
          </div>
        </div>
        <div className="mt-4">
          <div className="flex items-center justify-between text-[10px] font-semibold text-white/70">
            <span>Lifetime {card.lifetimePoints.toLocaleString()} pts</span>
            <span>{card.nextTier ? `${card.pointsToNextTier.toLocaleString()} pts to ${card.nextTier.name}` : 'Top tier unlocked'}</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/15">
            <div className="h-full rounded-full bg-gradient-to-r from-amber-300 to-ember-400 transition-all" style={{ width: `${Math.max(4, Math.min(100, card.progressPercent))}%` }} />
          </div>
        </div>
        {card.favoriteItem && (
          <p className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white/85"><Heart className="h-3 w-3" />Loves {card.favoriteItem.name}</p>
        )}
      </div>
    </div>
  );
}

function LoyaltyModal({ customer, mode, onClose, onDone }: { customer: Customer; mode: 'adjust' | 'redeem'; onClose: () => void; onDone: (message: string) => void }) {
  const { toast } = useToast();
  const [direction, setDirection] = useState<'add' | 'deduct'>('add');
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const parsed = Number(points);
  const validNumber = points.trim() !== '' && Number.isFinite(parsed) && Number.isInteger(parsed) && parsed > 0;

  const save = async () => {
    if (!validNumber) { toast('Invalid points', 'Enter a whole number of points greater than zero.', 'error'); return; }
    if (mode === 'adjust' && direction === 'deduct' && parsed > customer.loyaltyPoints) { toast('Not enough points', `This guest has ${customer.loyaltyPoints} points available.`, 'error'); return; }
    if (mode === 'adjust' && reason.trim().length < 2) { toast('Reason is required', 'e.g. Birthday bonus, Correction, Welcome gift.', 'error'); return; }
    setSaving(true);
    try {
      if (mode === 'adjust') {
        const result = await api<{ loyaltyPoints: number; value: number }>(`/api/crm/customers/${customer.id}/loyalty`, {
          method: 'POST', body: { points: direction === 'add' ? parsed : -parsed, reason: reason.trim() },
        });
        onDone(`${parsed} points ${direction === 'add' ? 'added' : 'deducted'} — balance is now ${result.loyaltyPoints.toLocaleString()} points.`);
      } else {
        const result = await api<{ storeCredit: number; loyaltyPoints: number; value: number }>(`/api/crm/customers/${customer.id}/redeem`, {
          method: 'POST', body: { points: parsed },
        });
        onDone(`${parsed} points redeemed for ${money(result.value)} store credit — new balance ${result.loyaltyPoints.toLocaleString()} points.`);
      }
    } catch (error) { toast(mode === 'adjust' ? 'Could not update loyalty points' : 'Could not redeem points', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={mode === 'adjust' ? 'Adjust loyalty points' : 'Redeem points for store credit'} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>{mode === 'adjust' ? 'Save points' : 'Redeem points'}</Button></div>}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
          <div><p className="text-xs font-bold">{customer.name || customer.phone}</p><p className="text-[11px] text-ink-400">{customer.loyaltyPoints.toLocaleString()} points · {money(customer.storeCredit)} store credit</p></div>
          <Badge tone="ember">{tierMeta(customer.loyaltyPoints).name}</Badge>
        </div>

        {mode === 'adjust' ? (
          <>
            <div>
              <p className="label">Adjustment</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setDirection('add')} className={cx('flex items-center gap-2 rounded-xl border p-3 text-left transition', direction === 'add' ? 'border-mint-500 bg-mint-50 dark:bg-mint-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                  <Plus className="h-4 w-4 text-mint-600" /><span><span className="block text-xs font-extrabold">Add points</span><span className="block text-[10px] text-ink-400">Bonus, promotion, correction</span></span>
                </button>
                <button type="button" onClick={() => setDirection('deduct')} className={cx('flex items-center gap-2 rounded-xl border p-3 text-left transition', direction === 'deduct' ? 'border-rose-500 bg-rose-50 dark:bg-rose-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                  <span className="grid h-4 w-4 place-items-center text-rose-600">−</span><span><span className="block text-xs font-extrabold">Deduct points</span><span className="block text-[10px] text-ink-400">Correction or clawback</span></span>
                </button>
              </div>
            </div>
            <Field label="Points" hint={direction === 'deduct' ? `Maximum ${customer.loyaltyPoints.toLocaleString()} points can be deducted.` : 'Whole numbers only.'}>
              <Input type="number" min={1} step={1} inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value)} placeholder="e.g. 50" autoFocus />
            </Field>
            <Field label="Reason" hint="Shown to the guest in their loyalty history.">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Birthday bonus, Order correction" maxLength={200} />
            </Field>
          </>
        ) : (
          <>
            <Field label="Points to redeem" hint={`1 point = ₹0.10 store credit. This guest has ${customer.loyaltyPoints.toLocaleString()} points.`}>
              <Input type="number" min={1} max={customer.loyaltyPoints} step={1} inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value)} placeholder="e.g. 100" autoFocus />
            </Field>
            <div className="flex items-center justify-between rounded-2xl bg-ember-50 p-3 text-sm dark:bg-ember-900/20">
              <span className="font-semibold text-ember-800 dark:text-ember-200">Store credit added</span>
              <span className="tabular font-display text-xl font-extrabold text-ember-700 dark:text-ember-300">{money(validNumber ? parsed * POINT_VALUE_PAISE : 0)}</span>
            </div>
            <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Redeeming moves points into store credit, which can be applied to a future bill. The redemption is recorded in the guest's loyalty history.</p>
          </>
        )}
      </div>
    </Modal>
  );
}

function CustomerFormModal({ customer, onClose, onSaved }: { customer: Customer | null; onClose: () => void; onSaved: (name: string, phone: string) => void }) {
  const { toast } = useToast();
  const initialPrefs = prefsOf(customer);
  const initialConsent = consentOf(customer);
  const [form, setForm] = useState({
    name: customer?.name ?? '', phone: customer?.phone ?? '', email: customer?.email ?? '',
    dateOfBirth: toDateInput(customer?.dateOfBirth), anniversary: toDateInput(customer?.anniversary),
    dietary: initialPrefs.dietary, favourite: initialPrefs.favourite, notes: initialPrefs.notes,
    marketing: initialConsent.marketing, whatsapp: initialConsent.whatsapp, emailOptIn: initialConsent.email,
    active: customer ? customer.status === 'active' : true,
  });
  const [saving, setSaving] = useState(false);
  const isEdit = Boolean(customer);

  const toggleDietary = (item: string) => setForm((f) => ({ ...f, dietary: f.dietary.includes(item) ? f.dietary.filter((d) => d !== item) : [...f.dietary, item] }));

  const save = async () => {
    const phone = form.phone.trim();
    if (phone.length < 8 || phone.length > 20) { toast('Invalid phone number', 'Enter a phone number between 8 and 20 characters.', 'error'); return; }
    const email = form.email.trim().toLowerCase();
    if (email && !/^\S+@\S+\.\S+$/.test(email)) { toast('Invalid email', 'Enter a valid email address or leave it blank.', 'error'); return; }
    const body = {
      phone,
      name: form.name.trim() || null,
      email: email || null,
      dateOfBirth: form.dateOfBirth || null,
      anniversary: form.anniversary || null,
      preferences: { dietary: form.dietary, favourite: form.favourite.trim(), notes: form.notes.trim() },
      consent: { marketing: form.marketing, whatsapp: form.whatsapp, email: form.emailOptIn },
      status: form.active ? 'active' : 'inactive',
    };
    setSaving(true);
    try {
      if (customer) await api(`/api/crm/customers/${customer.id}`, { method: 'PATCH', body });
      else await api('/api/crm/customers', { method: 'POST', body });
      onSaved(body.name ?? '', phone);
    } catch (error) { toast(isEdit ? 'Could not update customer' : 'Could not add customer', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={isEdit ? `Edit ${customer?.name || customer?.phone || 'customer'}` : 'Add customer'} size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>{isEdit ? 'Save changes' : 'Add customer'}</Button></div>}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Isha Sharma" maxLength={120} autoFocus /></Field>
          <Field label="Phone number" hint={isEdit ? 'Changing the phone updates the guest’s primary identifier.' : 'Used to recognise the guest on future orders.'}>
            <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+9198…" inputMode="tel" maxLength={20} />
          </Field>
          <Field label="Email (optional)"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="guest@email.com" maxLength={160} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Birthday"><Input type="date" value={form.dateOfBirth} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} /></Field>
            <Field label="Anniversary"><Input type="date" value={form.anniversary} onChange={(e) => setForm({ ...form, anniversary: e.target.value })} /></Field>
          </div>
        </div>

        <div>
          <p className="label">Dietary preferences & allergies</p>
          <div className="flex flex-wrap gap-1.5">
            {DIETARY_OPTIONS.map((d) => (
              <button key={d} type="button" onClick={() => toggleDietary(d)} className={cx('rounded-full border px-3 py-1.5 text-xs font-semibold transition', form.dietary.includes(d) ? 'border-ember-500 bg-ember-500 text-white' : 'border-ink-200 text-ink-500 hover:border-ember-300 dark:border-ink-700')}>{d}</button>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Favourite item"><Input value={form.favourite} onChange={(e) => setForm({ ...form, favourite: e.target.value })} placeholder="e.g. Butter chicken" maxLength={120} /></Field>
          <Field label="Notes for the team"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="e.g. Prefers window table" maxLength={300} /></Field>
        </div>

        <div className="space-y-3 rounded-2xl border border-ink-100 p-4 dark:border-ink-800">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-400">Communication consent</p>
          <Toggle checked={form.marketing} onChange={(v) => setForm({ ...form, marketing: v })} label="Marketing messages" description="Guest agrees to receive offers and campaign messages." />
          <Toggle checked={form.whatsapp} onChange={(v) => setForm({ ...form, whatsapp: v })} label="WhatsApp updates" description="Order updates and offers on WhatsApp." />
          <Toggle checked={form.emailOptIn} onChange={(v) => setForm({ ...form, emailOptIn: v })} label="Email" description="Order receipts and campaigns by email." />
          {isEdit && <Toggle checked={form.active} onChange={(v) => setForm({ ...form, active: v })} label="Customer is active" description="Inactive customers are excluded from segments and campaigns." />}
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------- segments tab ------------------------------ */
function SegmentsTab({ onView }: { onView: (code: string) => void }) {
  const query = useQuery<SegmentsResponse>({ queryKey: ['crm-segments'], queryFn: () => api('/api/crm/segments') });

  if (query.isPending) return <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-44 w-full" />)}</div>;
  if (query.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load segments" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  const data = query.data!;

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Smart segments</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">Segments update automatically from real order and loyalty activity — {data.totalCustomers} active customer{data.totalCustomers === 1 ? '' : 's'} in your database. Pick a segment to see who's in it or target it with a campaign.</p>
        </div>
        <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {data.segments.map((s) => {
          const meta = segMeta(s.code);
          const share = data.totalCustomers > 0 ? Math.round((s.count / data.totalCustomers) * 100) : 0;
          return (
            <Card key={s.code} className="flex flex-col">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300">{meta.icon}</span>
                  <div>
                    <p className="font-display text-base font-extrabold leading-tight">{s.label}</p>
                    <p className="mt-1 text-xs leading-relaxed text-ink-500">{s.description}</p>
                  </div>
                </div>
                <Badge tone={meta.tone}>{share}%</Badge>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-xl font-extrabold">{s.count}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Customers</p></div>
                <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-xl font-extrabold">{money(s.totalSpend)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Total spend</p></div>
                <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-xl font-extrabold">{money(s.avgSpend)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Avg spend</p></div>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                <div className={cx('h-full rounded-full', s.code === 'all' ? 'bg-ink-400' : 'bg-ember-500')} style={{ width: `${Math.max(3, share)}%` }} />
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-ink-100 pt-3 dark:border-ink-800">
                <span className="text-[11px] text-ink-400">{s.count === 0 ? 'No guests here yet' : `${s.count} guest${s.count === 1 ? '' : 's'}`}</span>
                <Button size="sm" variant={s.code === 'all' ? 'outline' : 'primary'} onClick={() => onView(s.code)}>View customers</Button>
              </div>
            </Card>
          );
        })}
      </div>

      <p className="text-center text-[11px] text-ink-400">Tip: create a campaign for “At risk”, “Birthday this month” or “Loyalty members” from the Campaigns tab to bring guests back.</p>
    </div>
  );
}

/* ------------------------------ campaigns tab ------------------------------ */
function CampaignsTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [sendTarget, setSendTarget] = useState<Campaign | null>(null);
  const [sending, setSending] = useState(false);
  const [lastResult, setLastResult] = useState<SendResult | null>(null);

  const query = useQuery<Campaign[]>({ queryKey: ['crm-campaigns'], queryFn: () => api('/api/crm/campaigns') });
  const segments = useQuery<SegmentsResponse>({ queryKey: ['crm-segments'], queryFn: () => api('/api/crm/segments') });

  const send = async () => {
    if (!sendTarget) return;
    setSending(true);
    try {
      const result = await api<SendResult>(`/api/crm/campaigns/${sendTarget.id}/send`, { method: 'POST', body: {} });
      setSendTarget(null);
      setLastResult(result);
      toast('Campaign sent', `${result.sent} delivered · ${result.targeted} targeted · ${result.skipped} skipped.`);
      await queryClient.invalidateQueries({ queryKey: ['crm-campaigns'] });
    } catch (error) { toast('Could not send campaign', errMessage(error), 'error'); }
    finally { setSending(false); }
  };

  const campaigns = query.data ?? [];
  const sentCount = campaigns.filter((c) => c.status === 'sent').length;
  const plannedCount = campaigns.filter((c) => c.status === 'draft' || c.status === 'scheduled').length;
  const segmentCount = (code: string) => segments.data?.segments.find((s) => s.code === code)?.count;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Campaigns sent" value={sentCount} delta="Delivered to targeted guests" icon={<Megaphone className="h-5 w-5" />} tone="mint" />
        <StatCard label="Draft & scheduled" value={plannedCount} delta="Waiting to go out" icon={<Clock className="h-5 w-5" />} tone="ember" />
        <StatCard label="Active customers" value={segments.data?.totalCustomers ?? 0} delta="Available audience" icon={<Users className="h-5 w-5" />} tone="sky" />
      </div>

      {lastResult && (
        <Card className="border-mint-200 bg-mint-50 dark:border-mint-900 dark:bg-mint-950/30">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 text-sm font-extrabold text-mint-800 dark:text-mint-300"><Check className="h-4 w-4" />Campaign sent via {channelLabel(lastResult.channel)}</p>
              <p className="mt-1 text-xs text-mint-700/80 dark:text-mint-300/80">{lastResult.sent} delivered · {lastResult.targeted} customers targeted · {lastResult.skipped} skipped (missing contact or opted out){lastResult.failed > 0 ? ` · ${lastResult.failed} failed` : ''}.</p>
              {lastResult.note && <p className="mt-1 text-[11px] text-ink-500">{lastResult.note}</p>}
            </div>
            <button onClick={() => setLastResult(null)} className="text-xs font-bold text-mint-700 hover:underline dark:text-mint-300">Dismiss</button>
          </div>
        </Card>
      )}

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-base font-extrabold">Marketing campaigns</p>
            <p className="text-xs text-ink-400">Send personalised messages to a segment using template variables like <code className="rounded bg-ink-100 px-1 py-0.5 text-[10px] dark:bg-ink-800">{'{{name}}'}</code>, <code className="rounded bg-ink-100 px-1 py-0.5 text-[10px] dark:bg-ink-800">{'{{points}}'}</code> and <code className="rounded bg-ink-100 px-1 py-0.5 text-[10px] dark:bg-ink-800">{'{{credit}}'}</code>.</p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
            {canManage && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New campaign</Button>}
          </div>
        </div>

        {query.isPending ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
          : query.isError ? <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load campaigns" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
            : campaigns.length === 0 ? (
              <div className="p-5"><EmptyState icon={<Megaphone className="h-5 w-5" />} title="No campaigns yet" description="Create a campaign to re-engage guests — like a birthday offer for this month's celebrants or a win-back message for at-risk regulars." action={canManage ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New campaign</Button> : undefined} /></div>
            ) : (
              <Table headers={['Campaign', 'Audience', 'Channel', 'Status', 'Schedule', 'Created', '']}>
                {campaigns.map((c) => {
                  const segCode = segmentFromObject(c.segment);
                  const meta = segMeta(segCode);
                  const status = CAMPAIGN_STATUS[c.status] ?? { label: statusLabel(c.status), tone: 'neutral' as BadgeTone };
                  const canSend = canManage && c.status !== 'sent' && c.status !== 'cancelled';
                  return (
                    <tr key={c.id}>
                      <td className="max-w-[300px] px-3 py-3">
                        <p className="truncate text-sm font-bold">{c.name}</p>
                        <p className="truncate text-[11px] text-ink-400" title={c.template}>{c.template}</p>
                      </td>
                      <td className="px-3 py-3"><Badge tone={meta.tone}>{segCode === 'all' ? 'All customers' : meta.label}</Badge></td>
                      <td className="px-3 py-3 text-xs font-semibold capitalize text-ink-600 dark:text-ink-300">{channelLabel(c.channel)}</td>
                      <td className="px-3 py-3"><Badge tone={status.tone}>{status.label}</Badge></td>
                      <td className="px-3 py-3 text-xs text-ink-500">{c.scheduledAt ? dateTime(c.scheduledAt) : <span className="text-ink-400">—</span>}</td>
                      <td className="px-3 py-3 text-xs text-ink-500"><p>{relativeTime(c.createdAt)}</p><p className="text-[10px] text-ink-400">{c.createdByName ? `by ${c.createdByName}` : ''}</p></td>
                      <td className="px-3 py-3 text-right">{canSend && <Button size="sm" icon={<Send className="h-3.5 w-3.5" />} onClick={() => setSendTarget(c)}>Send now</Button>}</td>
                    </tr>
                  );
                })}
              </Table>
            )}
      </Card>

      {createOpen && (
        <CampaignModal
          segments={segments.data?.segments ?? []}
          onClose={() => setCreateOpen(false)}
          onSaved={(name, scheduled) => { setCreateOpen(false); void queryClient.invalidateQueries({ queryKey: ['crm-campaigns'] }); toast('Campaign created', scheduled ? `“${name}” is scheduled and ready to send.` : `“${name}” is saved as a draft. Use “Send now” when ready.`); }}
        />
      )}

      {sendTarget && (
        <Modal
          open onClose={() => setSendTarget(null)} title="Send campaign now?" size="md"
          footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setSendTarget(null)}>Cancel</Button><Button loading={sending} icon={<Send className="h-4 w-4" />} onClick={() => void send()}>Send campaign</Button></div>}
        >
          <div className="space-y-3 text-sm">
            <p><span className="font-bold">{sendTarget.name}</span> will be sent via <span className="font-semibold">{channelLabel(sendTarget.channel)}</span> to customers in the <span className="font-semibold">{segMeta(segmentFromObject(sendTarget.segment)).label}</span> segment{segmentCount(segmentFromObject(sendTarget.segment)) !== undefined ? ` (~${segmentCount(segmentFromObject(sendTarget.segment))} guests)` : ''}.</p>
            <div className="rounded-2xl bg-ink-50 p-3 text-xs leading-relaxed text-ink-600 dark:bg-ink-950 dark:text-ink-300">
              <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-ink-400">Message preview</p>
              <p className="whitespace-pre-wrap">{sendTarget.template}</p>
            </div>
            {sendTarget.channel !== 'in_app' && <p className="rounded-2xl bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">WhatsApp, SMS and email need a connected provider in Settings → Integrations. Without one, those deliveries are recorded as failed in the delivery log, while in-app notifications still go through.</p>}
            <p className="text-xs text-ink-500">Guests who opted out of marketing, or are missing the required contact detail, are skipped automatically. A campaign can only be sent once.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}

function CampaignModal({ segments, onClose, onSaved }: { segments: Segment[]; onClose: () => void; onSaved: (name: string, scheduled: boolean) => void }) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [segment, setSegment] = useState('all');
  const [channel, setChannel] = useState<'whatsapp' | 'email' | 'sms' | 'in_app'>('whatsapp');
  const [template, setTemplate] = useState('Hi {{name}}, treat yourself at {{restaurant}}! You have {{points}} loyalty points and {{credit}} store credit waiting for you.');
  const [scheduledAt, setScheduledAt] = useState('');
  const [saving, setSaving] = useState(false);
  const count = segments.find((s) => s.code === segment)?.count;

  const save = async () => {
    if (name.trim().length < 2) { toast('Name is required', 'Give this campaign a clear internal name.', 'error'); return; }
    if (template.trim().length < 2) { toast('Message is required', 'Write the message your guests will receive.', 'error'); return; }
    let scheduledIso: string | null = null;
    if (scheduledAt) {
      const when = new Date(scheduledAt);
      if (Number.isNaN(when.getTime())) { toast('Invalid schedule', 'Pick a valid date and time.', 'error'); return; }
      scheduledIso = when.toISOString();
    }
    setSaving(true);
    try {
      await api('/api/crm/campaigns', { method: 'POST', body: { name: name.trim(), segment: { segment }, channel, template: template.trim(), scheduledAt: scheduledIso } });
      onSaved(name.trim(), Boolean(scheduledIso && new Date(scheduledIso) > new Date()));
    } catch (error) { toast('Could not create campaign', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="New campaign" size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Megaphone className="h-4 w-4" />} onClick={() => void save()}>Create campaign</Button></div>}
    >
      <div className="space-y-4">
        <Field label="Campaign name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Weekend win-back, Birthday wishes" maxLength={160} autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Audience" hint={count !== undefined ? `${count} customer${count === 1 ? '' : 's'} currently in this segment.` : 'Who should receive this campaign?'}>
            <Select value={segment} onChange={(e) => setSegment(e.target.value)}>
              {MANUAL_SEGMENTS.map((code) => <option key={code} value={code}>{code === 'all' ? 'All customers' : segMeta(code).label}</option>)}
            </Select>
          </Field>
          <Field label="Channel" hint={channel !== 'in_app' ? 'Needs a connected provider to actually deliver.' : 'Delivered instantly inside RestroOS.'}>
            <Select value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
              {CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Message" hint="Merge tags: {{name}}, {{restaurant}}, {{points}}, {{credit}} — replaced per guest when the campaign is sent.">
          <Textarea rows={5} value={template} onChange={(e) => setTemplate(e.target.value)} maxLength={2000} />
        </Field>
        <Field label="Schedule (optional)" hint="Leave blank to save as a draft and send manually later. Scheduling does not auto-send — use “Send now” when you're ready.">
          <Input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/* ------------------------------- feedback tab ------------------------------ */
function Stars({ value, size = 'h-4 w-4' }: { value: number; size?: string }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cx(size, n <= Math.round(value) ? 'fill-amber-400 text-amber-400' : 'text-ink-300 dark:text-ink-600')} />)}
    </span>
  );
}

function FeedbackTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast();
  const [rating, setRating] = useState('');
  const [page, setPage] = useState(1);
  const [logOpen, setLogOpen] = useState(false);
  const limit = 10;

  const query = useQuery<FeedbackResponse>({
    queryKey: ['crm-feedback', rating, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (rating) params.set('rating', rating);
      return api(`/api/crm/feedback?${params.toString()}`);
    },
  });
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  if (query.isPending) return <div className="grid gap-4 lg:grid-cols-5"><Skeleton className="h-72 w-full lg:col-span-2" /><Skeleton className="h-72 w-full lg:col-span-3" /></div>;
  if (query.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load feedback" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  const data = query.data!;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader title="Guest rating" subtitle={`Based on ${data.summary.count} rating${data.summary.count === 1 ? '' : 's'}`} action={canManage ? <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setLogOpen(true)}>Log feedback</Button> : undefined} />
          <div className="flex items-end gap-3">
            <p className="tabular font-display text-5xl font-black leading-none text-ink-900 dark:text-white">{data.summary.averageRating > 0 ? data.summary.averageRating.toFixed(1) : '—'}</p>
            <div className="pb-1"><Stars value={data.summary.averageRating} size="h-5 w-5" /><p className="mt-1 text-[11px] text-ink-400">out of 5.0</p></div>
          </div>
          <div className="mt-5 space-y-2">
            {data.summary.distribution.map((d) => (
              <div key={d.stars} className="flex items-center gap-2 text-xs">
                <span className="flex w-8 shrink-0 items-center gap-0.5 font-bold text-ink-500">{d.stars}<Star className="h-3 w-3 fill-amber-400 text-amber-400" /></span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className={cx('h-full rounded-full', d.stars >= 4 ? 'bg-mint-500' : d.stars === 3 ? 'bg-amber-400' : 'bg-rose-500')} style={{ width: `${d.percent}%` }} /></div>
                <span className="tabular w-14 shrink-0 text-right text-ink-400">{d.count} · {d.percent}%</span>
              </div>
            ))}
          </div>
          <p className="mt-4 rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Ratings of 3 or below automatically raise an in-app alert so a manager can follow up with the guest.</p>
        </Card>

        <Card className="p-0 sm:p-0 lg:col-span-3">
          <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-display text-base font-extrabold">Recent feedback</p>
              <p className="text-xs text-ink-400">{total} rating{total === 1 ? '' : 's'}{rating ? ` with ${rating} star${rating === '1' ? '' : 's'}` : ' across all ratings'}</p>
            </div>
            <div className="flex items-center gap-2">
              <Select value={rating} onChange={(e) => { setRating(e.target.value); setPage(1); }} className="w-36" aria-label="Filter by rating">
                <option value="">All ratings</option>
                {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} star{n === 1 ? '' : 's'}</option>)}
              </Select>
              <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
            </div>
          </div>

          {data.items.length === 0 ? (
            <div className="p-5"><EmptyState icon={<MessageSquare className="h-5 w-5" />} title={rating ? 'No feedback with this rating' : 'No feedback yet'} description={rating ? 'Try another star filter.' : 'Log feedback from a bill review, WhatsApp reply or comment card to start tracking guest sentiment.'} action={canManage && !rating ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setLogOpen(true)}>Log feedback</Button> : undefined} /></div>
          ) : (
            <>
              <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                {data.items.map((f) => (
                  <li key={f.id} className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Stars value={f.rating} />
                        <Badge tone={f.rating >= 4 ? 'success' : f.rating === 3 ? 'warning' : 'danger'}>{f.rating}/5</Badge>
                      </div>
                      <span className="text-[11px] text-ink-400">{relativeTime(f.createdAt)}</span>
                    </div>
                    {f.comment ? <p className="mt-2 text-sm leading-relaxed text-ink-700 dark:text-ink-200">“{f.comment}”</p> : <p className="mt-2 text-xs italic text-ink-400">No comment left.</p>}
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-500">
                      {f.customerName || f.customerPhone ? <span className="inline-flex items-center gap-1 font-semibold"><CircleUser className="h-3 w-3" />{f.customerName || 'Guest'}{f.customerPhone ? ` · ${f.customerPhone}` : ''}</span> : <span className="text-ink-400">Anonymous guest</span>}
                      {f.orderNo && <span className="font-mono">Order {f.orderNo}</span>}
                      {f.branchCode && <Badge tone="neutral">{f.branchCode}</Badge>}
                      <span className="ml-auto text-ink-400">{dateTime(f.createdAt)}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800">
                <p>Page {page} of {totalPages}</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                  <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</Button>
                </div>
              </div>
            </>
          )}
        </Card>
      </div>

      {logOpen && (
        <FeedbackModal onClose={() => setLogOpen(false)} onSaved={() => { setLogOpen(false); setRating(''); setPage(1); void query.refetch(); toast('Feedback recorded', 'Thanks — the rating has been added to your feedback log.'); }} />
      )}
    </div>
  );
}

function FeedbackModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [rating, setRating] = useState(5);
  const [phone, setPhone] = useState('');
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const trimmedPhone = phone.trim();
    if (trimmedPhone && trimmedPhone.length < 8) { toast('Invalid phone', 'Enter the guest’s full phone number or leave it blank.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/crm/feedback', { method: 'POST', body: { rating, comment: comment.trim() || null, ...(trimmedPhone ? { phone: trimmedPhone } : {}) } });
      onSaved();
    } catch (error) { toast('Could not record feedback', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="Log guest feedback" size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<Check className="h-4 w-4" />} onClick={() => void save()}>Save feedback</Button></div>}
    >
      <div className="space-y-4">
        <div>
          <p className="label">Rating</p>
          <div className="flex items-center gap-2">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} type="button" onClick={() => setRating(n)} aria-label={`${n} star${n === 1 ? '' : 's'}`} className="rounded-xl p-1 transition hover:scale-110">
                <Star className={cx('h-8 w-8', n <= rating ? 'fill-amber-400 text-amber-400' : 'text-ink-300 dark:text-ink-600')} />
              </button>
            ))}
            <span className="ml-2 text-sm font-bold text-ink-600 dark:text-ink-300">{rating}/5</span>
          </div>
          {rating <= 3 && <p className="mt-2 rounded-xl bg-rose-50 p-2.5 text-[11px] text-rose-700 dark:bg-rose-900/20 dark:text-rose-300">Low ratings alert managers instantly so the team can follow up.</p>}
        </div>
        <Field label="Guest phone (optional)" hint="Links the feedback to an existing customer profile and their loyalty card.">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+9198…" inputMode="tel" maxLength={20} />
        </Field>
        <Field label="Comment (optional)">
          <Textarea rows={4} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="What did the guest say?" maxLength={2000} />
        </Field>
      </div>
    </Modal>
  );
}
