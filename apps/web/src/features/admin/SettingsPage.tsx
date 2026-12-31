import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2, Check, CreditCard, Crosshair, Globe2, IndianRupee, Landmark, Lock, Mail, MapPin, MessageCircle, Percent,
  Plug, ReceiptText, RefreshCw, Save, Send, ShieldAlert, ShieldCheck, Smartphone, Store, Wallet,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Table, Toggle, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, relativeTime } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
interface Profile {
  id: string; name: string; slug: string; legalName: string | null; gstin: string | null; currency: string;
  timezone: string; locale: string; logoUrl: string | null; phone: string | null; email: string | null;
  address: { line1?: string; city?: string; state?: string; pincode?: string } | null; status: string;
}
interface TaxConfig {
  id: string; branch_id: string | null; name: string; rate_bps: number; applies_to: string; inclusive: boolean; active: boolean; created_at: string;
}
interface Integration {
  provider: 'whatsapp' | 'payment' | 'email' | 'sms';
  enabled: boolean; configured: boolean; config: Record<string, unknown>;
}
interface GeofenceConfig {
  id?: string; latitude: number; longitude: number; radiusMeters: number; graceMeters: number; enabled: boolean;
  requireForQr: boolean; requireForKiosk: boolean; riskThreshold: number; updatedAt?: string;
}
interface GeoConfigResponse { configs: GeofenceConfig[]; config: GeofenceConfig | null }
interface SuspiciousItem {
  id: string; kind: string; subject: string | null; details: Record<string, unknown>; severity: number;
  resolved: boolean; branchId: string | null; branchName: string | null; createdAt: string;
}
interface SuspiciousResponse { total: number; summary: { total: number; unresolved: number; highSeverity: number; avgSeverity: number }; items: SuspiciousItem[] }

const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney'];
const CURRENCIES = ['INR', 'USD', 'AED', 'GBP', 'EUR', 'SGD', 'AUD'];
const LOCALES = [{ code: 'en', label: 'English' }, { code: 'hi', label: 'हिन्दी (Hindi)' }, { code: 'mr', label: 'मराठी (Marathi)' }];
const APPLIES_TO = ['all', 'food', 'beverages', 'alcohol', 'takeaway', 'delivery'];

const PROVIDERS: { id: Integration['provider']; name: string; description: string; icon: React.ReactNode; fields: { key: string; label: string; placeholder: string; secret?: boolean; optional?: boolean }[]; note: string }[] = [
  {
    id: 'whatsapp', name: 'WhatsApp Business', icon: <MessageCircle className="h-5 w-5" />,
    description: 'Send order updates, reservation alerts and campaigns on WhatsApp.',
    fields: [
      { key: 'baseUrl', label: 'API base URL', placeholder: 'https://graph.facebook.com/v20.0', optional: true },
      { key: 'phoneNumberId', label: 'Phone number ID', placeholder: '123456789012345' },
      { key: 'token', label: 'Access token', placeholder: 'Paste your WhatsApp Cloud API token', secret: true },
    ],
    note: 'Uses the WhatsApp Cloud API message endpoint. Leaving the base URL empty uses the default Graph API URL.',
  },
  {
    id: 'payment', name: 'Payment gateway', icon: <Wallet className="h-5 w-5" />,
    description: 'Collect UPI, card and wallet payments online at checkout and via payment links.',
    fields: [
      { key: 'apiUrl', label: 'Gateway charge endpoint', placeholder: 'https://api.yourgateway.com/charges' },
      { key: 'token', label: 'Secret key', placeholder: 'Paste your gateway secret key', secret: true },
    ],
    note: 'RestroOS never stores raw card data. The gateway endpoint receives only an amount, currency, reference and token.',
  },
  {
    id: 'email', name: 'Email (SMTP relay / API)', icon: <Mail className="h-5 w-5" />,
    description: 'Send invoices, daily summaries and marketing campaigns by email.',
    fields: [
      { key: 'apiUrl', label: 'Email send endpoint', placeholder: 'https://api.youremailprovider.com/send' },
      { key: 'from', label: 'From address', placeholder: 'billing@yourrestaurant.com', optional: true },
      { key: 'token', label: 'API key', placeholder: 'Paste your email API key', secret: true },
    ],
    note: 'The endpoint receives { to, subject, text, from } as JSON.',
  },
  {
    id: 'sms', name: 'SMS gateway', icon: <Smartphone className="h-5 w-5" />,
    description: 'Send transactional SMS for OTPs, order status and reservations.',
    fields: [
      { key: 'apiUrl', label: 'SMS send endpoint', placeholder: 'https://api.yoursmsgateway.com/send' },
      { key: 'sender', label: 'Sender ID', placeholder: 'e.g. RESTRO', optional: true },
      { key: 'token', label: 'API key', placeholder: 'Paste your SMS API key', secret: true },
    ],
    note: 'The endpoint receives { to, message, sender } as JSON.',
  },
];

/* ================================== page ================================== */
export default function SettingsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { hasPerm, activeBranchId, branches, me } = useAuth();
  const canPerm = hasPerm('settings.manage');
  const canGeo = hasPerm('geo.manage');
  const canReport = hasPerm('report.view');
  const canBilling = (me?.user.roles.includes('owner') ?? false) || hasPerm('billing.view');
  const tabs = useMemo(() => [
    { id: 'profile', label: 'Restaurant profile', icon: <Building2 className="h-4 w-4" /> },
    { id: 'taxes', label: 'Taxes', icon: <Percent className="h-4 w-4" /> },
    { id: 'integrations', label: 'Integrations', icon: <Plug className="h-4 w-4" /> },
    ...(canBilling ? [{ id: 'billing', label: 'Plan & billing', icon: <CreditCard className="h-4 w-4" /> }] : []),
    ...(canGeo ? [{ id: 'geo', label: 'Geo-fence & shield', icon: <ShieldCheck className="h-4 w-4" /> }] : []),
  ], [canGeo, canBilling]);
  const [tab, setTab] = useState('profile');
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';

  return (
    <>
      <PageHeader title="Settings" subtitle="Restaurant details, taxes, messaging & payment integrations, and location verification rules." />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>
      {tab === 'profile' && <ProfileTab canEdit={canPerm} />}
      {tab === 'taxes' && <TaxesTab canEdit={canPerm} />}
      {tab === 'integrations' && <IntegrationsTab canEdit={canPerm} />}
      {tab === 'billing' && canBilling && <BillingTab />}
      {tab === 'geo' && canGeo && <GeoTab branchName={branchName} canReport={canReport} toast={toast} />}
      {tab === 'integrations' && !canPerm && (
        <p className="mt-3 text-xs text-ink-400">Signed in as {me?.user.name} — only owners and managers can change integrations.</p>
      )}
    </>
  );
}

/* ----------------------------- plan & billing ------------------------------ */

interface OwnerSubscription {
  id: string; planId: string; planCode: string; planName: string; status: string;
  amountMinor: number | null; billingCycle: string; currency: string; effectiveAmountMinor: number | null;
  priceMonthly: number; priceYearly: number;
  trialEndsAt: string | null; currentPeriodStart: string | null; currentPeriodEnd: string | null;
  createdAt: string; updatedAt: string | null;
}
interface OwnerPricingEntry {
  id: string; action: string;
  oldPlanName: string | null; newPlanName: string | null;
  oldAmountMinor: number | null; newAmountMinor: number | null;
  oldBillingCycle: string | null; newBillingCycle: string | null;
  oldStatus: string | null; newStatus: string | null;
  note: string | null; createdAt: string;
}
interface OwnerBillingResponse { subscription: OwnerSubscription | null; history: OwnerPricingEntry[] }

const BILLING_STATUS: Record<string, { label: string; tone: 'info' | 'success' | 'warning' | 'neutral' | 'danger' }> = {
  trialing: { label: 'Trial', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Past due', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'danger' },
};

function BillingTab() {
  const query = useQuery<OwnerBillingResponse>({
    queryKey: ['restaurant-billing'],
    queryFn: () => api('/api/restaurant/billing/subscription'),
  });

  if (query.isPending) return <div className="grid gap-4 lg:grid-cols-3">{[0, 1].map((i) => <Skeleton key={i} className="h-48 w-full" />)}</div>;
  if (query.isError) {
    return <Card><EmptyState icon={<CreditCard className="h-5 w-5" />} title="Could not load your plan" description={(query.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  }

  const sub = query.data?.subscription ?? null;
  const history = query.data?.history ?? [];
  const statusMeta = sub ? (BILLING_STATUS[sub.status] ?? { label: sub.status, tone: 'neutral' as const }) : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Your RestroOS plan"
          subtitle="Set by the RestroOS team for your restaurant. To change your plan or price, contact RestroOS support."
          action={sub && statusMeta ? <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge> : undefined}
        />
        {sub ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl bg-ink-50 p-4 dark:bg-ink-800/50">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Current plan</p>
                <p className="mt-1 font-display text-2xl font-extrabold text-ink-900 dark:text-white">{sub.planName}</p>
                <p className="mt-0.5 text-xs text-ink-500">Plan catalogue: {money(sub.priceMonthly)}/month · {money(sub.priceYearly)}/year</p>
              </div>
              <div className="text-right">
                <p className="tabular font-display text-3xl font-extrabold text-ink-900 dark:text-white">{money(sub.effectiveAmountMinor ?? 0)}<span className="text-sm font-bold text-ink-400">/{sub.billingCycle === 'yearly' ? 'year' : 'month'}</span></p>
                {sub.amountMinor !== null && <p className="mt-1 text-[11px] font-semibold text-ember-600 dark:text-ember-300">Custom price set for your restaurant</p>}
              </div>
            </div>
            <div className="grid gap-3 text-sm sm:grid-cols-3">
              <div className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Trial ends</p>
                <p className="mt-1 font-semibold text-ink-800 dark:text-ink-100">{sub.trialEndsAt ? dateTime(sub.trialEndsAt) : 'No trial'}</p>
              </div>
              <div className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Current period</p>
                <p className="mt-1 font-semibold text-ink-800 dark:text-ink-100">{sub.currentPeriodStart ? dateTime(sub.currentPeriodStart) : '—'}</p>
              </div>
              <div className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Period ends</p>
                <p className="mt-1 font-semibold text-ink-800 dark:text-ink-100">{sub.currentPeriodEnd ? dateTime(sub.currentPeriodEnd) : '—'}</p>
              </div>
            </div>
          </div>
        ) : (
          <EmptyState icon={<CreditCard className="h-5 w-5" />} title="No plan assigned yet" description="Your restaurant is not on a paid RestroOS plan yet. Contact RestroOS support and the team will set your plan and price here — it will appear on this page right away." />
        )}
      </Card>

      {history.length > 0 && (
        <Card>
          <CardHeader title="Pricing history" subtitle="Every plan or price change made by RestroOS support, newest first." />
          <div className="space-y-2">
            {history.map((entry) => (
              <div key={entry.id} className="rounded-xl border border-ink-100 p-3 text-sm dark:border-ink-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-ink-800 dark:text-ink-100">
                    {entry.oldPlanName ? `${entry.oldPlanName} → ` : ''}{entry.newPlanName ?? 'Plan updated'}
                    {entry.newAmountMinor !== null && <span className="tabular"> · {money(entry.newAmountMinor)}/{entry.newBillingCycle === 'yearly' ? 'year' : 'month'}</span>}
                  </p>
                  <span className="text-xs text-ink-400">{dateTime(entry.createdAt)}</span>
                </div>
                {(entry.oldStatus && entry.oldStatus !== entry.newStatus) || entry.note ? (
                  <p className="mt-1 text-xs text-ink-500">
                    {entry.oldStatus && entry.oldStatus !== entry.newStatus ? `${BILLING_STATUS[entry.oldStatus]?.label ?? entry.oldStatus} → ${entry.newStatus ? (BILLING_STATUS[entry.newStatus]?.label ?? entry.newStatus) : ''}` : ''}
                    {entry.note ? `${entry.oldStatus && entry.oldStatus !== entry.newStatus ? ' · ' : ''}“${entry.note}”` : ''}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

/* ------------------------------- profile tab ------------------------------- */
function ProfileTab({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const profile = useQuery<Profile>({ queryKey: ['restaurant-profile'], queryFn: () => api('/api/restaurant/profile') });
  const [form, setForm] = useState({ name: '', legalName: '', gstin: '', logoUrl: '', phone: '', email: '', line1: '', city: '', state: '', pincode: '', currency: 'INR', timezone: 'Asia/Kolkata', locale: 'en' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!profile.data) return;
    const p = profile.data; const a = p.address ?? {};
    setForm({
      name: p.name ?? '', legalName: p.legalName ?? '', gstin: p.gstin ?? '', logoUrl: p.logoUrl ?? '', phone: p.phone ?? '', email: p.email ?? '',
      line1: a.line1 ?? '', city: a.city ?? '', state: a.state ?? '', pincode: a.pincode ?? '',
      currency: p.currency ?? 'INR', timezone: p.timezone ?? 'Asia/Kolkata', locale: p.locale ?? 'en',
    });
  }, [profile.data]);

  const save = async () => {
    if (form.name.trim().length < 2) { toast('Restaurant name is required', 'Enter the name guests see on menus and invoices.', 'error'); return; }
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) { toast('Invalid email', 'Enter a valid contact email or leave it blank.', 'error'); return; }
    if (form.logoUrl.trim() && !/^https?:\/\/\S+$/i.test(form.logoUrl.trim())) { toast('Invalid logo URL', 'Use a full https:// image link or leave it blank.', 'error'); return; }
    const address = Object.fromEntries(Object.entries({ line1: form.line1.trim(), city: form.city.trim(), state: form.state.trim(), pincode: form.pincode.trim() }).filter(([, v]) => v));
    setSaving(true);
    try {
      await api('/api/restaurant/profile', {
        method: 'PATCH',
        body: {
          name: form.name.trim(), legalName: form.legalName.trim() || null, gstin: form.gstin.trim().toUpperCase() || null,
          logoUrl: form.logoUrl.trim() || null, phone: form.phone.trim() || null, email: form.email.trim().toLowerCase() || null,
          address, currency: form.currency, timezone: form.timezone, locale: form.locale,
        },
      });
      toast('Restaurant profile saved', 'Your details now appear on menus, invoices and receipts.');
      void queryClient.invalidateQueries({ queryKey: ['restaurant-profile'] });
    } catch (error) { toast('Could not save profile', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSaving(false); }
  };

  if (profile.isPending) return <div className="grid gap-4 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-64 w-full" />)}</div>;
  if (profile.isError) return <Card><EmptyState icon={<Building2 className="h-5 w-5" />} title="Could not load your restaurant profile" description={(profile.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void profile.refetch()}>Retry</Button>} /></Card>;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader title="Restaurant details" subtitle="Shown on QR menus, the kiosk, invoices and guest notifications." action={<Badge tone={profile.data?.status === 'approved' ? 'success' : 'warning'}>{profile.data?.status ?? 'unknown'}</Badge>} />
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Restaurant name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={!canEdit} maxLength={120} /></Field>
            <Field label="Legal / registered name"><Input value={form.legalName} onChange={(e) => setForm({ ...form, legalName: e.target.value })} disabled={!canEdit} placeholder="e.g. Spice Route Hospitality Pvt Ltd" maxLength={200} /></Field>
            <Field label="GSTIN" hint="Printed on tax invoices."><Input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} disabled={!canEdit} placeholder="27ABCDE1234F1Z5" maxLength={20} className="font-mono uppercase" /></Field>
            <Field label="Contact phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} disabled={!canEdit} placeholder="+9122…" /></Field>
            <Field label="Contact email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} disabled={!canEdit} placeholder="hello@restaurant.com" /></Field>
            <Field label="Logo URL" hint="Square image works best."><Input value={form.logoUrl} onChange={(e) => setForm({ ...form, logoUrl: e.target.value })} disabled={!canEdit} placeholder="https://…" /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Currency">
              <Select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} disabled={!canEdit}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
            </Field>
            <Field label="Timezone">
              <Select value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} disabled={!canEdit}>{TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}</Select>
            </Field>
            <Field label="Default menu language">
              <Select value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value })} disabled={!canEdit}>{LOCALES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}</Select>
            </Field>
          </div>
          <div>
            <p className="label">Registered address</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input value={form.line1} onChange={(e) => setForm({ ...form, line1: e.target.value })} disabled={!canEdit} placeholder="Street / building" className="sm:col-span-2" />
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} disabled={!canEdit} placeholder="City" />
              <div className="grid grid-cols-2 gap-3">
                <Input value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} disabled={!canEdit} placeholder="State" />
                <Input value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value })} disabled={!canEdit} placeholder="PIN code" maxLength={10} />
              </div>
            </div>
          </div>
          {canEdit && <div className="flex justify-end"><Button loading={saving} icon={<Save className="h-4 w-4" />} onClick={() => void save()}>Save profile</Button></div>}
        </div>
      </Card>

      <div className="space-y-4">
        <Card>
          <div className="flex items-center gap-3">
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Store className="h-6 w-6" /></span>
            <div><p className="text-xs font-bold uppercase tracking-wide text-ink-400">Restaurant URL</p><p className="font-mono text-sm font-bold">/r/{profile.data?.slug}</p></div>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-ink-500">Guest-facing pages such as table menus, order tracking and public invoices all pull branding from this profile. The slug is fixed when your account is created.</p>
        </Card>
        <Card>
          <p className="font-display text-base font-extrabold">Where each setting applies</p>
          <ul className="mt-3 space-y-2.5 text-xs text-ink-500">
            <li className="flex gap-2"><ReceiptText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember-500" /><span><strong className="text-ink-700 dark:text-ink-200">GSTIN &amp; address</strong> are printed on invoices, credit notes and export reports.</span></li>
            <li className="flex gap-2"><Globe2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember-500" /><span><strong className="text-ink-700 dark:text-ink-200">Language</strong> sets the default menu language; guests can still switch between English, Hindi and Marathi.</span></li>
            <li className="flex gap-2"><Landmark className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember-500" /><span><strong className="text-ink-700 dark:text-ink-200">Tax rates &amp; service charge</strong> are configured per outlet under Branches.</span></li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

/* -------------------------------- taxes tab -------------------------------- */
function TaxesTab({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId } = useAuth();
  const list = useQuery<TaxConfig[]>({
    queryKey: ['tax-configs', activeBranchId],
    queryFn: () => api('/api/restaurant/tax-configurations'),
  });
  const [draft, setDraft] = useState({ name: 'GST', rate: '5', appliesTo: 'all', inclusive: false });
  const [saving, setSaving] = useState(false);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['tax-configs'] });

  const add = async () => {
    if (draft.name.trim().length < 2) { toast('Name is required', 'e.g. GST, Service tax, Packing charge.', 'error'); return; }
    const rate = Number(draft.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 50) { toast('Invalid rate', 'Enter a tax rate between 0% and 50%.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/restaurant/tax-configurations', { method: 'POST', body: { name: draft.name.trim(), rateBps: Math.round(rate * 100), appliesTo: draft.appliesTo, inclusive: draft.inclusive, branchId: activeBranchId ?? null } });
      toast('Tax rule added', `${draft.name.trim()} at ${rate}%`);
      setDraft({ name: 'GST', rate: '5', appliesTo: 'all', inclusive: false });
      invalidate();
    } catch (error) { toast('Could not add tax rule', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSaving(false); }
  };
  const toggle = async (row: TaxConfig) => {
    try {
      await api(`/api/restaurant/tax-configurations/${row.id}`, { method: 'PATCH', body: { active: !row.active } });
      toast(row.active ? 'Tax rule paused' : 'Tax rule activated', row.name);
      invalidate();
    } catch (error) { toast('Could not update tax rule', error instanceof Error ? error.message : 'Please try again.', 'error'); }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="p-0 sm:p-0 lg:col-span-2">
        <div className="p-5 pb-3"><p className="font-display text-base font-extrabold">Named tax rules</p><p className="text-xs text-ink-400">Reusable tax definitions for reporting and invoices (e.g. GST 5% on food, 18% on alcohol).</p></div>
        {list.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          : (list.data ?? []).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<Percent className="h-5 w-5" />} title="No named tax rules yet" description="Add a rule on the right to document the taxes that apply at your restaurant." /></div>
            : (
              <Table headers={['Name', 'Rate', 'Applies to', 'Pricing', 'Scope', 'Status', '']}>
                {(list.data ?? []).map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-3 text-sm font-bold">{row.name}</td>
                    <td className="tabular px-3 py-3 text-sm font-extrabold">{(Number(row.rate_bps) / 100).toFixed(2).replace(/\.00$/, '')}%</td>
                    <td className="px-3 py-3 text-sm capitalize text-ink-500">{row.applies_to.replace(/_/g, ' ')}</td>
                    <td className="px-3 py-3 text-sm text-ink-500">{row.inclusive ? 'Inclusive' : 'Added at billing'}</td>
                    <td className="px-3 py-3 text-xs text-ink-500">{row.branch_id ? branchesLabel(row.branch_id) : 'All outlets'}</td>
                    <td className="px-3 py-3"><Badge tone={row.active ? 'success' : 'neutral'}>{row.active ? 'Active' : 'Paused'}</Badge></td>
                    <td className="px-3 py-3 text-right">{canEdit && <Button size="sm" variant="ghost" onClick={() => void toggle(row)}>{row.active ? 'Pause' : 'Activate'}</Button>}</td>
                  </tr>
                ))}
              </Table>
            )}
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader title="Add a tax rule" subtitle="Rules are applied automatically to every new order." />
          <div className="space-y-3">
            <Field label="Rule name"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. GST" maxLength={60} disabled={!canEdit} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Rate (%)"><Input type="number" min={0} max={50} step="0.01" value={draft.rate} onChange={(e) => setDraft({ ...draft, rate: e.target.value })} disabled={!canEdit} /></Field>
              <Field label="Applies to">
                <Select value={draft.appliesTo} onChange={(e) => setDraft({ ...draft, appliesTo: e.target.value })} disabled={!canEdit}>{APPLIES_TO.map((a) => <option key={a} value={a}>{a[0]!.toUpperCase() + a.slice(1)}</option>)}</Select>
              </Field>
            </div>
            <Toggle checked={draft.inclusive} onChange={(v) => setDraft({ ...draft, inclusive: v })} label="Prices already include this tax" description="Leave off if tax is added to the bill total." />
            {canEdit && <Button full loading={saving} icon={<IndianRupee className="h-4 w-4" />} onClick={() => void add()}>Add tax rule</Button>}
          </div>
        </Card>
        <Card className="bg-amber-50/70 dark:bg-amber-900/10">
          <p className="flex items-center gap-2 font-display text-sm font-extrabold text-amber-800 dark:text-amber-300"><Percent className="h-4 w-4" />Rates charged on bills</p>
          <p className="mt-1.5 text-xs leading-relaxed text-amber-800/80 dark:text-amber-200/70">
            The GST rate and service charge actually applied to orders are set <strong>per outlet</strong> under <strong>Branches → Edit outlet</strong>. Keep the values there and here in sync for accurate reporting.
          </p>
        </Card>
      </div>
    </div>
  );
}
function branchesLabel(_id: string) { return 'Selected outlet'; }

/* ----------------------------- integrations tab ---------------------------- */
function IntegrationsTab({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const integrations = useQuery<Integration[]>({
    queryKey: ['integrations'],
    queryFn: () => api('/api/restaurant/integrations'),
    enabled: canEdit,
  });
  const [drafts, setDrafts] = useState<Record<string, { enabled: boolean; values: Record<string, string> }>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  useEffect(() => {
    if (!integrations.data) return;
    const next: Record<string, { enabled: boolean; values: Record<string, string> }> = {};
    for (const meta of PROVIDERS) {
      const row = integrations.data.find((i) => i.provider === meta.id);
      const values: Record<string, string> = {};
      for (const field of meta.fields) {
        const raw = row?.config?.[field.key];
        values[field.key] = raw === undefined || raw === null ? '' : String(raw);
      }
      next[meta.id] = { enabled: row?.enabled ?? false, values };
    }
    setDrafts(next);
  }, [integrations.data]);

  const setDraft = (id: string, patch: Partial<{ enabled: boolean; values: Record<string, string> }>) => {
    setDrafts((d) => ({ ...d, [id]: { enabled: patch.enabled ?? d[id]?.enabled ?? false, values: patch.values ?? d[id]?.values ?? {} } }));
  };

  const save = async (meta: typeof PROVIDERS[number]) => {
    const draft = drafts[meta.id];
    if (!draft) return;
    const config: Record<string, unknown> = {};
    for (const field of meta.fields) {
      const value = (draft.values[field.key] ?? '').trim();
      if (value) config[field.key] = value;
    }
    if (draft.enabled) {
      const missing = meta.fields.filter((f) => !f.optional && !(draft.values[f.key] ?? '').trim());
      if (missing.length) { toast('Missing details', `Fill in: ${missing.map((m) => m.label).join(', ')}.`, 'error'); return; }
      if (config.apiUrl !== undefined && !/^https?:\/\/\S+$/i.test(String(config.apiUrl))) { toast('Invalid URL', 'API endpoint must start with https://', 'error'); return; }
      if (config.baseUrl !== undefined && !/^https?:\/\/\S+$/i.test(String(config.baseUrl))) { toast('Invalid URL', 'Base URL must start with https://', 'error'); return; }
    }
    setSavingId(meta.id);
    try {
      await api(`/api/restaurant/integrations/${meta.id}`, { method: 'PUT', body: { enabled: draft.enabled, config } });
      toast(`${meta.name} saved`, draft.enabled ? 'Integration is enabled for new messages and payments.' : 'Saved but disabled.');
      await queryClient.invalidateQueries({ queryKey: ['integrations'] });
    } catch (error) { toast('Could not save integration', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSavingId(null); }
  };

  const sendTest = async (provider: Integration['provider']) => {
    setTestingId(provider);
    try {
      const result = await api<{ sent: boolean; note?: string; deliveries: { status: string; error: string | null }[] }>('/api/notifications/test', {
        method: 'POST', body: { channel: provider === 'payment' ? 'in_app' : provider, title: 'RestroOS test notification', body: `Test sent from Settings → Integrations (${provider}).` },
      });
      const failure = result.deliveries.find((d) => d.status === 'failed');
      if (result.sent) toast('Test sent', `${provider} delivery succeeded.`);
      else toast('Test logged as failed', failure?.error ?? result.note ?? 'Check the provider configuration and try again.', 'error');
    } catch (error) { toast('Could not send test', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setTestingId(null); }
  };

  if (!canEdit) return <Card><EmptyState icon={<Lock className="h-5 w-5" />} title="Integration settings are restricted" description="Only owners and managers with settings permission can view provider keys." /></Card>;
  if (integrations.isPending) return <div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-64 w-full" />)}</div>;
  if (integrations.isError) return <Card><EmptyState icon={<Plug className="h-5 w-5" />} title="Could not load integrations" description={(integrations.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void integrations.refetch()}>Retry</Button>} /></Card>;

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 bg-ink-900 text-white dark:bg-ink-900 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Bring your own providers</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-white/70">Secrets are stored encrypted-at-rest in your database and never shown again after saving. In development without a provider configured, notifications are recorded with status “failed” so nothing is silently lost.</p>
        </div>
        <div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-mint-300" /><span className="text-xs font-bold text-mint-200">No raw card data stored</span></div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        {PROVIDERS.map((meta) => {
          const row = integrations.data.find((i) => i.provider === meta.id);
          const draft = drafts[meta.id] ?? { enabled: false, values: {} };
          return (
            <Card key={meta.id}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-2xl', draft.enabled ? 'bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300' : 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300')}>{meta.icon}</span>
                  <div><h3 className="font-display text-lg font-extrabold leading-tight">{meta.name}</h3><p className="mt-0.5 text-xs text-ink-500">{meta.description}</p></div>
                </div>
                <Badge tone={draft.enabled ? (row?.configured ? 'success' : 'warning') : 'neutral'}>{draft.enabled ? (row?.configured ? 'Active' : 'Needs details') : 'Disabled'}</Badge>
              </div>
              <div className="mt-4 space-y-3">
                <Toggle checked={draft.enabled} onChange={(v) => setDraft(meta.id, { enabled: v })} label="Enable this integration" description={draft.enabled ? 'Live for new messages / payments.' : 'Off — messages to this channel are logged as failed.'} />
                <div className="grid gap-3 sm:grid-cols-2">
                  {meta.fields.map((field) => (
                    <Field key={field.key} label={`${field.label}${field.optional ? ' (optional)' : ''}`} className={field.key === 'token' || field.key === 'apiUrl' || field.key === 'baseUrl' ? 'sm:col-span-2' : ''}>
                      <Input
                        type={field.secret ? 'password' : 'text'} autoComplete="off" value={draft.values[field.key] ?? ''}
                        onChange={(e) => setDraft(meta.id, { values: { ...draft.values, [field.key]: e.target.value } })}
                        placeholder={field.secret && draft.values[field.key] === '••••••••' ? 'Saved — type to replace' : field.placeholder}
                      />
                    </Field>
                  ))}
                </div>
                <p className="text-[11px] leading-relaxed text-ink-400">{meta.note}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" loading={savingId === meta.id} icon={<Save className="h-3.5 w-3.5" />} onClick={() => void save(meta)}>Save {meta.name.split(' ')[0]}</Button>
                  {meta.id !== 'payment' && <Button size="sm" variant="outline" loading={testingId === meta.id} icon={<Send className="h-3.5 w-3.5" />} disabled={!draft.enabled} onClick={() => void sendTest(meta.id)}>Send test</Button>}
                  {row?.configured && meta.id === 'whatsapp' && draft.values.token === '••••••••' && <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mint-600"><Check className="h-3.5 w-3.5" />Secret saved</span>}
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

/* --------------------------------- geo tab --------------------------------- */
function GeoTab({ branchName, canReport, toast }: { branchName: string; canReport: boolean; toast: ReturnType<typeof useToast>['toast'] }) {
  const queryClient = useQueryClient();
  const configQuery = useQuery<GeoConfigResponse>({ queryKey: ['geo-config'], queryFn: () => api('/api/geo/config') });
  const flagged = useQuery<SuspiciousResponse>({
    queryKey: ['suspicious-flagged'],
    enabled: canReport,
    queryFn: () => api('/api/admin/suspicious?resolved=false&limit=25'),
  });
  const [form, setForm] = useState({ latitude: '', longitude: '', radiusMeters: '150', graceMeters: '40', riskThreshold: '70', enabled: false, requireForQr: true, requireForKiosk: false });
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    const c = configQuery.data?.config;
    if (c) setForm({ latitude: String(c.latitude), longitude: String(c.longitude), radiusMeters: String(c.radiusMeters), graceMeters: String(c.graceMeters), riskThreshold: String(c.riskThreshold), enabled: c.enabled, requireForQr: c.requireForQr, requireForKiosk: c.requireForKiosk });
  }, [configQuery.data]);

  const useMyLocation = () => {
    if (!navigator.geolocation) { toast('Location unavailable', 'This browser does not support geolocation.', 'error'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setForm((f) => ({ ...f, latitude: pos.coords.latitude.toFixed(6), longitude: pos.coords.longitude.toFixed(6) })); setLocating(false); toast('Location captured', 'Coordinates filled from your device. Save to apply.'); },
      (err) => { setLocating(false); toast('Could not get location', err.message || 'Allow location access and try again.', 'error'); },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  const save = async () => {
    const latitude = Number(form.latitude); const longitude = Number(form.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) { toast('Invalid latitude', 'Enter a value between -90 and 90, or use “Use my location”.', 'error'); return; }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) { toast('Invalid longitude', 'Enter a value between -180 and 180.', 'error'); return; }
    const radiusMeters = Math.round(Number(form.radiusMeters)); const graceMeters = Math.round(Number(form.graceMeters)); const riskThreshold = Math.round(Number(form.riskThreshold));
    if (!Number.isFinite(radiusMeters) || radiusMeters < 20 || radiusMeters > 5000) { toast('Invalid radius', 'Allowed dining radius is 20–5000 metres.', 'error'); return; }
    if (!Number.isFinite(graceMeters) || graceMeters < 0 || graceMeters > 2000) { toast('Invalid grace distance', 'Use 0–2000 metres.', 'error'); return; }
    if (!Number.isFinite(riskThreshold) || riskThreshold < 0 || riskThreshold > 100) { toast('Invalid risk threshold', 'Use a value between 0 and 100.', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/geo/config', { method: 'PUT', body: { latitude, longitude, radiusMeters, graceMeters, enabled: form.enabled, requireForQr: form.requireForQr, requireForKiosk: form.requireForKiosk, riskThreshold } });
      toast('Geo-fence saved', form.enabled ? `Location checks are active for ${branchName}.` : `Configuration saved for ${branchName}.`);
      void queryClient.invalidateQueries({ queryKey: ['geo-config'] });
    } catch (error) { toast('Could not save geo-fence', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSaving(false); }
  };

  const resolve = async (item: SuspiciousItem) => {
    try {
      await api(`/api/admin/suspicious/${item.id}/resolve`, { method: 'PATCH' });
      toast('Flag resolved', `${item.kind.replace(/_/g, ' ')} marked as reviewed.`);
      void flagged.refetch();
    } catch (error) { toast('Could not resolve flag', error instanceof Error ? error.message : 'Please try again.', 'error'); }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-2">
        <CardHeader title="Geo-fence for this outlet" subtitle={`Location checks for ${branchName}. Guests must be near the restaurant to order from a table QR.`} />
        {configQuery.isPending ? <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div> : (
          <div className="space-y-3">
            <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="Enable geo-fencing" description="Blocks QR/kiosk orders placed far from the outlet." />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Latitude"><Input value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })} placeholder="e.g. 18.943200" inputMode="decimal" /></Field>
              <Field label="Longitude"><Input value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })} placeholder="e.g. 72.823500" inputMode="decimal" /></Field>
            </div>
            <Button full variant="outline" loading={locating} icon={<Crosshair className="h-4 w-4" />} onClick={useMyLocation}>Use my current location</Button>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Radius (m)" hint="Full trust"><Input type="number" min={20} max={5000} value={form.radiusMeters} onChange={(e) => setForm({ ...form, radiusMeters: e.target.value })} /></Field>
              <Field label="Grace (m)" hint="GPS tolerance"><Input type="number" min={0} max={2000} value={form.graceMeters} onChange={(e) => setForm({ ...form, graceMeters: e.target.value })} /></Field>
              <Field label="Risk cut-off" hint="0–100"><Input type="number" min={0} max={100} value={form.riskThreshold} onChange={(e) => setForm({ ...form, riskThreshold: e.target.value })} /></Field>
            </div>
            <div className="space-y-2 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
              <Toggle checked={form.requireForQr} onChange={(v) => setForm({ ...form, requireForQr: v })} label="Require for QR table orders" />
              <Toggle checked={form.requireForKiosk} onChange={(v) => setForm({ ...form, requireForKiosk: v })} label="Require for kiosk orders" />
            </div>
            <div className="flex items-center justify-between pt-1">
              <p className="text-[11px] text-ink-400">{configQuery.data?.config?.updatedAt ? `Last updated ${relativeTime(configQuery.data.config.updatedAt)}` : 'No geo-fence saved for this outlet yet.'}</p>
              <Button loading={saving} icon={<Save className="h-4 w-4" />} onClick={() => void save()}>Save geo-fence</Button>
            </div>
          </div>
        )}
      </Card>

      <div className="space-y-4 xl:col-span-3">
        <Card>
          <CardHeader title="How the anti-fake order shield works" subtitle="Every QR and kiosk session can be verified before an order is accepted." />
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              { icon: <MapPin className="h-5 w-5" />, title: '1 · Distance check', text: 'The guest device location is compared to the outlet coordinates using the Haversine formula. Exact coordinates are never sent to the guest.' },
              { icon: <ShieldAlert className="h-5 w-5" />, title: '2 · Risk scoring', text: 'Outside radius, mocked GPS, impossible travel and rapid repeat sessions raise a risk score. Scores above the cut-off are blocked.' },
              { icon: <ShieldCheck className="h-5 w-5" />, title: '3 · Staff fallback', text: 'Guests dining in can ask a staff member to approve their session. Fallback approvals are recorded in the audit log.' },
            ].map((c) => (
              <div key={c.title} className="rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300">{c.icon}</span>
                <p className="mt-2 text-sm font-extrabold">{c.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-500">{c.text}</p>
              </div>
            ))}
          </div>
        </Card>

        {canReport && (
          <Card className="p-0 sm:p-0">
            <div className="flex items-center justify-between gap-2 p-5 pb-3">
              <div><p className="font-display text-base font-extrabold">Flagged activity</p><p className="text-xs text-ink-400">Unresolved suspicious sessions and location blocks across your outlets.</p></div>
              <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', flagged.isFetching && 'animate-spin')} />} onClick={() => void flagged.refetch()}>Refresh</Button>
            </div>
            {flagged.isPending ? <div className="space-y-2 p-5 pt-0">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
              : (flagged.data?.items ?? []).length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<ShieldCheck className="h-5 w-5" />} title="Nothing flagged right now" description="Suspicious location checks and blocked orders will appear here for review." /></div>
                : (
                  <Table headers={['Activity', 'Outlet', 'Severity', 'When', '']}>
                    {(flagged.data?.items ?? []).map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-3"><p className="text-sm font-bold capitalize">{item.kind.replace(/_/g, ' ')}</p><p className="text-[11px] text-ink-400">{item.subject ? `Subject ${String(item.subject).slice(0, 18)}…` : 'No subject'}</p></td>
                        <td className="px-3 py-3 text-xs text-ink-500">{item.branchName ?? '—'}</td>
                        <td className="px-3 py-3"><Badge tone={item.severity >= 70 ? 'danger' : item.severity >= 40 ? 'warning' : 'neutral'}>{item.severity}</Badge></td>
                        <td className="px-3 py-3 text-xs text-ink-500" title={dateTime(item.createdAt)}>{relativeTime(item.createdAt)}</td>
                        <td className="px-3 py-3 text-right"><Button size="sm" variant="outline" onClick={() => void resolve(item)}>Resolve</Button></td>
                      </tr>
                    ))}
                  </Table>
                )}
          </Card>
        )}
      </div>
    </div>
  );
}
