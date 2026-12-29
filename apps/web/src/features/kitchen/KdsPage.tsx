import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlarmClock, AlertTriangle, Ban, Bell, BellOff, Check, CheckCheck, ChefHat, Clock3, Flame,
  Maximize2, Minimize2, Play, RefreshCw, Timer, Volume2, VolumeX, Wifi, WifiOff, XCircle,
} from 'lucide-react';
import { PERMISSIONS } from '@restro/shared';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, Select, Skeleton, Textarea, useToast } from '../../components/ui';
import { api, tokens } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, relativeTime, timeOnly } from '../../lib/format';
import { useRealtime } from '../../lib/socket';

interface KdsOption { name: string; priceDelta?: number }
interface KdsItem {
  id: string; name: string; variantName: string | null; quantity: number; instructions: string | null;
  dietary: string[]; dietaryHighlights: Record<string, boolean>; allergens: string[];
  status: string; stationId: string | null; prepMinutes: number; options: KdsOption[];
}
interface KdsCard {
  id: string; orderNo: string; status: string; priority: string; note: string | null;
  acceptedAt: string | null; createdAt: string; elapsedMinutes: number | null;
  station: { id: string; name: string | null; code: string | null } | null;
  items: KdsItem[];
}
interface Station { id: string; name: string; code: string; active: boolean; sort_order: number; sound_enabled: boolean }

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, normal: 2 };
const NEXT_PRIORITY: Record<string, 'normal' | 'high' | 'urgent'> = { normal: 'high', high: 'urgent', urgent: 'normal' };
const COLUMNS: { status: string; label: string; tone: string; dot: string }[] = [
  { status: 'new', label: 'New orders', tone: 'border-sky-300 bg-sky-50/60 dark:border-sky-800 dark:bg-sky-950/20', dot: 'bg-sky-500' },
  { status: 'accepted', label: 'Accepted', tone: 'border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/20', dot: 'bg-amber-500' },
  { status: 'preparing', label: 'Preparing', tone: 'border-ember-300 bg-ember-50/60 dark:border-ember-800 dark:bg-ember-950/20', dot: 'bg-ember-500' },
  { status: 'ready', label: 'Ready to serve', tone: 'border-mint-300 bg-mint-50/60 dark:border-mint-800 dark:bg-mint-950/20', dot: 'bg-mint-500' },
];

function playBeep() {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const now = ctx.currentTime;
    [880, 1175, 880].forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + index * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.22, now + index * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.16 + 0.14);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + index * 0.16);
      osc.stop(now + index * 0.16 + 0.16);
    });
    window.setTimeout(() => void ctx.close().catch(() => undefined), 900);
  } catch { /* audio not available */ }
}

function urgency(elapsed: number | null): { border: string; chip: string; label: string } {
  if (elapsed === null) return { border: 'border-ink-200 dark:border-ink-700', chip: 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-300', label: '—' };
  if (elapsed >= 20) return { border: 'border-rose-400 dark:border-rose-700', chip: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300', label: 'Overdue' };
  if (elapsed >= 10) return { border: 'border-amber-400 dark:border-amber-700', chip: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300', label: 'Running late' };
  return { border: 'border-ink-200 dark:border-ink-700', chip: 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300', label: 'On time' };
}

const DIET_TAGS: { key: string; label: string; tone: 'success' | 'danger' | 'warning' | 'info' | 'neutral' | 'ember' }[] = [
  { key: 'jain', label: 'Jain', tone: 'info' },
  { key: 'noOnion', label: 'No onion', tone: 'warning' },
  { key: 'noGarlic', label: 'No garlic', tone: 'warning' },
  { key: 'allergy', label: 'Allergy', tone: 'danger' },
  { key: 'vegan', label: 'Vegan', tone: 'success' },
];

export default function KdsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeBranchId, user, branches, hasPerm } = useAuth();
  const canModify = hasPerm(PERMISSIONS.KDS_MODIFY);
  const [stationId, setStationId] = useState('all');
  const [soldOutIds, setSoldOutIds] = useState<Set<string>>(new Set());
  const [clock, setClock] = useState(() => new Date());
  const [fullscreen, setFullscreen] = useState(false);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try { return window.localStorage.getItem('restro_kds_sound') !== 'off'; } catch { return true; }
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [etaCard, setEtaCard] = useState<KdsCard | null>(null);
  const [etaMinutes, setEtaMinutes] = useState(15);
  const [etaNote, setEtaNote] = useState('');
  const [unavailableItem, setUnavailableItem] = useState<{ item: KdsItem; card: KdsCard } | null>(null);
  const [unavailableReason, setUnavailableReason] = useState('');
  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;
  const stationIdRef = useRef(stationId);
  stationIdRef.current = stationId;

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const handler = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  const orders = useQuery<KdsCard[]>({
    queryKey: ['kds-orders', activeBranchId, stationId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api(`/api/kitchen/orders${stationId !== 'all' ? `?stationId=${stationId}` : ''}`),
    refetchInterval: 20_000,
  });
  const stations = useQuery<Station[]>({
    queryKey: ['kds-stations', activeBranchId],
    enabled: Boolean(activeBranchId),
    queryFn: () => api('/api/kitchen/stations'),
  });

  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'Kitchen';
  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['kds-orders'] });
  }, [queryClient]);

  const socketStatus = useRealtime(tokens.getAccess(), activeBranchId ? [`kitchen:${activeBranchId}`] : [], (event, payload) => {
    if (event === 'kitchen.new') {
      const data = payload as { orderNo?: string } | null;
      if (soundOnRef.current) playBeep();
      if (data?.orderNo) toast('New kitchen ticket', `Order ${data.orderNo} just arrived.`, 'info');
      invalidate();
    } else if (['order.status', 'item.status', 'order.updated', 'order.created'].includes(event)) {
      invalidate();
    }
  });

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      try { window.localStorage.setItem('restro_kds_sound', next ? 'on' : 'off'); } catch { /* ignore */ }
      if (next) playBeep();
      return next;
    });
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { toast('Full screen unavailable', 'Your browser blocked the request.', 'error'); }
  };

  const run = async (key: string, action: () => Promise<unknown>, successMessage?: string) => {
    setBusy(key);
    try {
      await action();
      if (successMessage) toast(successMessage, '');
      invalidate();
    } catch (error) {
      toast('Action failed', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally { setBusy(null); }
  };

  const acceptOrder = (card: KdsCard) => run(`accept-${card.id}`, () => api(`/api/kitchen/orders/${card.id}/accept`, { method: 'POST' }), `${card.orderNo} accepted`);
  const setOrderStatus = (card: KdsCard, status: string) =>
    run(`status-${card.id}`, () => api(`/api/kitchen/orders/${card.id}/status`, { method: 'PATCH', body: { status } }), `${card.orderNo} · ${status}`);
  const setItemStatus = (item: KdsItem, status: string) =>
    run(`item-${item.id}`, () => api(`/api/kitchen/items/${item.id}/status`, { method: 'PATCH', body: { status } }));
  const cyclePriority = (card: KdsCard) => {
    const next = NEXT_PRIORITY[card.priority] ?? 'high';
    void run(`priority-${card.id}`, () => api(`/api/kitchen/orders/${card.id}/priority`, { method: 'POST', body: { priority: next } }), `Priority set to ${next}`);
  };
  const startAll = (card: KdsCard) => {
    const pending = card.items.filter((i) => i.status === 'new' || i.status === 'preparing');
    void run(`prep-${card.id}`, async () => {
      await Promise.all(pending.filter((i) => i.status === 'new').map((i) => api(`/api/kitchen/items/${i.id}/status`, { method: 'PATCH', body: { status: 'preparing' } })));
      if (card.status === 'new') await api(`/api/kitchen/orders/${card.id}/accept`, { method: 'POST' });
      else if (card.status === 'accepted') await api(`/api/kitchen/orders/${card.id}/status`, { method: 'PATCH', body: { status: 'preparing' } });
    }, `${card.orderNo} is being prepared`);
  };
  const readyAll = (card: KdsCard) => {
    const pending = card.items.filter((i) => ['new', 'preparing'].includes(i.status));
    void run(`ready-${card.id}`, async () => {
      await Promise.all(pending.map((i) => api(`/api/kitchen/items/${i.id}/status`, { method: 'PATCH', body: { status: 'ready' } })));
      if (card.status !== 'ready') await api(`/api/kitchen/orders/${card.id}/status`, { method: 'PATCH', body: { status: 'ready' } });
    }, `${card.orderNo} is ready`);
  };

  const submitEta = () => {
    if (!etaCard) return;
    void run(`eta-${etaCard.id}`, () => api(`/api/kitchen/orders/${etaCard.id}/eta`, { method: 'PATCH', body: { minutes: etaMinutes, note: etaNote.trim() || null } }), `ETA updated for ${etaCard.orderNo}`);
    setEtaCard(null);
  };
  const submitUnavailable = () => {
    if (!unavailableItem) return;
    const { item, card } = unavailableItem;
    void run(`unavail-${item.id}`, async () => {
      await api(`/api/kitchen/items/${item.id}/unavailable`, { method: 'PATCH', body: { reason: unavailableReason.trim() || 'Item unavailable in kitchen' } });
      setSoldOutIds((prev) => new Set(prev).add(item.id));
    }, `${item.name} reported unavailable on ${card.orderNo}`);
    setUnavailableItem(null);
    setUnavailableReason('');
  };

  const allCards = useMemo(() => orders.data ?? [], [orders.data]);
  const byColumn = useMemo(() => {
    const map: Record<string, KdsCard[]> = { new: [], accepted: [], preparing: [], ready: [] };
    for (const card of allCards) {
      if (map[card.status]) map[card.status].push(card);
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => {
        const p = (PRIORITY_ORDER[a.priority] ?? 2) - (PRIORITY_ORDER[b.priority] ?? 2);
        if (p !== 0) return p;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
    }
    return map;
  }, [allCards]);
  const activeCount = COLUMNS.reduce((sum, col) => sum + byColumn[col.status].length, 0);
  const stationList = (stations.data ?? []).filter((s) => s.active);
  const liveMinutes = (card: KdsCard) => {
    if (card.status === 'new') return Math.max(0, Math.floor((clock.getTime() - new Date(card.createdAt).getTime()) / 60_000));
    if (card.elapsedMinutes !== null) {
      const base = card.acceptedAt ? Math.max(0, Math.round((clock.getTime() - new Date(card.acceptedAt).getTime()) / 60_000)) : card.elapsedMinutes;
      return base;
    }
    return Math.max(0, Math.floor((clock.getTime() - new Date(card.createdAt).getTime()) / 60_000));
  };

  return (
    <>
      <PageHeader
        title="Kitchen display"
        subtitle={`${branchName} · ${activeCount} live ticket${activeCount === 1 ? '' : 's'} · ${clock.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`}
        actions={
          <div className="flex items-center gap-2">
            <span className={cx('hidden items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-bold sm:inline-flex', socketStatus === 'open' ? 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>
              {socketStatus === 'open' ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}{socketStatus === 'open' ? 'Live' : 'Reconnecting'}
            </span>
            <IconButton label={soundOn ? 'Mute new order sound' : 'Enable new order sound'} onClick={toggleSound}>{soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}</IconButton>
            <IconButton label={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}</IconButton>
            <Button variant="outline" icon={<RefreshCw className={cx('h-4 w-4', orders.isFetching && 'animate-spin')} />} onClick={invalidate}>Refresh</Button>
          </div>
        }
      />

      {/* station + status filter bar */}
      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-ink-200/70 bg-white p-3 dark:border-ink-800 dark:bg-ink-900 sm:flex-row sm:items-center sm:justify-between">
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
          <button onClick={() => setStationId('all')} className={cx('inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition', stationId === 'all' ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>
            <ChefHat className="h-3.5 w-3.5" />All stations
          </button>
          {stationList.map((station) => (
            <button key={station.id} onClick={() => setStationId(station.id)} className={cx('shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition', stationId === station.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-300')}>
              {station.name}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-[11px] font-semibold text-ink-400">
          <Bell className="h-3.5 w-3.5" />Auto-refreshing · sound {soundOn ? 'on' : 'off'}
        </div>
      </div>

      {orders.isPending ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72 w-full" />)}</div>
      ) : orders.isError ? (
        <Card><EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Kitchen display could not load" description={(orders.error as Error)?.message ?? 'Check your connection and try again.'} action={<Button icon={<RefreshCw className="h-4 w-4" />} onClick={invalidate}>Try again</Button>} /></Card>
      ) : activeCount === 0 ? (
        <Card className="py-10">
          <EmptyState icon={<CheckCheck className="h-6 w-6" />} title="All caught up!" description="No active tickets in the kitchen right now. New orders will appear here automatically with a sound alert." />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
          {COLUMNS.map((column) => {
            const cards = byColumn[column.status] ?? [];
            return (
              <section key={column.status} className={cx('flex min-h-[220px] flex-col rounded-3xl border-2 border-dashed p-3', column.tone)}>
                <header className="mb-3 flex items-center justify-between px-1">
                  <h2 className="flex items-center gap-2 font-display text-sm font-extrabold uppercase tracking-wide text-ink-700 dark:text-ink-100">
                    <span className={cx('h-2.5 w-2.5 rounded-full', column.dot)} />{column.label}
                  </h2>
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-black text-ink-700 shadow-sm dark:bg-ink-800 dark:text-ink-100">{cards.length}</span>
                </header>

                {cards.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-ink-300/60 p-6 text-center text-xs font-semibold text-ink-400 dark:border-ink-700">
                    Nothing here yet
                  </div>
                ) : (
                  <div className="space-y-3">
                    {cards.map((card) => {
                      const minutes = liveMinutes(card);
                      const tone = urgency(minutes);
                      const priority = card.priority ?? 'normal';
                      const isBusy = busy?.endsWith(card.id) ?? false;
                      const itemCount = card.items.reduce((sum, i) => sum + i.quantity, 0);
                      const allReady = card.items.length > 0 && card.items.every((i) => ['ready', 'served'].includes(i.status));
                      return (
                        <article key={card.id} className={cx('overflow-hidden rounded-2xl border-2 bg-white shadow-sm transition dark:bg-ink-900', tone.border, priority === 'urgent' && 'ring-2 ring-rose-500/60', priority === 'high' && 'ring-2 ring-amber-400/60')}>
                          {/* card header */}
                          <div className="flex items-start justify-between gap-2 border-b border-ink-100 px-3.5 py-3 dark:border-ink-800">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <h3 className="font-display text-lg font-black leading-none text-ink-900 dark:text-white">{card.orderNo}</h3>
                                {priority !== 'normal' && (
                                  <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-black uppercase', priority === 'urgent' ? 'bg-rose-600 text-white' : 'bg-amber-400 text-ink-900')}>
                                    <Flame className="h-3 w-3" />{priority}
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-semibold text-ink-400">
                                <span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />Placed {timeOnly(card.createdAt)} · {relativeTime(card.createdAt)}</span>
                                {card.acceptedAt && <span>· Accepted {timeOnly(card.acceptedAt)}</span>}
                              </p>
                              <p className="mt-0.5 text-[11px] font-semibold text-ink-400">{itemCount} item{itemCount === 1 ? '' : 's'}{card.station?.name ? ` · ${card.station.name}` : ''}</p>
                            </div>
                            <div className="flex shrink-0 flex-col items-end gap-1.5">
                              <span className={cx('tabular inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-black', tone.chip)}>
                                {card.status === 'new' ? <Timer className="h-3.5 w-3.5" /> : <AlarmClock className="h-3.5 w-3.5" />}{minutes} min
                              </span>
                              {canModify && (
                                <button onClick={() => cyclePriority(card)} title="Tap to change priority" className="text-[10px] font-bold text-ink-400 underline-offset-2 hover:text-ember-600 hover:underline">
                                  {priority === 'normal' ? 'Rush order' : priority === 'high' ? 'Make urgent' : 'Reset priority'}
                                </button>
                              )}
                            </div>
                          </div>

                          {card.note && (
                            <div className="border-b border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
                              Note: {card.note}
                            </div>
                          )}

                          {/* items */}
                          <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                            {card.items.map((item) => {
                              const flags = DIET_TAGS.filter((tag) => item.dietaryHighlights?.[tag.key]);
                              const itemDone = ['ready', 'served'].includes(item.status);
                              const itemPreparing = item.status === 'preparing';
                              const itemBusy = busy === `item-${item.id}`;
                              const soldOut = soldOutIds.has(item.id);
                              return (
                                <li key={item.id} className={cx('px-3.5 py-2.5', itemDone && 'bg-mint-50/50 dark:bg-mint-950/10')}>
                                  <div className="flex items-start gap-2.5">
                                    <span className={cx('tabular grid h-7 min-w-7 shrink-0 place-items-center rounded-lg px-1 text-sm font-black', itemDone ? 'bg-mint-500 text-white' : itemPreparing ? 'bg-ember-500 text-white' : 'bg-ink-900 text-white dark:bg-white dark:text-ink-900')}>{item.quantity}×</span>
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-start justify-between gap-2">
                                        <p className={cx('text-sm font-extrabold leading-snug', itemDone ? 'text-ink-400 line-through' : 'text-ink-900 dark:text-white')}>
                                          {item.name}{item.variantName ? <span className="font-semibold text-ink-500"> · {item.variantName}</span> : null}
                                        </p>
                                        {canModify && !itemDone && !soldOut && (
                                          <button aria-label={`Mark ${item.name} unavailable`} onClick={() => { setUnavailableItem({ item, card }); setUnavailableReason(''); }} className="shrink-0 text-ink-300 hover:text-rose-600">
                                            <Ban className="h-3.5 w-3.5" />
                                          </button>
                                        )}
                                      </div>
                                      {item.options.length > 0 && <p className="mt-0.5 text-[11px] font-medium text-ink-500">{item.options.map((o) => o.name).join(' · ')}</p>}
                                      {item.instructions && (
                                        <p className="mt-1 rounded-lg bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">“{item.instructions}”</p>
                                      )}
                                      {(flags.length > 0 || item.allergens.length > 0) && (
                                        <div className="mt-1.5 flex flex-wrap gap-1">
                                          {flags.map((tag) => (item.dietaryHighlights[tag.key] ? <Badge key={tag.key} tone={tag.tone}>{tag.label}</Badge> : null))}
                                          {item.allergens.map((a) => <Badge key={a} tone="danger">Contains {a.replace(/_/g, ' ')}</Badge>)}
                                        </div>
                                      )}
                                      {soldOut && <p className="mt-1 text-[11px] font-bold text-rose-600">Reported unavailable — manager notified</p>}
                                    </div>
                                  </div>

                                  {canModify && !itemDone && !soldOut && (
                                    <div className="mt-2 flex flex-wrap gap-1.5 pl-9">
                                      {!itemPreparing && (
                                        <Button size="sm" variant="outline" loading={itemBusy} icon={<Play className="h-3.5 w-3.5" />} onClick={() => void setItemStatus(item, 'preparing')}>Start</Button>
                                      )}
                                      <Button size="sm" variant={itemPreparing ? 'success' : 'outline'} loading={itemBusy} icon={<Check className="h-3.5 w-3.5" />} onClick={() => void setItemStatus(item, 'ready')}>Item ready</Button>
                                    </div>
                                  )}
                                  {item.status === 'ready' && (
                                    <p className="mt-1.5 flex items-center gap-1 pl-9 text-[11px] font-bold text-mint-700 dark:text-mint-300"><Check className="h-3.5 w-3.5" />Item ready — waiting for the rest</p>
                                  )}
                                  {(item.status === 'cancelled' || soldOut) && (
                                    <p className="mt-1.5 flex items-center gap-1 pl-9 text-[11px] font-bold text-rose-600"><XCircle className="h-3.5 w-3.5" />Item cancelled</p>
                                  )}
                                </li>
                              );
                            })}
                          </ul>

                          {/* card footer actions */}
                          {canModify && (
                            <div className="space-y-2 border-t border-ink-100 bg-ink-50/60 p-3 dark:border-ink-800 dark:bg-ink-950/40">
                              {card.status === 'new' && (
                                <div className="flex gap-2">
                                  <Button full variant="success" loading={isBusy} icon={<Check className="h-4 w-4" />} onClick={() => void acceptOrder(card)}>Accept order</Button>
                                  <Button variant="outline" icon={<Play className="h-4 w-4" />} loading={isBusy} onClick={() => startAll(card)}>Start</Button>
                                </div>
                              )}
                              {card.status === 'accepted' && (
                                <Button full loading={isBusy} icon={<Play className="h-4 w-4" />} onClick={() => startAll(card)}>Start preparing</Button>
                              )}
                              {card.status === 'preparing' && (
                                <Button full variant={allReady ? 'success' : 'primary'} loading={isBusy} icon={<CheckCheck className="h-4 w-4" />} onClick={() => readyAll(card)}>Mark all ready</Button>
                              )}
                              {card.status === 'ready' && (
                                <Button full variant="success" loading={isBusy} icon={<CheckCheck className="h-4 w-4" />} onClick={() => setOrderStatus(card, 'served')}>Mark served / picked up</Button>
                              )}
                              <div className="flex gap-2">
                                <Button size="sm" variant="ghost" full icon={<Timer className="h-3.5 w-3.5" />} onClick={() => { setEtaCard(card); setEtaMinutes(Math.max(5, 15 - minutes)); setEtaNote(''); }}>Update ETA</Button>
                                {card.status !== 'ready' && (
                                  <Button size="sm" variant="ghost" full className="text-rose-600 dark:text-rose-300" icon={<XCircle className="h-3.5 w-3.5" />} loading={isBusy}
                                    onClick={() => { if (window.confirm(`Cancel order ${card.orderNo}? The guest and manager will be notified.`)) void setOrderStatus(card, 'cancelled'); }}>Cancel</Button>
                                )}
                              </div>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* ETA modal */}
      <Modal open={Boolean(etaCard)} onClose={() => setEtaCard(null)} title={`Update ETA · ${etaCard?.orderNo ?? ''}`} size="sm"
        footer={<><Button variant="ghost" onClick={() => setEtaCard(null)}>Cancel</Button><Button icon={<Timer className="h-4 w-4" />} onClick={submitEta}>Send ETA</Button></>}>
        <div className="space-y-4">
          <p className="text-sm text-ink-500">The guest sees this revised time on their order tracking page.</p>
          <Field label="Additional minutes needed">
            <div className="flex flex-wrap gap-1.5">
              {[5, 10, 15, 20, 30, 45].map((m) => (
                <button key={m} type="button" onClick={() => setEtaMinutes(m)} className={cx('rounded-xl border-2 px-3.5 py-2 text-sm font-bold', etaMinutes === m ? 'border-ember-500 bg-ember-50 text-ember-700 dark:bg-ember-900/20 dark:text-ember-300' : 'border-ink-200 text-ink-500 dark:border-ink-700')}>{m} min</button>
              ))}
            </div>
          </Field>
          <Field label="Or enter minutes"><Input type="number" min={1} max={240} value={etaMinutes} onChange={(e) => setEtaMinutes(Math.max(1, Math.min(240, Number(e.target.value) || 1)))} /></Field>
          <Field label="Message for the guest (optional)"><Textarea rows={2} value={etaNote} onChange={(e) => setEtaNote(e.target.value)} maxLength={300} placeholder="e.g. Tandoor is running slightly behind" /></Field>
        </div>
      </Modal>

      {/* Item unavailable modal */}
      <Modal open={Boolean(unavailableItem)} onClose={() => setUnavailableItem(null)} title="Report item unavailable" size="sm"
        footer={<><Button variant="ghost" onClick={() => setUnavailableItem(null)}>Keep item</Button><Button variant="danger" icon={<Ban className="h-4 w-4" />} onClick={submitUnavailable}>Mark unavailable</Button></>}>
        {unavailableItem && (
          <div className="space-y-4">
            <p className="text-sm text-ink-600 dark:text-ink-300">
              <strong>{unavailableItem.item.quantity} × {unavailableItem.item.name}</strong> on order <strong>{unavailableItem.card.orderNo}</strong> will be cancelled for the kitchen. The manager is notified so they can follow up with the guest.
            </p>
            <Field label="Reason" hint="Shown to the manager in the alert.">
              <Select value={unavailableReason} onChange={(e) => setUnavailableReason(e.target.value)}>
                <option value="">Choose a reason…</option>
                <option value="Ingredient ran out during service">Ingredient ran out during service</option>
                <option value="Dish preparation failed / quality check">Dish preparation failed / quality check</option>
                <option value="Equipment breakdown">Equipment breakdown</option>
                <option value="Item is sold out for today">Item is sold out for today</option>
              </Select>
            </Field>
            <Field label="Add details (optional)"><Input value={unavailableReason} onChange={(e) => setUnavailableReason(e.target.value)} placeholder="Tell the manager what happened" /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}
