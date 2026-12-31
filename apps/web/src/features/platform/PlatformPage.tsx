import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity, BadgeCheck, Ban, Building2, CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert,
  CircleDollarSign, Clock, CreditCard, Globe, IndianRupee, Layers, LifeBuoy, Megaphone, Pencil, PlayCircle, Plus,
  RefreshCw, Rocket, ScrollText, Search, ShieldAlert, ShieldCheck, Ticket, TrendingUp, UserCheck, UserX, Users, Wallet, X,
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
type TabId = 'overview' | 'restaurants' | 'plans' | 'subscriptions' | 'users' | 'tickets' | 'announcements' | 'activity';

interface Analytics {
  generatedAt: string;
  restaurants: { total: number; approved: number; pending: number; suspended: number; new_30d: number; approved_this_month: number };
  users: { total: number; active_30d: number; new_30d: number };
  commerce: { orders_total: number; orders_30d: number; orders_today: number; gmv_total: number; gmv_30d: number; gmv_today: number };
  billing: { mrr: number; arr: number; activeSubscriptions: number; arpa: number; subscriptionsByStatus: Record<string, number> };
  plans: { id: string; code: string; name: string; priceMonthly: number; priceYearly: number; isActive: boolean; subscriptions: number; activeSubscriptions: number; mrr: number }[];
  topRestaurants: { id: string; name: string; slug: string; status: string; createdAt: string; gmv30d: number; orders30d: number }[];
  restaurantGrowth: { date: string; count: number }[];
  tickets: { open: number; high_priority: number; total: number };
}

interface RestaurantRow {
  id: string; name: string; slug: string; legalName: string | null; gstin: string | null; phone: string | null; email: string | null;
  address: Record<string, unknown>; currency: string; timezone: string; status: string; approvedAt: string | null; createdAt: string; updatedAt: string;
  branchCount: number; staffCount: number; orderCount: number; gmv30d: number; customerCount: number; ownerName: string | null; ownerEmail: string | null;
  subscription: {
    id: string; planCode: string; planName: string; status: string;
    amountMinor: number | null; billingCycle: string; currency: string; effectiveAmountMinor: number;
    currentPeriodStart: string | null; currentPeriodEnd: string | null; trialEndsAt: string | null;
  } | null;
}
interface RestaurantsResponse {
  page: number; limit: number; total: number;
  summary: { total: number; approved: number; pending: number; suspended: number; new_30d: number };
  restaurants: RestaurantRow[];
}

interface Plan {
  id: string; code: string; name: string; description: string | null; priceMonthly: number; priceYearly: number;
  featureLimits: Record<string, unknown>; isActive: boolean; createdAt?: string; activeSubscriptions?: number; mrr?: number;
}

interface SubscriptionRow {
  id: string; restaurantId: string; restaurantName: string; restaurantSlug: string; restaurantStatus: string;
  planId: string; planCode: string; planName: string; priceMonthly: number; priceYearly: number; status: string;
  amountMinor: number | null; billingCycle: string; currency: string; effectiveAmountMinor: number;
  trialEndsAt: string | null; currentPeriodStart: string | null; currentPeriodEnd: string | null; createdAt: string;
}

interface PricingInitial {
  planId: string; planName?: string; status: string;
  amountMinor: number | null; billingCycle: string; currency: string;
  trialEndsAt: string | null; currentPeriodEnd: string | null; createdAt?: string | null;
}

interface PricingHistoryEntry {
  id: string; action: string;
  oldPlanName: string | null; newPlanName: string | null;
  oldAmountMinor: number | null; newAmountMinor: number | null;
  oldBillingCycle: string | null; newBillingCycle: string | null;
  oldStatus: string | null; newStatus: string | null;
  note: string | null; changedByEmail: string | null; createdAt: string;
}
interface PricingResponse {
  restaurant: { id: string; name: string; slug: string; status: string };
  subscription: SubscriptionRow | null;
  history: PricingHistoryEntry[];
}
interface SubscriptionsResponse { page: number; limit: number; total: number; subscriptions: SubscriptionRow[] }

interface PlatformUser {
  id: string; name: string; email: string | null; phone: string | null; status: string; isPlatform: boolean;
  lastLoginAt: string | null; createdAt: string;
  roles: { code: string; roleName: string; restaurantId: string | null; branchId: string | null }[];
  restaurantNames: string[];
}
interface UsersResponse { page: number; limit: number; total: number; users: PlatformUser[] }

interface SupportTicket {
  id: string; restaurantId: string | null; restaurantName: string | null; subject: string; body: string | null; status: string; priority: string;
  openedByName: string | null; assigneeId: string | null; assigneeName: string | null; createdAt: string; updatedAt: string;
}
interface TicketsResponse { page: number; limit: number; total: number; tickets: SupportTicket[] }

interface Announcement {
  id: string; title: string; body: string; audience: string; publishedAt: string | null; createdByName: string | null; createdAt: string;
}

interface ActivityRow {
  id: string; action: string; entity: string | null; entityId: string | null; actorId: string | null; actorType: string | null;
  actorName: string; actorEmail: string | null; restaurantId: string | null; restaurantName: string | null; branchId: string | null;
  branchCode: string | null; before: unknown; after: unknown; ip: string | null; createdAt: string;
}

/* --------------------------------- helpers -------------------------------- */
const TABS: { id: TabId; label: string; icon: ReactNode }[] = [
  { id: 'overview', label: 'Overview', icon: <TrendingUp className="h-4 w-4" /> },
  { id: 'restaurants', label: 'Restaurants', icon: <Building2 className="h-4 w-4" /> },
  { id: 'plans', label: 'Plans', icon: <Layers className="h-4 w-4" /> },
  { id: 'subscriptions', label: 'Subscriptions', icon: <CreditCard className="h-4 w-4" /> },
  { id: 'users', label: 'Users', icon: <Users className="h-4 w-4" /> },
  { id: 'tickets', label: 'Support', icon: <LifeBuoy className="h-4 w-4" /> },
  { id: 'announcements', label: 'Announcements', icon: <Megaphone className="h-4 w-4" /> },
  { id: 'activity', label: 'Activity', icon: <ScrollText className="h-4 w-4" /> },
];

const RESTAURANT_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  approved: { label: 'Approved', tone: 'success' },
  pending: { label: 'Pending approval', tone: 'warning' },
  suspended: { label: 'Suspended', tone: 'danger' },
};
const SUB_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  trialing: { label: 'Trialing', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Past due', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'danger' },
};
const USER_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  active: { label: 'Active', tone: 'success' },
  inactive: { label: 'Inactive', tone: 'neutral' },
  suspended: { label: 'Suspended', tone: 'danger' },
};
const TICKET_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  open: { label: 'Open', tone: 'warning' },
  pending: { label: 'Pending', tone: 'info' },
  resolved: { label: 'Resolved', tone: 'success' },
  closed: { label: 'Closed', tone: 'neutral' },
};
const TICKET_PRIORITY: Record<string, { label: string; tone: BadgeTone }> = {
  urgent: { label: 'Urgent', tone: 'danger' },
  high: { label: 'High', tone: 'danger' },
  normal: { label: 'Normal', tone: 'info' },
  low: { label: 'Low', tone: 'neutral' },
};
const AUDIENCE: Record<string, { label: string; tone: BadgeTone }> = {
  all: { label: 'Everyone', tone: 'ember' },
  owners: { label: 'Owners', tone: 'info' },
  staff: { label: 'Staff', tone: 'neutral' },
};
const USER_ROLES = ['super_admin', 'owner', 'manager', 'cashier', 'waiter', 'chef'];

function errMessage(error: unknown, fallback = 'Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function restStatus(status: string) {
  return RESTAURANT_STATUS[status] ?? { label: statusLabel(status), tone: 'neutral' as BadgeTone };
}
function subStatus(status: string) {
  return SUB_STATUS[status] ?? { label: statusLabel(status), tone: 'neutral' as BadgeTone };
}
function userStatus(status: string) {
  return USER_STATUS[status] ?? { label: statusLabel(status), tone: 'neutral' as BadgeTone };
}
function ticketStatus(status: string) {
  return TICKET_STATUS[status] ?? { label: statusLabel(status), tone: 'neutral' as BadgeTone };
}
function ticketPriority(priority: string) {
  return TICKET_PRIORITY[priority] ?? { label: statusLabel(priority), tone: 'neutral' as BadgeTone };
}
function roleLabel(code: string): string {
  return code.split('_').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}
function pad(n: number): string {
  return String(n).padStart(2, '0');
}
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function toMinor(major: string): number {
  return Math.round(Number(major) * 100);
}
function compactNumber(n: number): string {
  return new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}
function shortDate(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(d);
}
function jsonPreview(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

/* ================================== page ================================== */
export default function PlatformPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<TabId>('overview');

  if (!user?.isPlatform) {
    return (
      <>
        <PageHeader title="Platform Administration" subtitle="RestroOS control plane for the platform team." />
        <Card>
          <EmptyState
            icon={<ShieldAlert className="h-5 w-5" />}
            title="Platform administrators only"
            description="This console manages every restaurant on RestroOS. Sign in with a super admin account to continue."
          />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Platform Administration"
        subtitle="Restaurants, plans, subscriptions, users, support and the RestroOS audit trail."
        actions={<Badge tone="ember"><ShieldCheck className="h-3 w-3" />Super admin</Badge>}
      />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}
          >
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && <OverviewTab onNavigate={setTab} />}
      {tab === 'restaurants' && <RestaurantsTab />}
      {tab === 'plans' && <PlansTab />}
      {tab === 'subscriptions' && <SubscriptionsTab />}
      {tab === 'users' && <UsersTab />}
      {tab === 'tickets' && <TicketsTab />}
      {tab === 'announcements' && <AnnouncementsTab />}
      {tab === 'activity' && <ActivityTab />}
    </>
  );
}

/* -------------------------------- overview -------------------------------- */
function OverviewTab({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  const query = useQuery<Analytics>({ queryKey: ['platform-analytics'], queryFn: () => api('/api/platform/analytics') });

  if (query.isPending) {
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load platform analytics" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  }
  const a = query.data;
  const maxGrowth = Math.max(1, ...a.restaurantGrowth.map((g) => g.count));
  const planMaxMrr = Math.max(1, ...a.plans.map((p) => p.mrr));
  const subsByStatus = Object.entries(a.billing.subscriptionsByStatus ?? {});
  const subsTotal = Math.max(1, subsByStatus.reduce((sum, [, n]) => sum + n, 0));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-400">Snapshot generated {dateTime(a.generatedAt)} · all figures in platform currency (INR)</p>
        <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
      </div>

      {/* billing & commerce */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="MRR" value={money(a.billing.mrr)} delta={`ARPA ${money(a.billing.arpa)} per active subscription`} icon={<IndianRupee className="h-5 w-5" />} tone="ember" />
        <StatCard label="ARR" value={money(a.billing.arr)} delta="Annualised recurring revenue" icon={<TrendingUp className="h-5 w-5" />} tone="mint" />
        <StatCard label="Active subscriptions" value={a.billing.activeSubscriptions} delta={`${subsTotal} subscription${subsTotal === 1 ? '' : 's'} on record`} icon={<CreditCard className="h-5 w-5" />} tone="sky" />
        <StatCard label="GMV · last 30 days" value={money(a.commerce.gmv_30d)} delta={`${a.commerce.orders_30d} orders · today ${money(a.commerce.gmv_today)}`} icon={<Wallet className="h-5 w-5" />} tone="rose" />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Restaurants" value={a.restaurants.total} delta={`${a.restaurants.approved} approved · ${a.restaurants.pending} pending · ${a.restaurants.suspended} suspended`} icon={<Building2 className="h-5 w-5" />} tone="ember" />
        <StatCard label="Platform users" value={a.users.total} delta={`${a.users.active_30d} active in 30 days · ${a.users.new_30d} new`} icon={<Users className="h-5 w-5" />} tone="sky" />
        <StatCard label="Orders processed" value={a.commerce.orders_total} delta={`${a.commerce.orders_today} today · GMV all-time ${money(a.commerce.gmv_total)}`} icon={<Ticket className="h-5 w-5" />} tone="mint" />
        <StatCard label="Open support tickets" value={a.tickets.open} delta={`${a.tickets.high_priority} high priority · ${a.tickets.total} total`} icon={<LifeBuoy className="h-5 w-5" />} tone="rose" />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        {/* growth */}
        <Card className="xl:col-span-2">
          <CardHeader title="Restaurant signups · last 60 days" subtitle="New restaurants joining the platform each day" />
          {a.restaurantGrowth.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-ink-200 p-6 text-center text-sm text-ink-400 dark:border-ink-700">No new restaurants in the last 60 days.</p>
          ) : (
            <>
              <div className="flex h-40 items-end gap-1.5">
                {a.restaurantGrowth.map((g) => (
                  <div key={g.date} className="group flex h-full flex-1 flex-col items-center justify-end" title={`${shortDate(g.date)} · ${g.count} new`}>
                    <span className="mb-1 hidden text-[10px] font-bold text-ink-500 group-hover:block">{g.count}</span>
                    <div className="w-full max-w-[28px] rounded-t-md bg-gradient-to-t from-ember-600 to-ember-400 transition-all group-hover:from-ember-500 group-hover:to-amber-300" style={{ height: `${Math.max(6, Math.round((g.count / maxGrowth) * 100))}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex justify-between text-[10px] text-ink-400">
                <span>{shortDate(a.restaurantGrowth[0]!.date)}</span>
                <span>{a.restaurantGrowth.length > 2 && shortDate(a.restaurantGrowth[Math.floor(a.restaurantGrowth.length / 2)]!.date)}</span>
                <span>{shortDate(a.restaurantGrowth[a.restaurantGrowth.length - 1]!.date)}</span>
              </div>
            </>
          )}
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-ink-100 pt-4 text-center dark:border-ink-800">
            <div><p className="tabular font-display text-xl font-extrabold">{a.restaurants.new_30d}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">New in 30 days</p></div>
            <div><p className="tabular font-display text-xl font-extrabold">{a.restaurants.approved_this_month}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Approved this month</p></div>
            <div><p className="tabular font-display text-xl font-extrabold">{a.restaurants.total > 0 ? Math.round((a.restaurants.approved / a.restaurants.total) * 100) : 0}%</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Approval rate</p></div>
          </div>
          <Button size="sm" variant="ghost" className="mt-3" onClick={() => onNavigate('restaurants')}>Manage restaurants<ChevronRight className="h-3.5 w-3.5" /></Button>
        </Card>

        {/* plans & subs */}
        <Card>
          <CardHeader title="Revenue by plan" subtitle="Active monthly recurring revenue" />
          {a.plans.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-ink-200 p-4 text-center text-sm text-ink-400 dark:border-ink-700">No plans configured yet.</p>
          ) : (
            <div className="space-y-3">
              {a.plans.map((p) => (
                <div key={p.id}>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-bold">{p.name}{!p.isActive && <span className="ml-1.5 font-medium text-ink-400">(inactive)</span>}</span>
                    <span className="tabular shrink-0 font-extrabold">{money(p.mrr)}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                    <div className="h-full rounded-full bg-gradient-to-r from-ember-500 to-amber-400" style={{ width: `${p.mrr > 0 ? Math.max(4, Math.round((p.mrr / planMaxMrr) * 100)) : 0}%` }} />
                  </div>
                  <p className="mt-1 text-[11px] text-ink-400">{p.activeSubscriptions} active · {p.subscriptions} total · {money(p.priceMonthly)}/mo</p>
                </div>
              ))}
            </div>
          )}
          {subsByStatus.length > 0 && (
            <div className="mt-4 border-t border-ink-100 pt-4 dark:border-ink-800">
              <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-ink-400">Subscriptions by status</p>
              <div className="flex h-2.5 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                {subsByStatus.map(([status, n]) => (
                  <div key={status} className={cx('h-full', status === 'active' ? 'bg-mint-500' : status === 'trialing' ? 'bg-sky-400' : status === 'past_due' ? 'bg-amber-400' : status === 'expired' ? 'bg-rose-500' : 'bg-ink-400')} style={{ width: `${(n / subsTotal) * 100}%` }} title={`${statusLabel(status)}: ${n}`} />
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-500">
                {subsByStatus.map(([status, n]) => <span key={status}><span className="font-bold">{n}</span> {subStatus(status).label.toLowerCase()}</span>)}
              </div>
            </div>
          )}
          <Button size="sm" variant="ghost" className="mt-3" onClick={() => onNavigate('plans')}>Manage plans<ChevronRight className="h-3.5 w-3.5" /></Button>
        </Card>
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex items-center justify-between border-b border-ink-100 p-4 dark:border-ink-800">
          <div>
            <p className="font-display text-base font-extrabold">Top restaurants · last 30 days</p>
            <p className="text-xs text-ink-400">Ranked by GMV, excluding cancelled orders</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => onNavigate('restaurants')}>All restaurants</Button>
        </div>
        {a.topRestaurants.length === 0 ? (
          <div className="p-6"><EmptyState icon={<Building2 className="h-5 w-5" />} title="No restaurants yet" description="Approved restaurants and their order volume will appear here." /></div>
        ) : (
          <Table headers={['#', 'Restaurant', 'Status', 'Orders (30d)', 'GMV (30d)', 'Joined']}>
            {a.topRestaurants.map((r, i) => {
              const meta = restStatus(r.status);
              return (
                <tr key={r.id}>
                  <td className="px-3 py-3"><span className={cx('grid h-7 w-7 place-items-center rounded-lg text-xs font-black', i === 0 ? 'bg-ember-500 text-white' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>{i + 1}</span></td>
                  <td className="px-3 py-3"><p className="text-sm font-bold">{r.name}</p><p className="text-[11px] text-ink-400">/{r.slug}</p></td>
                  <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                  <td className="tabular px-3 py-3 text-sm font-semibold">{r.orders30d}</td>
                  <td className="tabular px-3 py-3 text-sm font-extrabold">{money(r.gmv30d)}</td>
                  <td className="px-3 py-3 text-xs text-ink-500">{dateTime(r.createdAt)}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------- restaurants ------------------------------ */
function RestaurantsTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ restaurant: RestaurantRow; next: 'approved' | 'pending' | 'suspended' } | null>(null);
  const [pricingFor, setPricingFor] = useState<RestaurantRow | null>(null);
  const limit = 12;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => { setPage(1); }, [debounced, status]);

  const query = useQuery<RestaurantsResponse>({
    queryKey: ['platform-restaurants', debounced, status, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (debounced.trim()) params.set('q', debounced.trim());
      if (status) params.set('status', status);
      return api(`/api/platform/restaurants?${params.toString()}`);
    },
  });

  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const summary = query.data?.summary;
  const rows = query.data?.restaurants ?? [];
  const selected = openId ? rows.find((r) => r.id === openId) ?? null : null;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform-restaurants'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-analytics'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-subscriptions'] });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total restaurants" value={summary?.total ?? '—'} delta={`${summary?.new_30d ?? 0} joined in the last 30 days`} icon={<Building2 className="h-5 w-5" />} tone="ember" />
        <StatCard label="Approved" value={summary?.approved ?? '—'} delta="Live on RestroOS" icon={<BadgeCheck className="h-5 w-5" />} tone="mint" />
        <StatCard label="Pending approval" value={summary?.pending ?? '—'} delta="Waiting for review" icon={<Clock className="h-5 w-5" />} tone="sky" />
        <StatCard label="Suspended" value={summary?.suspended ?? '—'} delta="Access blocked" icon={<Ban className="h-5 w-5" />} tone="rose" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, slug or email…" className="pl-9" />
            </div>
            <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-44" aria-label="Filter by status">
              <option value="">All statuses</option>
              {Object.entries(RESTAURANT_STATUS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
            {(search || status) && <Button size="sm" variant="ghost" onClick={() => { setSearch(''); setStatus(''); }}>Clear</Button>}
          </div>
          <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>

        {query.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : query.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load restaurants" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
        ) : rows.length === 0 ? (
          <div className="p-5"><EmptyState icon={<Building2 className="h-5 w-5" />} title={debounced || status ? 'No restaurants match these filters' : 'No restaurants yet'} description={debounced || status ? 'Try another search term or status.' : 'Restaurants appear here as soon as they sign up.'} /></div>
        ) : (
          <>
            <Table headers={['Restaurant', 'Owner', 'Status', 'Branches', 'Staff', 'Orders', 'GMV (30d)', 'Subscription', '']}>
              {rows.map((r) => {
                const meta = restStatus(r.status);
                return (
                  <tr key={r.id} onClick={() => setOpenId(r.id)} className="cursor-pointer transition hover:bg-ink-50 dark:hover:bg-ink-800/50">
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ember-100 font-display text-sm font-black text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{initials(r.name)}</span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold">{r.name}</p>
                          <p className="truncate text-[11px] text-ink-400">/{r.slug}{r.email ? ` · ${r.email}` : ''}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3"><p className="text-xs font-semibold">{r.ownerName ?? '—'}</p><p className="truncate text-[11px] text-ink-400">{r.ownerEmail ?? ''}</p></td>
                    <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                    <td className="tabular px-3 py-3 text-sm">{r.branchCount}</td>
                    <td className="tabular px-3 py-3 text-sm">{r.staffCount}</td>
                    <td className="tabular px-3 py-3 text-sm">{r.orderCount}</td>
                    <td className="tabular px-3 py-3 text-sm font-extrabold">{money(r.gmv30d)}</td>
                    <td className="px-3 py-3">{r.subscription ? <div className="flex items-center gap-1.5"><span className="text-xs font-semibold">{r.subscription.planName}</span><Badge tone={subStatus(r.subscription.status).tone}>{subStatus(r.subscription.status).label}</Badge></div> : <span className="text-xs text-ink-400">None</span>}</td>
                    <td className="px-3 py-3 text-right"><ChevronRight className="ml-auto h-4 w-4 text-ink-300" /></td>
                  </tr>
                );
              })}
            </Table>
            <div className="flex flex-col items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800 sm:flex-row">
              <p>{total} restaurant{total === 1 ? '' : 's'} · page {page} of {totalPages}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" icon={<ChevronLeft className="h-3.5 w-3.5" />} disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next<ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {selected && (
        <Drawer
          open
          onClose={() => setOpenId(null)}
          title={selected.name}
          footer={(
            <div className="grid grid-cols-2 gap-2">
              {selected.status !== 'approved' && <Button icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setStatusTarget({ restaurant: selected, next: 'approved' })}>Approve</Button>}
              {selected.status !== 'suspended' && <Button variant="danger" icon={<Ban className="h-4 w-4" />} onClick={() => setStatusTarget({ restaurant: selected, next: 'suspended' })}>Suspend</Button>}
              {selected.status === 'suspended' && <Button variant="outline" icon={<PlayCircle className="h-4 w-4" />} onClick={() => setStatusTarget({ restaurant: selected, next: 'pending' })}>Move to pending</Button>}
            </div>
          )}
        >
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-ember-100 font-display text-lg font-black text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{initials(selected.name)}</span>
              <div className="min-w-0">
                <p className="truncate font-display text-lg font-extrabold">{selected.name}</p>
                <p className="text-xs text-ink-400">/{selected.slug} · {selected.currency} · {selected.timezone}</p>
                <div className="mt-2 flex flex-wrap gap-1"><Badge tone={restStatus(selected.status).tone}>{restStatus(selected.status).label}</Badge>{selected.legalName && <Badge tone="neutral">{selected.legalName}</Badge>}</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">GMV · 30 days</p><p className="tabular mt-1 font-display text-xl font-extrabold">{money(selected.gmv30d)}</p></div>
              <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Orders · all time</p><p className="tabular mt-1 font-display text-xl font-extrabold">{selected.orderCount}</p></div>
              <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Outlets</p><p className="tabular mt-1 font-display text-xl font-extrabold">{selected.branchCount}</p></div>
              <div className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950"><p className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Customers</p><p className="tabular mt-1 font-display text-xl font-extrabold">{selected.customerCount}</p></div>
            </div>

            <div className="rounded-2xl border border-ink-100 p-4 dark:border-ink-800">
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-400">Owner</p>
              <p className="text-sm font-bold">{selected.ownerName ?? 'No owner on record'}</p>
              <p className="text-xs text-ink-500">{selected.ownerEmail ?? '—'}</p>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-ink-100 pt-3 text-xs dark:border-ink-800">
                <div><dt className="text-ink-400">Phone</dt><dd className="mt-0.5 font-semibold">{selected.phone ?? '—'}</dd></div>
                <div><dt className="text-ink-400">Email</dt><dd className="mt-0.5 truncate font-semibold">{selected.email ?? '—'}</dd></div>
                <div><dt className="text-ink-400">GSTIN</dt><dd className="mt-0.5 font-semibold">{selected.gstin ?? '—'}</dd></div>
                <div><dt className="text-ink-400">Staff</dt><dd className="mt-0.5 font-semibold">{selected.staffCount} active</dd></div>
                <div><dt className="text-ink-400">Signed up</dt><dd className="mt-0.5 font-semibold">{dateTime(selected.createdAt)}</dd></div>
                <div><dt className="text-ink-400">Approved</dt><dd className="mt-0.5 font-semibold">{selected.approvedAt ? dateTime(selected.approvedAt) : '—'}</dd></div>
              </dl>
            </div>

            <div className="rounded-2xl border border-ink-100 p-4 dark:border-ink-800">
              <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ink-400"><CreditCard className="h-4 w-4" />Subscription</p>
              {selected.subscription ? (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div><dt className="text-ink-400">Plan</dt><dd className="mt-0.5 font-semibold">{selected.subscription.planName} <span className="font-mono text-[10px] text-ink-400">({selected.subscription.planCode})</span></dd></div>
                  <div><dt className="text-ink-400">Price</dt><dd className="tabular mt-0.5 font-semibold">{money(selected.subscription.effectiveAmountMinor)}/{selected.subscription.billingCycle === 'yearly' ? 'year' : 'month'}{selected.subscription.amountMinor !== null && <span className="ml-1 rounded-full bg-ember-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">custom</span>}</dd></div>
                  <div><dt className="text-ink-400">Status</dt><dd className="mt-0.5"><Badge tone={subStatus(selected.subscription.status).tone}>{subStatus(selected.subscription.status).label}</Badge></dd></div>
                  <div><dt className="text-ink-400">Trial ends</dt><dd className="mt-0.5 font-semibold">{selected.subscription.trialEndsAt ? dateTime(selected.subscription.trialEndsAt) : '—'}</dd></div>
                  <div><dt className="text-ink-400">Period ends</dt><dd className="mt-0.5 font-semibold">{selected.subscription.currentPeriodEnd ? dateTime(selected.subscription.currentPeriodEnd) : '—'}</dd></div>
                </dl>
              ) : (
                <p className="text-xs text-ink-400">No subscription is attached to this restaurant.</p>
              )}
              <Button size="sm" className="mt-3" icon={<IndianRupee className="h-4 w-4" />} onClick={() => setPricingFor(selected)}>
                {selected.subscription ? 'Manage pricing' : 'Set pricing'}
              </Button>
            </div>
          </div>
        </Drawer>
      )}

      {pricingFor && (
        <PricingModal
          restaurantId={pricingFor.id}
          restaurantName={pricingFor.name}
          restaurantSlug={pricingFor.slug}
          initial={pricingFor.subscription ? {
            planId: pricingFor.subscription.id, planName: pricingFor.subscription.planName, status: pricingFor.subscription.status,
            amountMinor: pricingFor.subscription.amountMinor, billingCycle: pricingFor.subscription.billingCycle, currency: pricingFor.subscription.currency,
            trialEndsAt: pricingFor.subscription.trialEndsAt, currentPeriodEnd: pricingFor.subscription.currentPeriodEnd,
            createdAt: pricingFor.subscription.currentPeriodStart,
          } : null}
          onClose={() => setPricingFor(null)}
          onSaved={(message) => { setPricingFor(null); setOpenId(null); invalidate(); toast('Pricing updated', message); }}
        />
      )}

      {statusTarget && (
        <RestaurantStatusModal
          restaurant={statusTarget.restaurant}
          next={statusTarget.next}
          onClose={() => setStatusTarget(null)}
          onDone={(message) => { setStatusTarget(null); invalidate(); toast('Restaurant status updated', message); }}
        />
      )}
    </div>
  );
}

function RestaurantStatusModal({ restaurant, next, onClose, onDone }: {
  restaurant: RestaurantRow; next: 'approved' | 'pending' | 'suspended'; onClose: () => void; onDone: (message: string) => void;
}) {
  const { toast } = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const isApprove = next === 'approved';
  const isSuspend = next === 'suspended';

  const submit = async () => {
    setSaving(true);
    try {
      const result = await api<{ notificationsSent: number; previousStatus: string }>(`/api/platform/restaurants/${restaurant.id}/status`, {
        method: 'PATCH', body: { status: next, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      });
      onDone(`${restaurant.name} is now ${restStatus(next).label.toLowerCase()}. ${result.notificationsSent} team member${result.notificationsSent === 1 ? '' : 's'} notified.`);
    } catch (error) { toast('Could not update restaurant status', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={isApprove ? `Approve ${restaurant.name}?` : isSuspend ? `Suspend ${restaurant.name}?` : `Move ${restaurant.name} to pending?`} size="md"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={isSuspend ? 'danger' : 'primary'} loading={saving} icon={isApprove ? <CheckCircle2 className="h-4 w-4" /> : isSuspend ? <Ban className="h-4 w-4" /> : <Clock className="h-4 w-4" />} onClick={() => void submit()}>{isApprove ? 'Approve restaurant' : isSuspend ? 'Suspend restaurant' : 'Move to pending'}</Button></div>}
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-ink-600 dark:text-ink-300">
          {isApprove && <>Approving gives <span className="font-bold">{restaurant.name}</span> full access to QR ordering, POS, KDS and all enabled modules. Every active team member receives an in-app notification.</>}
          {isSuspend && <>Suspending blocks <span className="font-bold">{restaurant.name}</span> from operating on RestroOS. Every active team member is notified with your reason and their workspace access is restricted until reinstated.</>}
          {!isApprove && !isSuspend && <>The restaurant returns to the review queue and its team is notified that the status changed. You can approve it again at any time.</>}
        </p>
        <Field label={isSuspend ? 'Reason for suspension' : 'Note (optional)'} hint={isSuspend ? 'Shared with the restaurant team in their notification.' : 'Stored in the audit trail.'}>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={isSuspend ? 'e.g. Unpaid invoice, policy violation' : 'e.g. Verified GSTIN and FSSAI documents'} maxLength={500} autoFocus />
        </Field>
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] text-ink-500 dark:bg-ink-950">Current status: <span className="font-bold">{restStatus(restaurant.status).label}</span> → <span className="font-bold">{restStatus(next).label}</span>. This action is recorded in the platform activity log.</p>
      </div>
    </Modal>
  );
}

/* ---------------------------------- plans --------------------------------- */
function PlansTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Plan | null>(null);
  const query = useQuery<Plan[]>({ queryKey: ['platform-plans'], queryFn: () => api('/api/platform/plans') });
  const plans = query.data ?? [];
  const active = plans.filter((p) => p.isActive);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Plans" value={plans.length} delta={`${active.length} active on signup`} icon={<Layers className="h-5 w-5" />} tone="ember" />
        <StatCard label="Active subscriptions" value={plans.reduce((sum, p) => sum + (p.activeSubscriptions ?? 0), 0)} delta="Active or trialing across plans" icon={<CreditCard className="h-5 w-5" />} tone="sky" />
        <StatCard label="MRR from plans" value={money(plans.reduce((sum, p) => sum + (p.mrr ?? 0), 0))} delta="Monthly recurring revenue" icon={<IndianRupee className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Subscription plans</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">Plans define what restaurants pay RestroOS each month or year. Changes apply to new and existing subscriptions on the plan immediately.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
          <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setEditing(null); setFormOpen(true); }}>New plan</Button>
        </div>
      </Card>

      {query.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-64 w-full" />)}</div>
      ) : query.isError ? (
        <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load plans" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
      ) : plans.length === 0 ? (
        <Card><EmptyState icon={<Layers className="h-5 w-5" />} title="No plans yet" description="Create your first subscription plan so restaurants can be billed on RestroOS." action={<Button icon={<Plus className="h-4 w-4" />} onClick={() => { setEditing(null); setFormOpen(true); }}>New plan</Button>} /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {plans.map((p) => (
            <Card key={p.id} className={cx('flex flex-col', !p.isActive && 'opacity-75')}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-display text-lg font-extrabold leading-tight">{p.name}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-ink-400">{p.code}</p>
                </div>
                <Badge tone={p.isActive ? 'success' : 'neutral'}>{p.isActive ? 'Active' : 'Inactive'}</Badge>
              </div>
              {p.description && <p className="mt-2 text-xs leading-relaxed text-ink-500">{p.description}</p>}
              <div className="mt-4 flex items-end gap-2">
                <span className="tabular font-display text-3xl font-black leading-none">{money(p.priceMonthly)}</span>
                <span className="pb-0.5 text-xs text-ink-400">/ month</span>
              </div>
              {p.priceYearly > 0 && <p className="mt-1 text-xs text-ink-500">{money(p.priceYearly)} billed yearly <span className="text-ink-400">({money(Math.round(p.priceYearly / 12))}/mo effective)</span></p>}
              <div className="mt-4 grid grid-cols-2 gap-2 text-center">
                <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-lg font-extrabold">{p.activeSubscriptions ?? 0}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Active subs</p></div>
                <div className="rounded-xl bg-ink-50 p-2.5 dark:bg-ink-950"><p className="tabular font-display text-lg font-extrabold">{money(p.mrr ?? 0)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">MRR</p></div>
              </div>
              <div className="mt-4 flex justify-end border-t border-ink-100 pt-3 dark:border-ink-800">
                <Button size="sm" variant="outline" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { setEditing(p); setFormOpen(true); }}>Edit plan</Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {formOpen && (
        <PlanModal
          plan={editing}
          onClose={() => { setFormOpen(false); setEditing(null); }}
          onSaved={(name) => {
            setFormOpen(false);
            const wasEdit = Boolean(editing);
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['platform-plans'] });
            void queryClient.invalidateQueries({ queryKey: ['platform-analytics'] });
            toast(wasEdit ? 'Plan updated' : 'Plan created', `“${name}” is saved and available for subscriptions.`);
          }}
        />
      )}
    </div>
  );
}

function PlanModal({ plan, onClose, onSaved }: { plan: Plan | null; onClose: () => void; onSaved: (name: string) => void }) {
  const { toast } = useToast();
  const isEdit = Boolean(plan);
  const [name, setName] = useState(plan?.name ?? '');
  const [code, setCode] = useState(plan?.code ?? '');
  const [codeTouched, setCodeTouched] = useState(isEdit);
  const [description, setDescription] = useState(plan?.description ?? '');
  const [priceMonthly, setPriceMonthly] = useState(plan ? String(plan.priceMonthly / 100) : '');
  const [priceYearly, setPriceYearly] = useState(plan && plan.priceYearly > 0 ? String(plan.priceYearly / 100) : '');
  const [isActive, setIsActive] = useState(plan?.isActive ?? true);
  const [saving, setSaving] = useState(false);

  const suggestCode = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

  const save = async () => {
    if (name.trim().length < 1) { toast('Name is required', 'Give the plan a customer-facing name.', 'error'); return; }
    const finalCode = code.trim();
    if (!/^[a-z0-9_]{2,40}$/.test(finalCode)) { toast('Invalid plan code', 'Use 2–40 lowercase letters, numbers and underscores only.', 'error'); return; }
    const monthly = Number(priceMonthly);
    if (priceMonthly.trim() === '' || !Number.isFinite(monthly) || monthly < 0) { toast('Invalid monthly price', 'Enter the monthly price in rupees (0 for free).', 'error'); return; }
    let yearly = 0;
    if (priceYearly.trim() !== '') {
      const y = Number(priceYearly);
      if (!Number.isFinite(y) || y < 0) { toast('Invalid yearly price', 'Enter the yearly price in rupees or leave it blank.', 'error'); return; }
      yearly = toMinor(priceYearly);
    }
    const body = {
      code: finalCode, name: name.trim(), description: description.trim() || null,
      priceMonthly: toMinor(priceMonthly), priceYearly: yearly, isActive,
    };
    setSaving(true);
    try {
      if (plan) await api(`/api/platform/plans/${plan.id}`, { method: 'PATCH', body });
      else await api('/api/platform/plans', { method: 'POST', body });
      onSaved(name.trim());
    } catch (error) { toast(isEdit ? 'Could not update plan' : 'Could not create plan', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={isEdit ? `Edit ${plan?.name ?? 'plan'}` : 'New subscription plan'} size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => void save()}>{isEdit ? 'Save changes' : 'Create plan'}</Button></div>}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Plan name"><Input value={name} onChange={(e) => { setName(e.target.value); if (!codeTouched) setCode(suggestCode(e.target.value)); }} placeholder="e.g. Growth" maxLength={80} autoFocus /></Field>
          <Field label="Plan code" hint="Lowercase letters, numbers and underscores."><Input value={code} onChange={(e) => { setCodeTouched(true); setCode(e.target.value.toLowerCase()); }} placeholder="e.g. growth" maxLength={40} className="font-mono" /></Field>
        </div>
        <Field label="Description (optional)"><Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Who is this plan for?" maxLength={500} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Monthly price (₹)" hint="Charged every month while the subscription is active."><Input type="number" min={0} step="1" inputMode="decimal" value={priceMonthly} onChange={(e) => setPriceMonthly(e.target.value)} placeholder="e.g. 2999" /></Field>
          <Field label="Yearly price (₹, optional)" hint="Leave blank or 0 if yearly billing is not offered."><Input type="number" min={0} step="1" inputMode="decimal" value={priceYearly} onChange={(e) => setPriceYearly(e.target.value)} placeholder="e.g. 29990" /></Field>
        </div>
        <div className="rounded-2xl border border-ink-100 p-4 dark:border-ink-800">
          <Toggle checked={isActive} onChange={setIsActive} label="Plan is active" description="Active plans are offered to new restaurants during signup and onboarding." />
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------ subscriptions ----------------------------- */
function SubscriptionsTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [planId, setPlanId] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<SubscriptionRow | null>(null);
  const limit = 15;

  useEffect(() => { setPage(1); }, [status, planId]);

  const plans = useQuery<Plan[]>({ queryKey: ['platform-plans'], queryFn: () => api('/api/platform/plans') });
  const query = useQuery<SubscriptionsResponse>({
    queryKey: ['platform-subscriptions', status, planId, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (status) params.set('status', status);
      if (planId) params.set('planId', planId);
      return api(`/api/platform/subscriptions?${params.toString()}`);
    },
  });
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const rows = query.data?.subscriptions ?? [];

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform-subscriptions'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-analytics'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-plans'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-restaurants'] });
  };

  return (
    <div className="space-y-4">
      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-40" aria-label="Filter by subscription status">
              <option value="">All statuses</option>
              {Object.entries(SUB_STATUS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
            <Select value={planId} onChange={(e) => setPlanId(e.target.value)} className="w-44" aria-label="Filter by plan">
              <option value="">All plans</option>
              {(plans.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            {(status || planId) && <Button size="sm" variant="ghost" onClick={() => { setStatus(''); setPlanId(''); }}>Clear</Button>}
          </div>
          <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>

        {query.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : query.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load subscriptions" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
        ) : rows.length === 0 ? (
          <div className="p-5"><EmptyState icon={<CreditCard className="h-5 w-5" />} title={status || planId ? 'No subscriptions match these filters' : 'No subscriptions yet'} description={status || planId ? 'Try clearing the filters to see every subscription.' : 'Restaurants get a subscription when they pick a plan during signup.'} /></div>
        ) : (
          <>
            <Table headers={['Restaurant', 'Plan', 'Price', 'Status', 'Trial ends', 'Current period ends', 'Created', '']}>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-3">
                    <p className="text-sm font-bold">{s.restaurantName}</p>
                    <p className="text-[11px] text-ink-400">/{s.restaurantSlug} · <span className="capitalize">{s.restaurantStatus}</span></p>
                  </td>
                  <td className="px-3 py-3"><p className="text-sm font-semibold">{s.planName}</p><p className="font-mono text-[11px] text-ink-400">{s.planCode}</p></td>
                  <td className="tabular px-3 py-3 text-sm font-bold">{money(s.effectiveAmountMinor)}<span className="text-[10px] font-medium text-ink-400">/{s.billingCycle === 'yearly' ? 'yr' : 'mo'}</span>{s.amountMinor !== null && <span className="ml-1 rounded-full bg-ember-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">custom</span>}</td>
                  <td className="px-3 py-3"><Badge tone={subStatus(s.status).tone}>{subStatus(s.status).label}</Badge></td>
                  <td className="px-3 py-3 text-xs text-ink-500">{s.trialEndsAt ? dateTime(s.trialEndsAt) : <span className="text-ink-400">—</span>}</td>
                  <td className="px-3 py-3 text-xs text-ink-500">{s.currentPeriodEnd ? dateTime(s.currentPeriodEnd) : <span className="text-ink-400">—</span>}</td>
                  <td className="px-3 py-3 text-xs text-ink-500">{dateTime(s.createdAt)}</td>
                  <td className="px-3 py-3 text-right"><Button size="sm" variant="outline" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(s)}>Manage</Button></td>
                </tr>
              ))}
            </Table>
            <div className="flex flex-col items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800 sm:flex-row">
              <p>{total} subscription{total === 1 ? '' : 's'} · page {page} of {totalPages}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" icon={<ChevronLeft className="h-3.5 w-3.5" />} disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next<ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {editing && (
        <PricingModal
          restaurantId={editing.restaurantId}
          restaurantName={editing.restaurantName}
          restaurantSlug={editing.restaurantSlug}
          initial={{
            planId: editing.planId, planName: editing.planName, status: editing.status,
            amountMinor: editing.amountMinor, billingCycle: editing.billingCycle, currency: editing.currency,
            trialEndsAt: editing.trialEndsAt, currentPeriodEnd: editing.currentPeriodEnd, createdAt: editing.createdAt,
          }}
          onClose={() => setEditing(null)}
          onSaved={(message) => { setEditing(null); invalidate(); toast('Pricing updated', message); }}
        />
      )}
    </div>
  );
}

function PricingModal({ restaurantId, restaurantName, restaurantSlug, initial, onClose, onSaved }: {
  restaurantId: string; restaurantName: string; restaurantSlug: string; initial: PricingInitial | null;
  onClose: () => void; onSaved: (message: string) => void;
}) {
  const { toast } = useToast();
  const [planId, setPlanId] = useState(initial?.planId ?? '');
  const [status, setStatus] = useState(initial?.status ?? 'trialing');
  const [periodEnd, setPeriodEnd] = useState(toLocalInput(initial?.currentPeriodEnd));
  const [trialEnd, setTrialEnd] = useState(toLocalInput(initial?.trialEndsAt));
  const [saving, setSaving] = useState(false);
  const [billingCycle, setBillingCycle] = useState(initial?.billingCycle === 'yearly' ? 'yearly' : 'monthly');
  const [customPrice, setCustomPrice] = useState(initial?.amountMinor != null ? String(initial.amountMinor / 100) : '');
  const [newPlanName, setNewPlanName] = useState('');
  const [note, setNote] = useState('');
  const plansQuery = useQuery<Plan[]>({ queryKey: ['platform-plans'], queryFn: () => api('/api/platform/plans') });
  const plans = plansQuery.data ?? [];
  const selectedPlan = plans.find((p) => p.id === planId);
  const historyQuery = useQuery<PricingResponse>({
    queryKey: ['platform-pricing', restaurantId],
    queryFn: () => api(`/api/platform/restaurants/${restaurantId}/pricing`),
  });
  const history = historyQuery.data?.history ?? [];

  const save = async () => {
    const trimmedCustom = customPrice.trim();
    const amountMinor = trimmedCustom === '' ? null : toMinor(trimmedCustom);
    if (amountMinor !== null && (!Number.isFinite(amountMinor) || amountMinor < 0)) {
      toast('Invalid custom price', 'Enter the price in rupees, or leave it blank to use the plan catalogue price.', 'error');
      return;
    }
    if (!newPlanName.trim() && !planId) {
      toast('Select a plan', 'Pick a plan from the dropdown or type a new plan name.', 'error');
      return;
    }
    setSaving(true);
    try {
      const result = await api<PricingResponse>(`/api/platform/restaurants/${restaurantId}/pricing`, {
        method: 'PUT',
        body: {
          ...(newPlanName.trim() ? { planName: newPlanName.trim() } : { planId }),
          amountMinor,
          billingCycle,
          currency: initial?.currency || 'INR',
          status,
          currentPeriodEnd: fromLocalInput(periodEnd),
          trialEndsAt: fromLocalInput(trialEnd),
          note: note.trim() || undefined,
        },
      });
      const savedSub = result.subscription;
      const effective = savedSub ? money(savedSub.effectiveAmountMinor) : '';
      const cycleLabel = billingCycle === 'yearly' ? 'year' : 'month';
      onSaved(`${restaurantName} is now on ${newPlanName.trim() || selectedPlan?.name || initial?.planName || 'the selected plan'} at ${effective}/${cycleLabel} (${subStatus(status).label.toLowerCase()}). The owner can see this under Settings → Plan & billing.`);
    } catch (error) { toast('Could not update pricing', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Pricing · ${restaurantName}`} size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => void save()}>Save changes</Button></div>}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-ink-50 p-3 text-xs dark:bg-ink-950">
          <span className="text-ink-500">/{restaurantSlug}{initial?.createdAt ? ` · started ${dateTime(initial.createdAt)}` : ' · no plan assigned yet — saving creates the first subscription'}</span>
          {initial && <Badge tone={subStatus(initial.status).tone}>{subStatus(initial.status).label}</Badge>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Plan" hint={selectedPlan ? `${money(selectedPlan.priceMonthly)}/month · ${selectedPlan.priceYearly > 0 ? `${money(selectedPlan.priceYearly)}/year` : 'monthly only'}` : undefined}>
            <Select value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{!p.isActive ? ' (inactive)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="Subscription status" hint="Active subscriptions count towards MRR.">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {Object.entries(SUB_STATUS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Trial ends" hint="Leave blank for no trial end date."><Input type="datetime-local" value={trialEnd} onChange={(e) => setTrialEnd(e.target.value)} /></Field>
          <Field label="Current period ends" hint="When the paid period renews or expires."><Input type="datetime-local" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} /></Field>
          <Field label="Billing cycle"><Select value={billingCycle} onChange={(e) => setBillingCycle(e.target.value)}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></Select></Field>
          <Field label="Custom price for this restaurant (₹)" hint={`Leave blank to charge the catalogue price${selectedPlan ? ` (${money(selectedPlan.priceMonthly)}/month · ${money(selectedPlan.priceYearly)}/year)` : ''}.`}>
            <Input value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} inputMode="decimal" placeholder={selectedPlan ? String(selectedPlan.priceMonthly / 100) : 'e.g. 1999'} />
          </Field>
          <Field label="Or create a new plan by name (optional)" hint="Overrides the plan dropdown and creates the plan if it does not exist yet."><Input value={newPlanName} onChange={(e) => setNewPlanName(e.target.value)} placeholder="e.g. Growth Plus" /></Field>
          <Field label="Note for the pricing record (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Launch offer locked till Dec" /></Field>
        </div>

        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-400"><ScrollText className="h-3.5 w-3.5" /> Pricing history</p>
          {historyQuery.isPending ? (
            <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : history.length === 0 ? (
            <p className="rounded-xl bg-ink-50 p-3 text-xs text-ink-500 dark:bg-ink-950">No recorded pricing changes yet. Saving above creates the first record.</p>
          ) : (
            <div className="space-y-2">
              {history.map((entry) => (
                <div key={entry.id} className="rounded-xl border border-ink-100 p-3 text-xs dark:border-ink-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-ink-700 dark:text-ink-200">
                      {entry.oldPlanName ? `${entry.oldPlanName} → ` : ''}{entry.newPlanName ?? '—'}
                      {entry.newAmountMinor !== null && <span className="tabular"> · {money(entry.newAmountMinor)}/{entry.newBillingCycle === 'yearly' ? 'year' : 'month'}</span>}
                    </span>
                    <span className="text-ink-400">{dateTime(entry.createdAt)}</span>
                  </div>
                  <p className="mt-1 text-ink-500">
                    {entry.oldStatus && entry.oldStatus !== entry.newStatus ? `${subStatus(entry.oldStatus).label} → ${entry.newStatus ? subStatus(entry.newStatus).label : ''} · ` : ''}
                    {entry.changedByEmail ? `by ${entry.changedByEmail}` : 'by RestroOS support'}
                    {entry.note ? ` · “${entry.note}”` : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Saving writes a permanent pricing record, updates MRR immediately, notifies the restaurant owner in-app, and shows the new price under their Settings → Plan &amp; billing.</p>
      </div>
    </Modal>
  );
}

/* ---------------------------------- users --------------------------------- */
function UsersTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user: me } = useAuth();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const [managing, setManaging] = useState<PlatformUser | null>(null);
  const limit = 15;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => { setPage(1); }, [debounced, role]);

  const query = useQuery<UsersResponse>({
    queryKey: ['platform-users', debounced, role, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (debounced.trim()) params.set('q', debounced.trim());
      if (role) params.set('role', role);
      return api(`/api/platform/users?${params.toString()}`);
    },
  });
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const rows = query.data?.users ?? [];

  return (
    <div className="space-y-4">
      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email or phone…" className="pl-9" />
            </div>
            <Select value={role} onChange={(e) => setRole(e.target.value)} className="w-44" aria-label="Filter by role">
              <option value="">All roles</option>
              {USER_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </Select>
            {(search || role) && <Button size="sm" variant="ghost" onClick={() => { setSearch(''); setRole(''); }}>Clear</Button>}
          </div>
          <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>

        {query.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : query.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load users" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
        ) : rows.length === 0 ? (
          <div className="p-5"><EmptyState icon={<Users className="h-5 w-5" />} title={debounced || role ? 'No users match these filters' : 'No users yet'} description={debounced || role ? 'Try another search or role.' : 'Everyone who signs up for a restaurant or the platform appears here.'} /></div>
        ) : (
          <>
            <Table headers={['User', 'Roles', 'Restaurants', 'Status', 'Last login', 'Joined', '']}>
              {rows.map((u) => {
                const meta = userStatus(u.status);
                const roleCodes = Array.from(new Set(u.roles.map((r) => r.code)));
                return (
                  <tr key={u.id}>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ink-100 text-xs font-extrabold text-ink-600 dark:bg-ink-800 dark:text-ink-300">{initials(u.name || 'User')}</span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold">{u.name}{u.isPlatform && <Badge tone="ember" className="ml-1.5">Platform</Badge>}</p>
                          <p className="truncate text-[11px] text-ink-400">{u.email ?? u.phone ?? '—'}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        {roleCodes.length === 0 ? <span className="text-xs text-ink-400">—</span> : roleCodes.map((c) => <Badge key={c} tone={c === 'super_admin' ? 'ember' : c === 'owner' ? 'info' : 'neutral'}>{roleLabel(c)}</Badge>)}
                      </div>
                    </td>
                    <td className="max-w-[200px] px-3 py-3"><p className="truncate text-xs text-ink-500" title={u.restaurantNames.join(', ')}>{u.restaurantNames.length ? u.restaurantNames.join(', ') : <span className="text-ink-400">—</span>}</p></td>
                    <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                    <td className="px-3 py-3 text-xs text-ink-500">{u.lastLoginAt ? relativeTime(u.lastLoginAt) : <span className="text-ink-400">Never</span>}</td>
                    <td className="px-3 py-3 text-xs text-ink-500">{dateTime(u.createdAt)}</td>
                    <td className="px-3 py-3 text-right">
                      <Button size="sm" variant="outline" disabled={u.isPlatform || u.id === me?.id} onClick={() => setManaging(u)}>Manage</Button>
                    </td>
                  </tr>
                );
              })}
            </Table>
            <div className="flex flex-col items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800 sm:flex-row">
              <p>{total} user{total === 1 ? '' : 's'} · page {page} of {totalPages}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" icon={<ChevronLeft className="h-3.5 w-3.5" />} disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next<ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {managing && (
        <UserStatusModal
          target={managing}
          isSelf={managing.id === me?.id}
          onClose={() => setManaging(null)}
          onDone={(message) => { setManaging(null); void queryClient.invalidateQueries({ queryKey: ['platform-users'] }); void queryClient.invalidateQueries({ queryKey: ['platform-analytics'] }); toast('User status updated', message); }}
        />
      )}
    </div>
  );
}

function UserStatusModal({ target, isSelf, onClose, onDone }: { target: PlatformUser; isSelf: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const apply = async (status: 'active' | 'inactive' | 'suspended') => {
    setBusy(status);
    try {
      await api(`/api/platform/users/${target.id}/status`, { method: 'PATCH', body: { status } });
      onDone(`${target.name} is now ${userStatus(status).label.toLowerCase()}.${status !== 'active' ? ' Active sessions were revoked immediately.' : ''}`);
    } catch (error) { toast('Could not change user status', errMessage(error), 'error'); }
    finally { setBusy(null); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Manage ${target.name}`} size="md"
      footer={<Button variant="ghost" onClick={onClose}>Close</Button>}
    >
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ember-100 font-display text-sm font-black text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{initials(target.name || 'User')}</span>
          <div className="min-w-0">
            <p className="truncate text-sm font-extrabold">{target.name}</p>
            <p className="truncate text-xs text-ink-400">{target.email ?? target.phone ?? '—'}</p>
          </div>
          <Badge tone={userStatus(target.status).tone} className="ml-auto shrink-0">{userStatus(target.status).label}</Badge>
        </div>

        {(target.isPlatform || isSelf) ? (
          <p className="rounded-2xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
            {isSelf ? 'You cannot deactivate your own platform account.' : 'Platform administrators cannot be suspended or deactivated from here.'}
          </p>
        ) : (
          <div className="space-y-2">
            <p className="label">Set account status</p>
            <button type="button" disabled={target.status === 'active' || busy !== null} onClick={() => void apply('active')} className={cx('flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition disabled:opacity-50', target.status === 'active' ? 'border-mint-500 bg-mint-50 dark:bg-mint-900/20' : 'border-ink-200 hover:border-mint-400 dark:border-ink-700')}>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300">{busy === 'active' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <UserCheck className="h-4 w-4" />}</span>
              <span><span className="block text-sm font-extrabold">Active</span><span className="block text-[11px] text-ink-400">User can sign in and use RestroOS normally.</span></span>
            </button>
            <button type="button" disabled={target.status === 'inactive' || busy !== null} onClick={() => void apply('inactive')} className={cx('flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition disabled:opacity-50', target.status === 'inactive' ? 'border-ink-400 bg-ink-100 dark:bg-ink-800' : 'border-ink-200 hover:border-ink-400 dark:border-ink-700')}>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300">{busy === 'inactive' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <UserX className="h-4 w-4" />}</span>
              <span><span className="block text-sm font-extrabold">Inactive</span><span className="block text-[11px] text-ink-400">Soft-disabled account. Existing sessions are revoked.</span></span>
            </button>
            <button type="button" disabled={target.status === 'suspended' || busy !== null} onClick={() => void apply('suspended')} className={cx('flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition disabled:opacity-50', target.status === 'suspended' ? 'border-rose-500 bg-rose-50 dark:bg-rose-900/20' : 'border-ink-200 hover:border-rose-400 dark:border-ink-700')}>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">{busy === 'suspended' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}</span>
              <span><span className="block text-sm font-extrabold">Suspended</span><span className="block text-[11px] text-ink-400">Blocks sign-in immediately and revokes active sessions.</span></span>
            </button>
          </div>
        )}
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] text-ink-500 dark:bg-ink-950">Status changes are audit-logged as platform actions. To suspend an entire restaurant, use the Restaurants tab instead.</p>
      </div>
    </Modal>
  );
}

/* --------------------------------- tickets -------------------------------- */
function TicketsTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [managing, setManaging] = useState<SupportTicket | null>(null);
  const limit = 15;

  useEffect(() => { setPage(1); }, [status, priority]);

  const query = useQuery<TicketsResponse>({
    queryKey: ['platform-tickets', status, priority, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (status) params.set('status', status);
      if (priority) params.set('priority', priority);
      return api(`/api/platform/tickets?${params.toString()}`);
    },
  });
  const assignees = useQuery<UsersResponse>({ queryKey: ['platform-users', 'assignees'], queryFn: () => api('/api/platform/users?page=1&limit=100') });
  const assigneeList = useMemo(() => (assignees.data?.users ?? []).filter((u) => u.isPlatform || u.status === 'active'), [assignees.data]);
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const rows = query.data?.tickets ?? [];

  return (
    <div className="space-y-4">
      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-36" aria-label="Filter by ticket status">
              <option value="">All statuses</option>
              {Object.entries(TICKET_STATUS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
            <Select value={priority} onChange={(e) => setPriority(e.target.value)} className="w-36" aria-label="Filter by priority">
              <option value="">All priorities</option>
              {Object.entries(TICKET_PRIORITY).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
            {(status || priority) && <Button size="sm" variant="ghost" onClick={() => { setStatus(''); setPriority(''); }}>Clear</Button>}
          </div>
          <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>

        {query.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : query.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load support tickets" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
        ) : rows.length === 0 ? (
          <div className="p-5"><EmptyState icon={<LifeBuoy className="h-5 w-5" />} title={status || priority ? 'No tickets match these filters' : 'No support tickets'} description={status || priority ? 'Try clearing the filters.' : 'Tickets raised by restaurants from their support page will show up here.'} /></div>
        ) : (
          <>
            <Table headers={['Ticket', 'Restaurant', 'Priority', 'Status', 'Opened by', 'Assignee', 'Updated', '']}>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td className="max-w-[320px] px-3 py-3">
                    <p className="truncate text-sm font-bold">{t.subject}</p>
                    <p className="truncate text-[11px] text-ink-400">{t.body || 'No description'}</p>
                  </td>
                  <td className="px-3 py-3 text-xs text-ink-600 dark:text-ink-300">{t.restaurantName ?? <span className="text-ink-400">—</span>}</td>
                  <td className="px-3 py-3"><Badge tone={ticketPriority(t.priority).tone}>{ticketPriority(t.priority).label}</Badge></td>
                  <td className="px-3 py-3"><Badge tone={ticketStatus(t.status).tone}>{ticketStatus(t.status).label}</Badge></td>
                  <td className="px-3 py-3 text-xs text-ink-500">{t.openedByName ?? '—'}</td>
                  <td className="px-3 py-3 text-xs text-ink-500">{t.assigneeName ?? <span className="text-ink-400">Unassigned</span>}</td>
                  <td className="px-3 py-3 text-xs text-ink-500" title={dateTime(t.updatedAt)}>{relativeTime(t.updatedAt)}</td>
                  <td className="px-3 py-3 text-right"><Button size="sm" variant="outline" onClick={() => setManaging(t)}>Manage</Button></td>
                </tr>
              ))}
            </Table>
            <div className="flex flex-col items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-500 dark:border-ink-800 sm:flex-row">
              <p>{total} ticket{total === 1 ? '' : 's'} · page {page} of {totalPages}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" icon={<ChevronLeft className="h-3.5 w-3.5" />} disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next<ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {managing && (
        <TicketModal
          ticket={managing}
          assignees={assigneeList}
          onClose={() => setManaging(null)}
          onSaved={(message) => { setManaging(null); void queryClient.invalidateQueries({ queryKey: ['platform-tickets'] }); void queryClient.invalidateQueries({ queryKey: ['platform-analytics'] }); toast('Ticket updated', message); }}
        />
      )}
    </div>
  );
}

function TicketModal({ ticket, assignees, onClose, onSaved }: { ticket: SupportTicket; assignees: PlatformUser[]; onClose: () => void; onSaved: (message: string) => void }) {
  const { toast } = useToast();
  const [status, setStatus] = useState(ticket.status);
  const [priority, setPriority] = useState(ticket.priority);
  const [assigneeId, setAssigneeId] = useState(ticket.assigneeId ?? '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/platform/tickets/${ticket.id}`, { method: 'PATCH', body: { status, priority, assigneeId: assigneeId || null } });
      onSaved(`“${ticket.subject}” is now ${ticketStatus(status).label.toLowerCase()} · ${ticketPriority(priority).label.toLowerCase()} priority.`);
    } catch (error) { toast('Could not update ticket', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title={`Ticket · ${ticket.subject}`} size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => void save()}>Save changes</Button></div>}
    >
      <div className="space-y-4">
        <div className="rounded-2xl bg-ink-50 p-4 text-sm dark:bg-ink-950">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-400">{ticket.restaurantName ?? 'Platform'} · opened by {ticket.openedByName ?? 'unknown'} · {dateTime(ticket.createdAt)}</p>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed text-ink-700 dark:text-ink-200">{ticket.body || 'No description provided.'}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {Object.entries(TICKET_STATUS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
              {Object.entries(TICKET_PRIORITY).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Assignee">
            <Select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">Unassigned</option>
              {assignees.map((u) => <option key={u.id} value={u.id}>{u.name}{u.isPlatform ? ' · Platform' : ''}</option>)}
            </Select>
          </Field>
        </div>
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] text-ink-500 dark:bg-ink-950">Resolving or closing a ticket removes it from the open count on your overview. All changes are audit-logged.</p>
      </div>
    </Modal>
  );
}

/* ------------------------------ announcements ----------------------------- */
function AnnouncementsTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const query = useQuery<Announcement[]>({ queryKey: ['platform-announcements'], queryFn: () => api('/api/platform/announcements') });
  const rows = query.data ?? [];

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Platform announcements</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">Broadcast product news, maintenance windows and playbooks to restaurant teams. Published announcements land in every recipient’s RestroOS notification inbox instantly.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
          <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New announcement</Button>
        </div>
      </Card>

      {query.isPending ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 w-full" />)}</div>
      ) : query.isError ? (
        <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load announcements" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
      ) : rows.length === 0 ? (
        <Card><EmptyState icon={<Megaphone className="h-5 w-5" />} title="No announcements yet" description="Publish your first announcement to share a product update, new feature or scheduled maintenance with restaurant teams." action={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New announcement</Button>} /></Card>
      ) : (
        <div className="space-y-3">
          {rows.map((a) => {
            const aud = AUDIENCE[a.audience] ?? { label: statusLabel(a.audience), tone: 'neutral' as BadgeTone };
            return (
              <Card key={a.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Megaphone className="h-5 w-5" /></span>
                    <div>
                      <p className="font-display text-base font-extrabold leading-tight">{a.title}</p>
                      <p className="mt-0.5 text-[11px] text-ink-400">{a.createdByName ? `By ${a.createdByName} · ` : ''}Created {dateTime(a.createdAt)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={aud.tone}>{aud.label}</Badge>
                    <Badge tone={a.publishedAt ? 'success' : 'neutral'}>{a.publishedAt ? 'Published' : 'Draft'}</Badge>
                  </div>
                </div>
                <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-ink-600 dark:text-ink-300">{a.body}</p>
                {a.publishedAt && <p className="mt-3 text-[11px] text-ink-400">Published {dateTime(a.publishedAt)} · delivered to {aud.label.toLowerCase()} in-app</p>}
              </Card>
            );
          })}
        </div>
      )}

      {createOpen && (
        <AnnouncementModal
          onClose={() => setCreateOpen(false)}
          onSaved={(title, delivered, published) => {
            setCreateOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['platform-announcements'] });
            toast(published ? 'Announcement published' : 'Announcement saved as draft', published ? `“${title}” was delivered to ${delivered} recipient${delivered === 1 ? '' : 's'}.` : `“${title}” is stored as a draft and has not been sent.`);
          }}
        />
      )}
    </div>
  );
}

function AnnouncementModal({ onClose, onSaved }: { onClose: () => void; onSaved: (title: string, delivered: number, published: boolean) => void }) {
  const { toast } = useToast();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<'all' | 'owners' | 'staff'>('all');
  const [publishNow, setPublishNow] = useState(true);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (title.trim().length < 2) { toast('Title is required', 'Give the announcement a clear headline.', 'error'); return; }
    if (body.trim().length < 2) { toast('Message is required', 'Write the announcement body.', 'error'); return; }
    setSaving(true);
    try {
      const result = await api<{ delivered: number }>('/api/platform/announcements', { method: 'POST', body: { title: title.trim(), body: body.trim(), audience, publishNow } });
      onSaved(title.trim(), result.delivered, publishNow);
    } catch (error) { toast('Could not create announcement', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open onClose={onClose} title="New announcement" size="lg"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={saving} icon={publishNow ? <Rocket className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />} onClick={() => void save()}>{publishNow ? 'Publish announcement' : 'Save as draft'}</Button></div>}
    >
      <div className="space-y-4">
        <Field label="Headline"><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. New: AI demand forecasting for your kitchen" maxLength={160} autoFocus /></Field>
        <Field label="Message" hint="Plain text. Keep it short and actionable — it is delivered as an in-app notification."><Textarea rows={7} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What's new, why it matters and what restaurants should do next…" maxLength={4000} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Audience">
            <Select value={audience} onChange={(e) => setAudience(e.target.value as typeof audience)}>
              <option value="all">Everyone — owners and staff</option>
              <option value="owners">Owners only</option>
              <option value="staff">Staff only (non-owners)</option>
            </Select>
          </Field>
          <div className="rounded-2xl border border-ink-100 p-3 dark:border-ink-800">
            <Toggle checked={publishNow} onChange={setPublishNow} label="Publish immediately" description={publishNow ? 'Recipients are notified as soon as you save.' : 'Saved as a draft — no notifications are sent.'} />
          </div>
        </div>
        <p className="rounded-2xl bg-ink-50 p-3 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-950">Announcements are delivered in-app to active users only (up to 500 recipients per publish) and are recorded in the platform activity log.</p>
      </div>
    </Modal>
  );
}

/* --------------------------------- activity -------------------------------- */
function ActivityTab() {
  const [action, setAction] = useState('');
  const [debouncedAction, setDebouncedAction] = useState('');
  const [restaurantId, setRestaurantId] = useState('');
  const [limit, setLimit] = useState(50);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedAction(action), 350);
    return () => window.clearTimeout(timer);
  }, [action]);

  const restaurants = useQuery<RestaurantsResponse>({ queryKey: ['platform-restaurants', 'activity-filter'], queryFn: () => api('/api/platform/restaurants?page=1&limit=100') });
  const query = useQuery<ActivityRow[]>({
    queryKey: ['platform-activity', debouncedAction, restaurantId, limit],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (debouncedAction.trim()) params.set('action', debouncedAction.trim());
      if (restaurantId) params.set('restaurantId', restaurantId);
      return api(`/api/platform/activity?${params.toString()}`);
    },
  });
  const rows = query.data ?? [];

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-1 flex-wrap items-end gap-2">
          <Field label="Action contains" className="min-w-[200px] flex-1 sm:max-w-xs">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <Input value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. platform.restaurant, order.status, auth.login" className="pl-9" />
            </div>
          </Field>
          <Field label="Restaurant" className="w-56">
            <Select value={restaurantId} onChange={(e) => setRestaurantId(e.target.value)}>
              <option value="">All restaurants</option>
              {(restaurants.data?.restaurants ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
          <Field label="Show" className="w-28">
            <Select value={String(limit)} onChange={(e) => setLimit(Number(e.target.value))}>
              {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n} events</option>)}
            </Select>
          </Field>
          {(action || restaurantId) && <Button size="sm" variant="ghost" className="mb-0.5" onClick={() => { setAction(''); setRestaurantId(''); }}>Clear</Button>}
        </div>
        <Button size="sm" variant="outline" className="mb-0.5" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
      </Card>

      {query.isPending ? (
        <div className="space-y-2">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : query.isError ? (
        <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load activity" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
      ) : rows.length === 0 ? (
        <Card><EmptyState icon={<Activity className="h-5 w-5" />} title="No activity found" description="Audit events across every restaurant and the platform appear here as actions happen." /></Card>
      ) : (
        <Card className="p-0 sm:p-0">
          <ul className="divide-y divide-ink-100 dark:divide-ink-800">
            {rows.map((a) => {
              const before = jsonPreview(a.before);
              const after = jsonPreview(a.after);
              return (
                <li key={a.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:gap-4">
                  <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-xl text-xs font-extrabold', a.actorType === 'platform' ? 'bg-ember-100 text-ember-700 dark:bg-ember-900/40 dark:text-ember-300' : a.actorType === 'system' ? 'bg-ink-100 text-ink-500 dark:bg-ink-800' : 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300')}>{initials(a.actorName || 'System')}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-bold">{a.actorName}</span>
                      <span className="text-xs text-ink-400">{a.actorEmail ?? ''}</span>
                      {a.actorType && <Badge tone={a.actorType === 'platform' ? 'ember' : a.actorType === 'customer' ? 'info' : 'neutral'}>{a.actorType}</Badge>}
                    </div>
                    <p className="mt-1 text-sm text-ink-700 dark:text-ink-200">
                      <span className="font-mono text-xs font-bold text-ember-700 dark:text-ember-300">{a.action}</span>
                      {a.entity && <span className="text-ink-400"> on {a.entity}{a.entityId ? <span className="font-mono text-[10px]"> {a.entityId.slice(0, 8)}…</span> : null}</span>}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-400">
                      {a.restaurantName && <span className="inline-flex items-center gap-1"><Building2 className="h-3 w-3" />{a.restaurantName}{a.branchCode ? ` · ${a.branchCode}` : ''}</span>}
                      {a.ip && <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" />{a.ip}</span>}
                      <span className="inline-flex items-center gap-1" title={dateTime(a.createdAt)}><Clock className="h-3 w-3" />{relativeTime(a.createdAt)} · {dateTime(a.createdAt)}</span>
                    </div>
                    {(before || after) && (
                      <details className="mt-1.5 text-[11px]">
                        <summary className="cursor-pointer select-none font-semibold text-ink-500 hover:text-ember-600">View change details</summary>
                        <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
                          {before && <div className="rounded-xl bg-ink-50 p-2 dark:bg-ink-950"><p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-ink-400">Before</p><p className="break-all font-mono text-[10px] leading-relaxed text-ink-600 dark:text-ink-300">{before}</p></div>}
                          {after && <div className="rounded-xl bg-mint-50 p-2 dark:bg-mint-950/30"><p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-ink-400">After</p><p className="break-all font-mono text-[10px] leading-relaxed text-ink-600 dark:text-ink-300">{after}</p></div>}
                        </div>
                      </details>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {rows.length >= limit && <p className="border-t border-ink-100 px-4 py-3 text-center text-[11px] text-ink-400 dark:border-ink-800">Showing the latest {rows.length} events. Use the action or restaurant filters to narrow down the audit trail.</p>}
        </Card>
      )}
    </div>
  );
}
