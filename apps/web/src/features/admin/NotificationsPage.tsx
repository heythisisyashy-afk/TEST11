import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell, BellRing, CheckCheck, CircleAlert, CircleCheck, Inbox, Mail, MessageCircle, MonitorSmartphone,
  RefreshCw, Send, Settings2, Smartphone, TestTube2,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, StatCard, Table, Textarea,
  Toggle, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, relativeTime } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
type Channel = 'in_app' | 'browser' | 'email' | 'whatsapp' | 'sms';
interface NotificationItem {
  id: string; channel: Channel; template: string; title: string; body: string; data: Record<string, unknown>;
  status: string; readAt: string | null; createdAt: string; userId: string | null; unread: boolean;
}
interface InboxResponse { unreadCount: number; items: NotificationItem[] }
interface PrefResponse {
  events: string[]; channels: Channel[]; preferences: { event: string; channel: Channel; enabled: boolean }[];
}
interface DeliveryRow {
  id: string; notificationId: string; channel: Channel; provider: string; providerRef: string | null;
  status: 'sent' | 'failed' | 'queued' | string; error: string | null; attemptedAt: string | null; createdAt: string;
  title: string; template: string;
}
interface DeliveriesResponse { summary: { sent: number; failed: number; queued: number }; items: DeliveryRow[] }
interface TestResult {
  sent: boolean; notificationIds: string[];
  deliveries: { id: string; channel: string; provider: string; status: string; error: string | null }[];
  note?: string;
}

const CHANNEL_META: Record<Channel, { label: string; icon: React.ReactNode; tint: string }> = {
  in_app: { label: 'In-app', icon: <Bell className="h-4 w-4" />, tint: 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300' },
  browser: { label: 'Browser push', icon: <MonitorSmartphone className="h-4 w-4" />, tint: 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300' },
  email: { label: 'Email', icon: <Mail className="h-4 w-4" />, tint: 'bg-violet-100 text-violet-600 dark:bg-violet-900/40 dark:text-violet-300' },
  whatsapp: { label: 'WhatsApp', icon: <MessageCircle className="h-4 w-4" />, tint: 'bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300' },
  sms: { label: 'SMS', icon: <Smartphone className="h-4 w-4" />, tint: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' },
};

const EVENT_META: Record<string, { label: string; hint: string }> = {
  order_updates: { label: 'Order updates', hint: 'Confirmations, status changes and receipts for guests.' },
  kitchen_alerts: { label: 'Kitchen alerts', hint: 'New tickets and priority changes for the kitchen team.' },
  waiter_requests: { label: 'Waiter requests', hint: 'Guest assistance calls and table service requests.' },
  inventory_low: { label: 'Low stock alerts', hint: 'Ingredients that fall below their minimum level.' },
  daily_summary: { label: 'Daily summary', hint: 'End-of-day sales and operations recap.' },
  campaigns: { label: 'Marketing campaigns', hint: 'Promotional messages sent through CRM campaigns.' },
  reservations: { label: 'Reservations', hint: 'Booking confirmations, reminders and waitlist updates.' },
  low_feedback: { label: 'Low-rating feedback', hint: 'Guest reviews rated 3 stars or below for follow-up.' },
};

const STATUS_TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = {
  sent: 'success', failed: 'danger', queued: 'warning',
};

/* ================================== page ================================== */
export default function NotificationsPage() {
  const { hasPerm } = useAuth();
  const canTest = hasPerm('notification.manage', 'settings.manage', 'restaurant.manage');
  const tabs = useMemo(() => [
    { id: 'inbox', label: 'Inbox' },
    { id: 'preferences', label: 'Preferences' },
    { id: 'deliveries', label: 'Delivery log' },
    ...(canTest ? [{ id: 'test', label: 'Send a test' }] : []),
  ], [canTest]);
  const [tab, setTab] = useState('inbox');
  const inbox = useQuery<InboxResponse>({
    queryKey: ['notifications-inbox'],
    queryFn: () => api('/api/notifications?limit=60'),
    refetchInterval: 20_000,
  });
  const unread = inbox.data?.unreadCount ?? 0;

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle="Your inbox, per-event channel preferences and the delivery log for every message RestroOS sends."
        actions={inbox.data && unread > 0 ? <Badge tone="ember">{unread} unread</Badge> : undefined}
      />
      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.label}
            {t.id === 'inbox' && unread > 0 && <span className="rounded-full bg-ember-500 px-1.5 py-0.5 text-[10px] font-extrabold leading-none text-white">{unread > 99 ? '99+' : unread}</span>}
          </button>
        ))}
      </div>
      {tab === 'inbox' && <InboxTab inbox={inbox} />}
      {tab === 'preferences' && <PreferencesTab />}
      {tab === 'deliveries' && <DeliveriesTab />}
      {tab === 'test' && canTest && <TestTab />}
    </>
  );
}

/* --------------------------------- inbox ---------------------------------- */
function InboxTab({ inbox }: { inbox: ReturnType<typeof useQuery<InboxResponse>> }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [channel, setChannel] = useState<string>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['notifications-inbox'] });
    void queryClient.invalidateQueries({ queryKey: ['deliveries'] });
  };

  const markRead = async (item: NotificationItem) => {
    if (!item.unread) return;
    setBusyId(item.id);
    try {
      await api(`/api/notifications/${item.id}/read`, { method: 'POST', body: {} });
      invalidate();
    } catch (error) { toast('Could not mark as read', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setBusyId(null); }
  };

  const markAll = async () => {
    setMarkingAll(true);
    try {
      const res = await api<{ marked: number }>('/api/notifications/read-all', { method: 'POST', body: {} });
      toast('Inbox cleared', res.marked === 1 ? '1 notification marked as read.' : `${res.marked} notifications marked as read.`);
      invalidate();
    } catch (error) { toast('Could not mark all as read', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setMarkingAll(false); }
  };

  const items = useMemo(() => {
    let rows = inbox.data?.items ?? [];
    if (unreadOnly) rows = rows.filter((n) => n.unread);
    if (channel !== 'all') rows = rows.filter((n) => n.channel === channel);
    return rows;
  }, [inbox.data, unreadOnly, channel]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Unread" value={inbox.data?.unreadCount ?? 0} icon={<BellRing className="h-5 w-5" />} tone="ember" />
        <StatCard label="Loaded" value={inbox.data?.items.length ?? 0} icon={<Inbox className="h-5 w-5" />} tone="sky" />
        <StatCard label="Showing" value={items.length} icon={<Bell className="h-5 w-5" />} tone="mint" />
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
              <button onClick={() => setUnreadOnly(false)} className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', !unreadOnly ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>All</button>
              <button onClick={() => setUnreadOnly(true)} className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', unreadOnly ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>Unread</button>
            </div>
            <Select value={channel} onChange={(e) => setChannel(e.target.value)} className="w-40">
              <option value="all">All channels</option>
              {(Object.keys(CHANNEL_META) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_META[c].label}</option>)}
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', inbox.isFetching && 'animate-spin')} />} onClick={() => void inbox.refetch()}>Refresh</Button>
            <Button size="sm" icon={<CheckCheck className="h-3.5 w-3.5" />} loading={markingAll} disabled={!inbox.data?.unreadCount} onClick={() => void markAll()}>Mark all read</Button>
          </div>
        </div>

        {inbox.isPending ? (
          <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : inbox.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load notifications" description={(inbox.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void inbox.refetch()}>Retry</Button>} /></div>
        ) : items.length === 0 ? (
          <div className="p-5">
            <EmptyState
              icon={<Inbox className="h-5 w-5" />}
              title={unreadOnly || channel !== 'all' ? 'Nothing matches these filters' : 'Your inbox is empty'}
              description={unreadOnly || channel !== 'all' ? 'Try clearing the unread toggle or choosing a different channel.' : 'Order updates, kitchen alerts, low stock warnings and guest requests will show up here.'}
            />
          </div>
        ) : (
          <ul className="divide-y divide-ink-100 dark:divide-ink-800">
            {items.map((n) => {
              const meta = CHANNEL_META[n.channel] ?? CHANNEL_META.in_app;
              return (
                <li key={n.id} className={cx('flex items-start gap-3 p-4 transition', n.unread ? 'bg-ember-50/50 dark:bg-ember-900/10' : '')}>
                  <span className={cx('mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl', meta.tint)}>{meta.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className={cx('text-sm', n.unread ? 'font-extrabold' : 'font-semibold text-ink-600 dark:text-ink-300')}>{n.title}</p>
                      {n.unread && <span className="h-2 w-2 rounded-full bg-ember-500" aria-label="Unread" />}
                      <Badge tone="neutral">{meta.label}</Badge>
                    </div>
                    <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-ink-500">{n.body}</p>
                    <p className="mt-1.5 text-[11px] text-ink-400" title={dateTime(n.createdAt)}>
                      {relativeTime(n.createdAt)} · {n.template.replace(/_/g, ' ')}
                    </p>
                  </div>
                  {n.unread && (
                    <Button size="sm" variant="ghost" loading={busyId === n.id} onClick={() => void markRead(n)}>Mark read</Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------- preferences ------------------------------- */
function PreferencesTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const prefs = useQuery<PrefResponse>({ queryKey: ['notification-prefs'], queryFn: () => api('/api/notifications/preferences') });
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!prefs.data) return;
    const next: Record<string, boolean> = {};
    for (const p of prefs.data.preferences) next[`${p.event}:${p.channel}`] = p.enabled;
    setDraft(next);
  }, [prefs.data]);

  const dirty = useMemo(() => {
    if (!prefs.data) return false;
    return prefs.data.preferences.some((p) => (draft[`${p.event}:${p.channel}`] ?? p.enabled) !== p.enabled);
  }, [prefs.data, draft]);

  const toggle = (event: string, channel: Channel) => {
    setDraft((d) => ({ ...d, [`${event}:${channel}`]: !(d[`${event}:${channel}`] ?? false) }));
  };

  const setRow = (event: string, value: boolean) => {
    if (!prefs.data) return;
    setDraft((d) => {
      const next = { ...d };
      for (const c of prefs.data!.channels) next[`${event}:${c}`] = value;
      return next;
    });
  };

  const save = async () => {
    if (!prefs.data) return;
    setSaving(true);
    try {
      const preferences = prefs.data.preferences.map((p) => ({
        event: p.event, channel: p.channel, enabled: draft[`${p.event}:${p.channel}`] ?? p.enabled,
      }));
      await api('/api/notifications/preferences', { method: 'PUT', body: { preferences } });
      toast('Preferences saved', 'New notifications will follow these channel settings.');
      await queryClient.invalidateQueries({ queryKey: ['notification-prefs'] });
    } catch (error) { toast('Could not save preferences', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSaving(false); }
  };

  if (prefs.isPending) return <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-96 w-full" /></div>;
  if (prefs.isError) return <Card><EmptyState icon={<Settings2 className="h-5 w-5" />} title="Could not load preferences" description={(prefs.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void prefs.refetch()}>Retry</Button>} /></Card>;
  const data = prefs.data!;

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Choose how you want to be notified</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">
            These preferences are personal to your account. In-app and browser notifications appear instantly in RestroOS. Email, WhatsApp and SMS require a provider configured under Settings → Integrations; if a provider is missing, delivery is logged as failed so nothing is silently dropped.
          </p>
        </div>
        <Button loading={saving} disabled={!dirty} icon={<CheckCheck className="h-4 w-4" />} onClick={() => void save()}>Save preferences</Button>
      </Card>

      <Card className="p-0 sm:p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-400 dark:border-ink-800">
                <th className="px-4 py-3 font-semibold">Event</th>
                {data.channels.map((c) => (
                  <th key={c} className="px-4 py-3 text-center font-semibold">
                    <span className="inline-flex flex-col items-center gap-1">
                      <span className={cx('grid h-8 w-8 place-items-center rounded-xl', CHANNEL_META[c].tint)}>{CHANNEL_META[c].icon}</span>
                      {CHANNEL_META[c].label}
                    </span>
                  </th>
                ))}
                <th className="px-4 py-3 text-center font-semibold">All</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
              {data.events.map((event) => {
                const meta = EVENT_META[event] ?? { label: event.replace(/_/g, ' '), hint: '' };
                const allOn = data.channels.every((c) => draft[`${event}:${c}`]);
                return (
                  <tr key={event}>
                    <td className="px-4 py-3.5">
                      <p className="text-sm font-bold capitalize">{meta.label}</p>
                      {meta.hint && <p className="mt-0.5 text-[11px] text-ink-400">{meta.hint}</p>}
                    </td>
                    {data.channels.map((c) => {
                      const key = `${event}:${c}`;
                      const checked = draft[key] ?? false;
                      return (
                        <td key={c} className="px-4 py-3.5 text-center">
                          <button
                            type="button" role="switch" aria-checked={checked} aria-label={`${meta.label} via ${CHANNEL_META[c].label}`}
                            onClick={() => toggle(event, c)}
                            className={cx('relative inline-flex h-6 w-11 items-center rounded-full transition', checked ? 'bg-ember-500' : 'bg-ink-200 dark:bg-ink-700')}
                          >
                            <span className={cx('inline-block h-4 w-4 rounded-full bg-white shadow transition', checked ? 'translate-x-6' : 'translate-x-1')} />
                          </button>
                        </td>
                      );
                    })}
                    <td className="px-4 py-3.5 text-center">
                      <button
                        type="button"
                        onClick={() => setRow(event, !allOn)}
                        className="rounded-lg px-2 py-1 text-[11px] font-bold text-ember-600 hover:bg-ember-50 dark:text-ember-300 dark:hover:bg-ember-900/30"
                      >
                        {allOn ? 'Clear all' : 'Enable all'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

/* -------------------------------- deliveries ------------------------------- */
function DeliveriesTab() {
  const [channel, setChannel] = useState<string>('all');
  const [status, setStatus] = useState<string>('all');
  const query = useQuery<DeliveriesResponse>({
    queryKey: ['deliveries', channel, status],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '100' });
      if (channel !== 'all') params.set('channel', channel);
      if (status !== 'all') params.set('status', status);
      return api(`/api/notifications/deliveries?${params.toString()}`);
    },
    refetchInterval: 30_000,
  });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Sent" value={query.data?.summary.sent ?? 0} icon={<CircleCheck className="h-5 w-5" />} tone="mint" />
        <StatCard label="Failed" value={query.data?.summary.failed ?? 0} icon={<CircleAlert className="h-5 w-5" />} tone="rose" />
        <StatCard label="Queued" value={query.data?.summary.queued ?? 0} icon={<Send className="h-5 w-5" />} tone="sky" />
      </div>
      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-base font-extrabold">Delivery log</p>
            <p className="text-xs text-ink-400">Every external attempt is recorded with its provider response or error message.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-32">
              <option value="all">All statuses</option><option value="sent">Sent</option><option value="failed">Failed</option><option value="queued">Queued</option>
            </Select>
            <Select value={channel} onChange={(e) => setChannel(e.target.value)} className="w-40">
              <option value="all">All channels</option>
              {(Object.keys(CHANNEL_META) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_META[c].label}</option>)}
            </Select>
            <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
          </div>
        </div>
        {query.isPending ? (
          <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : query.isError ? (
          <div className="p-5"><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load the delivery log" description={(query.error as Error)?.message ?? 'Please try again.'} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></div>
        ) : (query.data?.items ?? []).length === 0 ? (
          <div className="p-5"><EmptyState icon={<Send className="h-5 w-5" />} title="No delivery attempts yet" description="In-app notifications don't create delivery rows. External emails, WhatsApp messages and SMS attempts will appear here." /></div>
        ) : (
          <Table headers={['Message', 'Channel', 'Provider', 'Status', 'Attempted', 'Detail']}>
            {(query.data?.items ?? []).map((d) => {
              const meta = CHANNEL_META[d.channel] ?? CHANNEL_META.in_app;
              return (
                <tr key={d.id}>
                  <td className="px-3 py-3">
                    <p className="text-sm font-bold">{d.title}</p>
                    <p className="text-[11px] text-ink-400">{d.template.replace(/_/g, ' ')} · {relativeTime(d.createdAt)}</p>
                  </td>
                  <td className="px-3 py-3"><span className="inline-flex items-center gap-1.5 text-xs font-semibold"><span className={cx('grid h-7 w-7 place-items-center rounded-lg', meta.tint)}>{meta.icon}</span>{meta.label}</span></td>
                  <td className="px-3 py-3 text-xs text-ink-500">{d.provider}{d.providerRef ? <span className="block text-[10px] text-ink-400">ref {d.providerRef}</span> : null}</td>
                  <td className="px-3 py-3"><Badge tone={STATUS_TONE[d.status] ?? 'neutral'}>{d.status}</Badge></td>
                  <td className="px-3 py-3 text-xs text-ink-500" title={d.attemptedAt ? dateTime(d.attemptedAt) : undefined}>{d.attemptedAt ? relativeTime(d.attemptedAt) : 'Pending'}</td>
                  <td className="max-w-[260px] px-3 py-3 text-xs text-rose-600 dark:text-rose-300">{d.error ?? <span className="text-ink-400">—</span>}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </div>
  );
}

/* ---------------------------------- test ---------------------------------- */
function TestTab() {
  const { toast } = useToast();
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState<Channel>('in_app');
  const [title, setTitle] = useState('Test notification from RestroOS');
  const [body, setBody] = useState('If you can see this, notifications are wired up correctly for your account.');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  const needsPhone = channel === 'whatsapp' || channel === 'sms';

  const send = async () => {
    if (title.trim().length < 1) { toast('Title is required', 'Enter a short title for the test notification.', 'error'); return; }
    if (body.trim().length < 1) { toast('Message is required', 'Enter the message body to send.', 'error'); return; }
    if (needsPhone && !phone.trim() && !me?.user.phone) { toast('Phone number required', 'Enter a destination phone number for WhatsApp / SMS.', 'error'); return; }
    if (channel === 'email' && !email.trim() && !me?.user.email) { toast('Email required', 'Enter a destination email address.', 'error'); return; }
    setSending(true);
    setResult(null);
    try {
      const res = await api<TestResult>('/api/notifications/test', {
        method: 'POST',
        body: {
          channel, title: title.trim(), body: body.trim(),
          ...(needsPhone && phone.trim() ? { phone: phone.trim() } : {}),
          ...(channel === 'email' && email.trim() ? { email: email.trim() } : {}),
        },
      });
      setResult(res);
      if (res.sent) toast('Test sent successfully', `Delivered via ${CHANNEL_META[channel].label}.`);
      else toast('Attempt logged as failed', res.note ?? res.deliveries.find((d) => d.error)?.error ?? 'Check the provider configuration.', 'error');
      void queryClient.invalidateQueries({ queryKey: ['notifications-inbox'] });
      void queryClient.invalidateQueries({ queryKey: ['deliveries'] });
    } catch (error) { toast('Could not send test', error instanceof Error ? error.message : 'Please try again.', 'error'); }
    finally { setSending(false); }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <Card className="lg:col-span-3">
        <CardHeader title="Send a test notification" subtitle="Verifies that a channel is wired up end-to-end before relying on it in service." />
        <div className="space-y-4">
          <div>
            <p className="label">Channel</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(Object.keys(CHANNEL_META) as Channel[]).map((c) => (
                <button
                  key={c} type="button" onClick={() => { setChannel(c); setResult(null); }}
                  className={cx('flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-xs font-bold transition', channel === c ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-200' : 'border-ink-200 text-ink-500 hover:border-ink-300 dark:border-ink-700')}
                >
                  <span className={cx('grid h-8 w-8 place-items-center rounded-xl', CHANNEL_META[c].tint)}>{CHANNEL_META[c].icon}</span>
                  {CHANNEL_META[c].label}
                </button>
              ))}
            </div>
          </div>
          <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></Field>
          <Field label="Message"><Textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} /></Field>
          {needsPhone && (
            <Field label="Destination phone" hint={me?.user.phone ? `Leave blank to use the phone on your profile (${me.user.phone}).` : 'Include country code, e.g. +919820000101.'}>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+9198…" inputMode="tel" />
            </Field>
          )}
          {channel === 'email' && (
            <Field label="Destination email" hint={me?.user.email ? `Leave blank to use the email on your profile (${me.user.email}).` : 'The address that should receive the test.'}>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@restaurant.com" />
            </Field>
          )}
          <div className="flex justify-end">
            <Button loading={sending} icon={<TestTube2 className="h-4 w-4" />} onClick={() => void send()}>Send test</Button>
          </div>
        </div>
      </Card>

      <div className="space-y-4 lg:col-span-2">
        {result ? (
          <Card>
            <CardHeader title="Delivery result" action={<Badge tone={result.sent ? 'success' : 'danger'}>{result.sent ? 'Sent' : 'Failed'}</Badge>} />
            <ul className="space-y-2">
              {result.deliveries.map((d) => (
                <li key={d.id} className="rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">{d.provider}</span>
                    <Badge tone={STATUS_TONE[d.status] ?? 'neutral'}>{d.status}</Badge>
                  </div>
                  {d.error && <p className="mt-1.5 text-xs text-rose-600 dark:text-rose-300">{d.error}</p>}
                </li>
              ))}
            </ul>
            {result.note && <p className="mt-3 text-[11px] leading-relaxed text-ink-400">{result.note}</p>}
          </Card>
        ) : (
          <Card>
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><BellRing className="h-5 w-5" /></span>
              <div>
                <p className="font-display text-sm font-extrabold">How channels behave</p>
                <ul className="mt-2 space-y-2 text-xs leading-relaxed text-ink-500">
                  <li><strong className="text-ink-700 dark:text-ink-200">In-app</strong> always succeeds and appears in your inbox immediately.</li>
                  <li><strong className="text-ink-700 dark:text-ink-200">Browser push</strong> is stored for the browser subscription; it never fails without a push service.</li>
                  <li><strong className="text-ink-700 dark:text-ink-200">Email, WhatsApp, SMS</strong> call the provider configured in Settings → Integrations. With no provider, the attempt is recorded as failed with a clear reason.</li>
                </ul>
              </div>
            </div>
          </Card>
        )}
        <Card className="bg-ink-900 text-white">
          <p className="font-display text-sm font-extrabold">A note on failed deliveries</p>
          <p className="mt-1.5 text-xs leading-relaxed text-white/70">Failures here are safe: the in-app record is still created for the recipient when the event is triggered. Use the Delivery log tab to see every external attempt and its error.</p>
        </Card>
      </div>
    </div>
  );
}
