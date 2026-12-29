import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownRight, ArrowUpRight, Bot, BrainCircuit, CalendarClock, ChartNoAxesColumn, CircleAlert, CircleCheck,
  Cpu, Flame, Frown, Info, KeyRound, Layers, Lightbulb, Minus, RefreshCw, Save, Send, Settings2, ShieldAlert,
  ShieldCheck, Sparkles, Star, Target, TrendingDown, TrendingUp, TriangleAlert, Utensils, Wand2, Zap,
} from 'lucide-react';
import { PageHeader } from '../../components/AppShell';
import {
  Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, StatCard, Table, Textarea,
  Toggle, useToast,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cx, dateTime, money, plainMoney, relativeTime } from '../../lib/format';

/* ---------------------------------- types --------------------------------- */
type TabId = 'assistant' | 'forecast' | 'menu' | 'insights' | 'growth' | 'settings';
type Tone4 = 'ember' | 'mint' | 'sky' | 'rose';

interface AiConfig {
  enabled: boolean; provider: 'builtin' | 'openai' | 'anthropic' | 'custom'; model: string | null; apiUrl: string | null;
  hasApiKey: boolean; features: { assistant: boolean; forecasting: boolean; menuIntelligence: boolean; upselling: boolean };
  availableCapabilities?: string[]; note?: string;
}
interface AssistantReply {
  answer: string; intent: string; sources: string[]; caveats: string[]; suggestedActions: string[];
  generatedAt: string; handledBy: string;
}
interface SalesForecast {
  generatedAt: string; method: string; currency: string; days: number; historyDays: number; branchId: string | null;
  history: { date: string; weekday: string; sales: number; orders: number }[];
  forecast: { date: string; weekday: string; predictedSales: number; predictedOrders: number; lower: number; upper: number; confidence: number }[];
  summary: { totalPredictedSales: number; avgDailyPredictedSales: number; trendPerDay: number; trendDirection: string; historyAvgDailySales: number; variabilityStdDev: number };
  caveats: string[];
}
interface DemandForecast {
  generatedAt: string; branchId: string | null; days: number; targetDates: string[]; basisDays: number;
  items: { menuItemId: string; name: string; category: string; date: string; predictedQty: number; avgDailyQty: number; totalLast28: number; trend: 'up' | 'down' | 'flat' }[];
  ingredients: { ingredientId: string; name: string; unit: string; currentStock: number; minQuantity: number; requiredPerDay: number; requiredTotal: number; shortfall: number; estimatedCost: number }[];
  summary: { totalPredictedItems: number; ingredientsShort: number }; note: string;
}
type MenuClass = 'star' | 'plowhorse' | 'puzzle' | 'dog';
interface MenuIntelligence {
  generatedAt: string; days: number; branchId: string | null;
  thresholds: { avgQtySold: number; avgMarginPerItem: number; estimatedCostRatio: number };
  totals: { items: number; revenue: number; estimatedGrossProfit: number; estimatedMarginPercent: number };
  summary: Record<MenuClass, { count: number; revenue: number; advice: string; label: string }>;
  items: {
    id: string; name: string; category: string; basePrice: number; qty: number; revenue: number; cost: number; costSource: string;
    margin: number; marginPercent: number; classification: MenuClass; classificationLabel: string; advice: string;
    popularityIndex: number; profitabilityIndex: number;
  }[];
  caveats: string[];
}
type Severity = 'positive' | 'info' | 'warning' | 'critical';
interface InsightsResponse {
  summary: { total: number; critical: number; warnings: number; positives: number };
  insights: { id: string; category: string; severity: Severity; title: string; description: string; action: string; value?: string }[];
  generatedAt?: string;
}
interface UpsellReport {
  from: string; to: string;
  summary: { displayed: number; accepted: number; dismissed: number; combosAccepted: number; conversionRatePercent: number; additionalRevenue: number; sessions: number };
  byType: { eventType: string; count: number; revenue: number }[];
  topSources: { menuItemId: string; name: string; shown: number; accepted: number; revenue: number; conversionRatePercent: number }[];
  combos: { comboPrice: number | null; times: number; revenue: number }[];
}
interface GeoReport {
  from: string; to: string;
  summary: { total: number; verified: number; outside: number; flagged: number; fallback: number; skipped: number; avgRiskScore: number; avgDistanceMeters: number };
  byResult: { result: string; count: number }[];
  trend: { date: string; checks: number; verified: number; blocked: number }[];
  recentFlags: { id: string; branchId: string | null; tableId: string | null; tableCode: string | null; result: string; riskScore: number; distanceMeters: number | null; radiusMeters: number | null; reasons: unknown[]; createdAt: string }[];
}

/* --------------------------------- helpers -------------------------------- */
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function isoBoundary(date: string, edge: 'start' | 'end'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const d = edge === 'start' ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  return Number.isNaN(d.getTime()) ? date : d.toISOString();
}
function lastNDays(days: number): { fromIso: string; toIso: string } {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - (days - 1));
  return { fromIso: isoBoundary(ymd(from), 'start'), toIso: isoBoundary(ymd(to), 'end') };
}
function shortDate(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
function weekdayOf(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { weekday: 'short' });
}
function errMessage(error: unknown, fallback = 'Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
function Kpi({ label, value, delta, icon, tone = 'ember' }: { label: string; value: string | number; delta?: string; icon?: React.ReactNode; tone?: Tone4 }) {
  return <StatCard label={label} value={value} delta={delta} icon={icon} tone={tone} />;
}

const CLASS_TONE: Record<MenuClass, { badge: 'success' | 'info' | 'warning' | 'danger'; text: string; bar: string; icon: React.ReactNode }> = {
  star: { badge: 'success', text: 'text-mint-600', bar: 'bg-mint-500', icon: <Star className="h-4 w-4" /> },
  plowhorse: { badge: 'info', text: 'text-sky-600', bar: 'bg-sky-500', icon: <Zap className="h-4 w-4" /> },
  puzzle: { badge: 'warning', text: 'text-amber-600', bar: 'bg-amber-500', icon: <Target className="h-4 w-4" /> },
  dog: { badge: 'danger', text: 'text-rose-600', bar: 'bg-rose-500', icon: <Frown className="h-4 w-4" /> },
};
const SEVERITY_META: Record<Severity, { tone: 'success' | 'info' | 'warning' | 'danger'; icon: React.ReactNode; label: string; ring: string }> = {
  positive: { tone: 'success', icon: <CircleCheck className="h-4 w-4" />, label: 'Positive', ring: 'border-l-mint-500' },
  info: { tone: 'info', icon: <Info className="h-4 w-4" />, label: 'Info', ring: 'border-l-sky-500' },
  warning: { tone: 'warning', icon: <TriangleAlert className="h-4 w-4" />, label: 'Warning', ring: 'border-l-amber-500' },
  critical: { tone: 'danger', icon: <CircleAlert className="h-4 w-4" />, label: 'Critical', ring: 'border-l-rose-500' },
};
const PROVIDERS: { id: AiConfig['provider']; label: string; hint: string }[] = [
  { id: 'builtin', label: 'Built-in engine (no external key)', hint: 'Rule-based analytics grounded in your live orders, inventory and CRM data.' },
  { id: 'openai', label: 'OpenAI-compatible', hint: 'Store your OpenAI endpoint details for optional external LLM use.' },
  { id: 'anthropic', label: 'Anthropic', hint: 'Store your Anthropic endpoint details for optional external LLM use.' },
  { id: 'custom', label: 'Custom / self-hosted', hint: 'Point to your own model gateway.' },
];

/* ================================== page ================================== */
export default function AiPage() {
  const { hasPerm, branches } = useAuth();
  const canUse = hasPerm('ai.configure', 'report.view', 'order.view', 'restaurant.manage');
  const canConfigure = hasPerm('ai.configure');
  const multiBranch = branches.length > 1;
  const [tab, setTab] = useState<TabId>('assistant');
  const [scope, setScope] = useState<'branch' | 'all'>('branch');
  const { activeBranchId } = useAuth();
  const branchName = branches.find((b) => b.id === activeBranchId)?.name ?? 'this outlet';
  const scopeQuery = scope === 'all' && multiBranch ? 'branchId=all' : '';

  if (!canUse) {
    return (
      <>
        <PageHeader title="AI & growth intelligence" subtitle="Assistant, forecasts, menu engineering and automated insights." />
        <Card><EmptyState icon={<Bot className="h-5 w-5" />} title="AI tools are restricted" description="Your role doesn't include access to AI analytics. Ask an owner or manager to enable it for you." /></Card>
      </>
    );
  }

  const tabs: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: 'assistant', label: 'Assistant', icon: <Bot className="h-4 w-4" /> },
    { id: 'forecast', label: 'Forecasts', icon: <TrendingUp className="h-4 w-4" /> },
    { id: 'menu', label: 'Menu intelligence', icon: <Utensils className="h-4 w-4" /> },
    { id: 'insights', label: 'Insights', icon: <Lightbulb className="h-4 w-4" /> },
    { id: 'growth', label: 'Upsell & geo shield', icon: <ShieldCheck className="h-4 w-4" /> },
    ...(canConfigure ? [{ id: 'settings' as TabId, label: 'Settings', icon: <Settings2 className="h-4 w-4" /> }] : []),
  ];

  return (
    <>
      <PageHeader
        title="AI & growth intelligence"
        subtitle="Ask questions about your restaurant in plain language, forecast sales and demand, engineer a stronger menu and catch risks before they cost you."
        actions={multiBranch && tab !== 'settings' ? (
          <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
            <button onClick={() => setScope('branch')} className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', scope === 'branch' ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>{branchName}</button>
            <button onClick={() => setScope('all')} className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', scope === 'all' ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>All outlets</button>
          </div>
        ) : undefined}
      />

      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto rounded-2xl border border-ink-200/70 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={cx('flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition', tab === t.id ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {tab === 'assistant' && <AssistantTab scopeQuery={scopeQuery} scopeLabel={scope === 'all' && multiBranch ? 'All outlets' : branchName} />}
      {tab === 'forecast' && <ForecastTab scopeQuery={scopeQuery} />}
      {tab === 'menu' && <MenuIntelligenceTab scopeQuery={scopeQuery} />}
      {tab === 'insights' && <InsightsTab scopeQuery={scopeQuery} />}
      {tab === 'growth' && <GrowthTab scopeQuery={scopeQuery} />}
      {tab === 'settings' && canConfigure && <SettingsTab />}
    </>
  );
}

/* -------------------------------- assistant ------------------------------- */
interface ChatMessage { id: string; role: 'user' | 'assistant'; text?: string; reply?: AssistantReply }
const PROMPTS = [
  'How are sales today?',
  'How were sales this week?',
  'What is low in stock?',
  'Which items are my top sellers?',
  'How is my loyalty programme performing?',
  'How do reservations look today?',
  'Where are discounts leaking?',
  'What is my average rating?',
];

function AssistantTab({ scopeQuery, scopeLabel }: { scopeQuery: string; scopeLabel: string }) {
  const { toast } = useToast();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, asking]);

  const ask = async (raw: string) => {
    const text = raw.trim();
    if (text.length < 2) { toast('Ask a question first', 'Type at least a couple of characters, or pick a suggestion below.', 'error'); return; }
    if (text.length > 600) { toast('Question is too long', 'Keep it under 600 characters.', 'error'); return; }
    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text };
    setMessages((m) => [...m, userMsg]);
    setQuestion('');
    setAsking(true);
    try {
      const reply = await api<AssistantReply>(`/api/ai/assistant${scopeQuery ? `?${scopeQuery}` : ''}`, { method: 'POST', body: { question: text } });
      setMessages((m) => [...m, { id: `a-${Date.now()}`, role: 'assistant', reply }]);
    } catch (error) {
      toast('The assistant could not answer', errMessage(error), 'error');
      setMessages((m) => [...m, { id: `e-${Date.now()}`, role: 'assistant', reply: { answer: `Sorry — something went wrong while answering that: ${errMessage(error)}`, intent: 'error', sources: [], caveats: [], suggestedActions: ['Try rephrasing the question or ask again in a moment.'], generatedAt: new Date().toISOString(), handledBy: 'error' } }]);
    } finally { setAsking(false); inputRef.current?.focus(); }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="flex min-h-[560px] flex-col xl:col-span-2">
        <CardHeader
          title="Restaurant assistant"
          subtitle={`Answers are computed live from your data · scope: ${scopeLabel}`}
          action={<Badge tone="ember">Rules engine</Badge>}
        />
        <div className="flex-1 space-y-4 overflow-y-auto pr-1" style={{ maxHeight: '460px' }}>
          {messages.length === 0 && !asking && (
            <div className="rounded-2xl border border-dashed border-ink-200 p-5 text-center dark:border-ink-700">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Sparkles className="h-6 w-6" /></span>
              <p className="mt-3 font-display text-base font-extrabold">Ask anything about your restaurant</p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-ink-500">The assistant reads your sales, stock, customers, reservations and feedback, then answers with the numbers behind it. It never invents figures — every answer is computed from your live data.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {PROMPTS.slice(0, 4).map((p) => (
                  <button key={p} onClick={() => void ask(p)} className="rounded-full border border-ink-200 bg-white px-3 py-1.5 text-xs font-semibold text-ink-600 transition hover:border-ember-400 hover:text-ember-600 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-300">{p}</button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[85%] whitespace-pre-line rounded-2xl rounded-br-md bg-ink-900 px-4 py-2.5 text-sm font-medium text-white dark:bg-white dark:text-ink-900">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="flex gap-2.5">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Bot className="h-4 w-4" /></span>
              <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-ink-50 px-4 py-3 dark:bg-ink-950">
                <p className="whitespace-pre-line text-sm leading-relaxed text-ink-800 dark:text-ink-100">{m.reply?.answer}</p>
                {m.reply && (m.reply.sources.length > 0 || m.reply.caveats.length > 0 || m.reply.suggestedActions.length > 0) && (
                  <div className="mt-3 space-y-2 border-t border-ink-200/70 pt-2.5 dark:border-ink-800">
                    {m.reply.sources.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Based on</span>
                        {m.reply.sources.map((s) => <Badge key={s} tone="neutral">{s.replace(/_/g, ' ')}</Badge>)}
                      </div>
                    )}
                    {m.reply.suggestedActions.length > 0 && (
                      <ul className="space-y-1">
                        {m.reply.suggestedActions.map((a, i) => (
                          <li key={i} className="flex items-start gap-1.5 text-xs text-ink-600 dark:text-ink-300"><Wand2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember-500" /><span>{a}</span></li>
                        ))}
                      </ul>
                    )}
                    {m.reply.caveats.length > 0 && (
                      <details className="text-[11px] text-ink-400">
                        <summary className="cursor-pointer font-semibold">Notes &amp; caveats</summary>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">{m.reply.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul>
                      </details>
                    )}
                    <p className="text-[10px] text-ink-400">Intent: {m.reply.intent.replace(/_/g, ' ')} · {m.reply.handledBy} · {relativeTime(m.reply.generatedAt)}</p>
                  </div>
                )}
              </div>
            </div>
          ))}

          {asking && (
            <div className="flex gap-2.5">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300"><Bot className="h-4 w-4" /></span>
              <div className="flex items-center gap-2 rounded-2xl rounded-tl-md bg-ink-50 px-4 py-3 text-xs font-semibold text-ink-500 dark:bg-ink-950">
                <span className="flex gap-1"><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember-500 [animation-delay:0ms]" /><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember-500 [animation-delay:150ms]" /><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember-500 [animation-delay:300ms]" /></span>
                Reading your live data…
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>

        <div className="mt-3 border-t border-ink-100 pt-3 dark:border-ink-800">
          <div className="flex flex-wrap gap-1.5 pb-2">
            {PROMPTS.map((p) => (
              <button key={p} onClick={() => void ask(p)} disabled={asking} className="rounded-full border border-ink-200 px-2.5 py-1 text-[11px] font-semibold text-ink-500 transition hover:border-ember-400 hover:text-ember-600 disabled:opacity-50 dark:border-ink-700">{p}</button>
            ))}
          </div>
          <div className="flex items-end gap-2">
            <Textarea
              ref={inputRef} rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={600}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(question); } }}
              placeholder="e.g. How were sales this week? What should I restock before the weekend?" className="min-h-[46px] flex-1"
            />
            <Button loading={asking} icon={<Send className="h-4 w-4" />} onClick={() => void ask(question)}>Ask</Button>
          </div>
          <p className="mt-1.5 text-[10px] text-ink-400">Press Enter to send · Shift + Enter for a new line. Answers use your live restaurant data only.</p>
        </div>
      </Card>

      <div className="space-y-4">
        <Card>
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-ink-900 text-white"><BrainCircuit className="h-5 w-5" /></span>
            <div>
              <p className="font-display text-base font-extrabold">Grounded, not guessing</p>
              <p className="mt-1 text-xs leading-relaxed text-ink-500">RestroOS AI runs a built-in analytics engine over your own database. It never sends guest personal data to a third party, and every answer lists the data sources it used.</p>
            </div>
          </div>
          <ul className="mt-4 space-y-2.5 text-xs text-ink-500">
            {[
              'Sales today, this week, this month and week-over-week momentum',
              'Low stock, stockout risk and reorder suggestions',
              'Top sellers, slow movers, discount leakage and payment mix',
              'Customers, loyalty, reservations, ratings and pending requests',
              'What-if forecasts for upcoming sales and ingredient demand',
            ].map((line) => <li key={line} className="flex gap-2"><CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mint-500" /><span>{line}</span></li>)}
          </ul>
        </Card>
        <Card className="bg-ink-900 text-white dark:bg-ink-900">
          <p className="flex items-center gap-2 font-display text-sm font-extrabold"><KeyRound className="h-4 w-4 text-ember-300" />Private by design</p>
          <p className="mt-1.5 text-xs leading-relaxed text-white/70">No external API keys are needed. If you add one under Settings it is stored server-side and never returned to the browser — only a “key saved” flag is shown.</p>
        </Card>
        {messages.length > 0 && (
          <Button full variant="outline" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setMessages([])}>Start a new conversation</Button>
        )}
      </div>
    </div>
  );
}

/* -------------------------------- forecast -------------------------------- */
function ForecastChart({ points }: { points: { label: string; value: number; kind: 'history' | 'forecast'; hint: string }[] }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  if (points.length === 0) return <div className="grid h-48 place-items-center text-xs text-ink-400">No sales history yet</div>;
  return (
    <div className="flex h-52 items-end gap-1.5 overflow-x-auto pb-1">
      {points.map((p, i) => (
        <div key={`${p.label}-${i}`} className="group flex h-full min-w-[16px] flex-1 flex-col items-center justify-end gap-1" title={p.hint}>
          <div className={cx('w-full max-w-[26px] rounded-t-md transition-all group-hover:opacity-80', p.kind === 'forecast' ? 'bg-ember-500' : 'bg-ink-300 dark:bg-ink-600')} style={{ height: `${Math.max(2, (p.value / max) * 100)}%` }} />
          <span className="max-w-[34px] truncate text-[9px] text-ink-400">{p.label}</span>
        </div>
      ))}
    </div>
  );
}

function ForecastTab({ scopeQuery }: { scopeQuery: string }) {
  const [salesDays, setSalesDays] = useState(7);
  const [demandDays, setDemandDays] = useState(1);
  const [dateFilter, setDateFilter] = useState('all');
  const sales = useQuery<SalesForecast>({
    queryKey: ['ai-forecast-sales', salesDays, scopeQuery],
    queryFn: () => api(`/api/ai/forecast/sales?days=${salesDays}&historyDays=28${scopeQuery ? `&${scopeQuery}` : ''}`),
  });
  const demand = useQuery<DemandForecast>({
    queryKey: ['ai-forecast-demand', demandDays, scopeQuery],
    queryFn: () => api(`/api/ai/forecast/demand?days=${demandDays}${scopeQuery ? `&${scopeQuery}` : ''}`),
  });

  const chartPoints = useMemo(() => {
    if (!sales.data) return [];
    const hist = sales.data.history.slice(-14).map((h) => ({ label: shortDate(h.date), value: h.sales, kind: 'history' as const, hint: `${h.date} (${h.weekday}) · actual ${money(h.sales)} from ${h.orders} orders` }));
    const fore = sales.data.forecast.map((f) => ({ label: shortDate(f.date), value: f.predictedSales, kind: 'forecast' as const, hint: `${f.date} (${f.weekday}) · predicted ${money(f.predictedSales)} · range ${money(f.lower)}–${money(f.upper)} · confidence ${Math.round(f.confidence * (f.confidence <= 1 ? 100 : 1))}%` }));
    return [...hist, ...fore];
  }, [sales.data]);

  const trend = sales.data?.summary.trendDirection ?? 'flat';

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Sales forecast"
          subtitle="Statistical projection from your last 28 days of non-cancelled sales — trend plus weekday pattern."
          action={
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
                {[7, 14, 30].map((d) => (
                  <button key={d} onClick={() => setSalesDays(d)} className={cx('rounded-lg px-2.5 py-1 text-xs font-bold transition', salesDays === d ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>{d} days</button>
                ))}
              </div>
              <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', sales.isFetching && 'animate-spin')} />} onClick={() => void sales.refetch()}>Refresh</Button>
            </div>
          }
        />
        {sales.isPending ? <div className="space-y-3"><div className="grid gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div><Skeleton className="h-52 w-full" /></div>
          : sales.isError ? <EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not build the sales forecast" description={errMessage(sales.error)} action={<Button onClick={() => void sales.refetch()}>Retry</Button>} />
            : (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <Kpi label={`Predicted sales · next ${sales.data!.days} days`} value={money(sales.data!.summary.totalPredictedSales)} delta={`Avg ${money(sales.data!.summary.avgDailyPredictedSales)} / day`} icon={<TrendingUp className="h-5 w-5" />} tone="ember" />
                  <Kpi label="Daily trend" value={`${sales.data!.summary.trendPerDay >= 0 ? '+' : '−'}${money(Math.abs(sales.data!.summary.trendPerDay))}`} delta={trend === 'up' ? 'Trending up vs history' : trend === 'down' ? 'Trending down vs history' : 'Broadly flat vs history'} icon={trend === 'down' ? <TrendingDown className="h-5 w-5" /> : <TrendingUp className="h-5 w-5" />} tone={trend === 'down' ? 'rose' : 'mint'} />
                  <Kpi label="History average" value={money(sales.data!.summary.historyAvgDailySales)} delta={`Per day over last ${sales.data!.historyDays} days`} icon={<ChartNoAxesColumn className="h-5 w-5" />} tone="sky" />
                  <Kpi label="Sales variability" value={money(sales.data!.summary.variabilityStdDev)} delta={`Method: ${sales.data!.method.replace(/_/g, ' ')}`} icon={<Layers className="h-5 w-5" />} tone="rose" />
                </div>
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <p className="font-bold text-ink-600 dark:text-ink-300">Last 14 days actuals <span className="font-normal text-ink-400">vs</span> next {sales.data!.days} days forecast</p>
                    <div className="flex items-center gap-3 text-[11px] text-ink-500">
                      <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-ink-300 dark:bg-ink-600" />Actual</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-ember-500" />Forecast</span>
                    </div>
                  </div>
                  <ForecastChart points={chartPoints} />
                </div>
                <Table headers={['Date', 'Day', 'Predicted sales', 'Predicted orders', 'Range (low – high)', 'Confidence']} className="rounded-2xl border border-ink-100 dark:border-ink-800">
                  {sales.data!.forecast.map((f) => (
                    <tr key={f.date}>
                      <td className="px-3 py-2.5 text-sm font-bold">{shortDate(f.date)}</td>
                      <td className="px-3 py-2.5 text-xs text-ink-500">{f.weekday}</td>
                      <td className="tabular px-3 py-2.5 text-sm font-extrabold">{money(f.predictedSales)}</td>
                      <td className="tabular px-3 py-2.5 text-sm">{f.predictedOrders}</td>
                      <td className="tabular px-3 py-2.5 text-xs text-ink-500">{money(f.lower)} – {money(f.upper)}</td>
                      <td className="px-3 py-2.5"><Badge tone={f.confidence >= 0.7 || f.confidence >= 70 ? 'success' : f.confidence >= 0.45 || f.confidence >= 45 ? 'warning' : 'neutral'}>{Math.round(f.confidence * (f.confidence <= 1 ? 100 : 1))}%</Badge></td>
                    </tr>
                  ))}
                </Table>
                {sales.data!.caveats.length > 0 && (
                  <ul className="space-y-1 rounded-2xl bg-amber-50/70 p-3 text-[11px] leading-relaxed text-amber-800 dark:bg-amber-900/10 dark:text-amber-200/80">
                    {sales.data!.caveats.map((c, i) => <li key={i} className="flex gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{c}</li>)}
                  </ul>
                )}
              </div>
            )}
      </Card>

      <Card>
        <CardHeader
          title="Demand forecast & prep list"
          subtitle="How much of each dish and ingredient you'll likely need, based on recent sales and your recipes."
          action={
            <div className="flex items-center gap-2">
              <Select value={demandDays} onChange={(e) => { setDemandDays(Number(e.target.value)); setDateFilter('all'); }} className="w-32">
                {[1, 2, 3, 5, 7, 14].map((d) => <option key={d} value={d}>Next {d} day{d > 1 ? 's' : ''}</option>)}
              </Select>
              <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', demand.isFetching && 'animate-spin')} />} onClick={() => void demand.refetch()}>Refresh</Button>
            </div>
          }
        />
        {demand.isPending ? <div className="space-y-3"><div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div><Skeleton className="h-48 w-full" /></div>
          : demand.isError ? <EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not build the demand forecast" description={errMessage(demand.error)} action={<Button onClick={() => void demand.refetch()}>Retry</Button>} />
            : (() => {
              const d = demand.data!;
              const items = dateFilter === 'all' ? d.items : d.items.filter((i) => i.date === dateFilter);
              return (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Kpi label="Dishes predicted" value={d.summary.totalPredictedItems} delta={`Across next ${d.days} day${d.days > 1 ? 's' : ''} · ${d.basisDays}-day basis`} icon={<Utensils className="h-5 w-5" />} tone="ember" />
                    <Kpi label="Ingredients to reorder" value={d.summary.ingredientsShort} delta={d.summary.ingredientsShort ? 'Shortfall against current stock' : 'Current stock covers predicted demand'} icon={<CircleAlert className="h-5 w-5" />} tone={d.summary.ingredientsShort ? 'rose' : 'mint'} />
                    <Kpi label="Target dates" value={d.targetDates.length} delta={d.targetDates.map((x) => weekdayOf(x)).join(', ')} icon={<CalendarClock className="h-5 w-5" />} tone="sky" />
                  </div>

                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="font-display text-sm font-extrabold">Dish demand <span className="ml-1 text-xs font-normal text-ink-400">top {Math.min(items.length, 50)} predictions</span></p>
                      {d.targetDates.length > 1 && (
                        <Select value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="w-44">
                          <option value="all">All target dates</option>
                          {d.targetDates.map((x) => <option key={x} value={x}>{shortDate(x)} · {weekdayOf(x)}</option>)}
                        </Select>
                      )}
                    </div>
                    {items.length === 0 ? <EmptyState icon={<Utensils className="h-5 w-5" />} title="No predictions for this date" /> : (
                      <Table headers={['Dish', 'Category', 'Date', 'Predicted qty', 'Avg / day', `Last ${d.basisDays} days`, 'Trend']}>
                        {items.slice(0, 40).map((it) => (
                          <tr key={`${it.menuItemId}-${it.date}`}>
                            <td className="px-3 py-2.5 text-sm font-bold">{it.name}</td>
                            <td className="px-3 py-2.5 text-xs text-ink-500">{it.category}</td>
                            <td className="px-3 py-2.5 text-xs text-ink-500">{shortDate(it.date)}</td>
                            <td className="tabular px-3 py-2.5 text-sm font-extrabold">{it.predictedQty}</td>
                            <td className="tabular px-3 py-2.5 text-xs text-ink-500">{it.avgDailyQty}</td>
                            <td className="tabular px-3 py-2.5 text-xs text-ink-500">{it.totalLast28}</td>
                            <td className="px-3 py-2.5">{it.trend === 'up' ? <Badge tone="success"><ArrowUpRight className="mr-0.5 inline h-3 w-3" />Rising</Badge> : it.trend === 'down' ? <Badge tone="danger"><ArrowDownRight className="mr-0.5 inline h-3 w-3" />Falling</Badge> : <Badge tone="neutral"><Minus className="mr-0.5 inline h-3 w-3" />Steady</Badge>}</td>
                          </tr>
                        ))}
                      </Table>
                    )}
                  </div>

                  <div>
                    <p className="mb-2 font-display text-sm font-extrabold">Ingredient requirements <span className="ml-1 text-xs font-normal text-ink-400">from recipes × predicted dish demand</span></p>
                    {d.ingredients.length === 0 ? <EmptyState icon={<Layers className="h-5 w-5" />} title="No recipe-linked demand yet" description="Add recipes to your menu items in Inventory so ingredient demand can be calculated automatically." /> : (
                      <Table headers={['Ingredient', 'In stock', 'Min level', 'Needed / day', `Needed · ${d.days}d`, 'Shortfall', 'Est. reorder cost']}>
                        {d.ingredients.map((ing) => (
                          <tr key={ing.ingredientId} className={ing.shortfall > 0 ? 'bg-rose-50/50 dark:bg-rose-900/10' : undefined}>
                            <td className="px-3 py-2.5 text-sm font-bold">{ing.name} <span className="text-[10px] font-normal text-ink-400">({ing.unit})</span></td>
                            <td className="tabular px-3 py-2.5 text-sm">{ing.currentStock}</td>
                            <td className="tabular px-3 py-2.5 text-xs text-ink-500">{ing.minQuantity}</td>
                            <td className="tabular px-3 py-2.5 text-xs text-ink-500">{ing.requiredPerDay}</td>
                            <td className="tabular px-3 py-2.5 text-sm font-bold">{ing.requiredTotal}</td>
                            <td className="px-3 py-2.5">{ing.shortfall > 0 ? <Badge tone="danger">{ing.shortfall} {ing.unit} short</Badge> : <Badge tone="success">Covered</Badge>}</td>
                            <td className="tabular px-3 py-2.5 text-sm font-extrabold">{ing.shortfall > 0 ? money(ing.estimatedCost) : '—'}</td>
                          </tr>
                        ))}
                      </Table>
                    )}
                    <p className="mt-2 text-[11px] text-ink-400">{d.note}</p>
                  </div>
                </div>
              );
            })()}
      </Card>
    </div>
  );
}

/* ---------------------------- menu intelligence ---------------------------- */
function MenuIntelligenceTab({ scopeQuery }: { scopeQuery: string }) {
  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState<'all' | MenuClass>('all');
  const query = useQuery<MenuIntelligence>({
    queryKey: ['ai-menu-intelligence', days, scopeQuery],
    queryFn: () => api(`/api/ai/menu-intelligence?days=${days}${scopeQuery ? `&${scopeQuery}` : ''}`),
  });
  if (query.isPending) return <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div><Skeleton className="h-72 w-full" /></div>;
  if (query.isError) return <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not analyse the menu" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>;
  const d = query.data!;
  const rows = filter === 'all' ? d.items : d.items.filter((i) => i.classification === filter);
  const classOrder: MenuClass[] = ['star', 'plowhorse', 'puzzle', 'dog'];

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Menu engineering matrix</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">Every available dish is scored on popularity (quantity sold vs the average dish) and profitability (margin after recipe cost vs the average dish), then placed into one of four classic menu-engineering categories.</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
            {[30, 60, 90, 180].map((x) => <option key={x} value={x}>Last {x} days</option>)}
          </Select>
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Menu items analysed" value={d.totals.items} delta={`Avg qty sold ${d.thresholds.avgQtySold} · Avg margin ${money(d.thresholds.avgMarginPerItem)}`} icon={<Utensils className="h-5 w-5" />} tone="ember" />
        <Kpi label="Revenue in period" value={money(d.totals.revenue)} delta={`Last ${d.days} days · non-cancelled orders`} icon={<TrendingUp className="h-5 w-5" />} tone="sky" />
        <Kpi label="Estimated gross profit" value={money(d.totals.estimatedGrossProfit)} delta="Using recipe costs where available" icon={<Sparkles className="h-5 w-5" />} tone="mint" />
        <Kpi label="Estimated margin" value={`${d.totals.estimatedMarginPercent}%`} delta={`Uncosted dishes assume ${Math.round(d.thresholds.estimatedCostRatio * 100)}% food cost`} icon={<Target className="h-5 w-5" />} tone="rose" />
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {classOrder.map((key) => {
          const meta = CLASS_TONE[key];
          const s = d.summary[key];
          return (
            <button key={key} type="button" onClick={() => setFilter(filter === key ? 'all' : key)} className={cx('rounded-3xl border bg-white p-4 text-left transition dark:bg-ink-900', filter === key ? 'border-ember-500 ring-2 ring-ember-500/20' : 'border-ink-200/70 hover:border-ink-300 dark:border-ink-800')}>
              <div className="flex items-center justify-between">
                <span className={cx('inline-flex items-center gap-1.5 text-sm font-extrabold', meta.text)}>{meta.icon}{s.label}{key === 'star' ? 's' : key === 'plowhorse' ? 's' : key === 'puzzle' ? 's' : 's'}</span>
                <span className="font-display text-2xl font-extrabold">{s.count}</span>
              </div>
              <p className="mt-1 text-xs font-bold text-ink-500">{money(s.revenue)} revenue</p>
              <p className="mt-2 text-[11px] leading-relaxed text-ink-500">{s.advice}</p>
            </button>
          );
        })}
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-col gap-2 p-5 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-base font-extrabold">Dish-by-dish breakdown {filter !== 'all' && <Badge tone={CLASS_TONE[filter].badge} className="ml-1.5 align-middle">{d.summary[filter].label}s only</Badge>}</p>
            <p className="text-xs text-ink-400">Margins are estimates based on recipe costs. Items marked “estimated” have no saved recipe yet.</p>
          </div>
          {filter !== 'all' && <Button size="sm" variant="ghost" onClick={() => setFilter('all')}>Show all items</Button>}
        </div>
        {rows.length === 0 ? <div className="p-5 pt-0"><EmptyState icon={<Utensils className="h-5 w-5" />} title="No dishes in this category" description="Try another category or a longer time window." /></div> : (
          <Table headers={['Dish', 'Class', 'Price', 'Qty sold', 'Revenue', 'Cost / unit', 'Margin', 'Margin %', 'Popularity', 'Profitability', 'Advice']}>
            {rows.map((it) => {
              const meta = CLASS_TONE[it.classification];
              return (
                <tr key={it.id}>
                  <td className="px-3 py-3"><p className="text-sm font-bold">{it.name}</p><p className="text-[11px] text-ink-400">{it.category}</p></td>
                  <td className="px-3 py-3"><Badge tone={meta.badge}>{it.classificationLabel}</Badge></td>
                  <td className="tabular px-3 py-3 text-sm">{money(it.basePrice)}</td>
                  <td className="tabular px-3 py-3 text-sm font-bold">{it.qty}</td>
                  <td className="tabular px-3 py-3 text-sm font-extrabold">{money(it.revenue)}</td>
                  <td className="tabular px-3 py-3 text-xs text-ink-500">{money(it.cost)}<span className="block text-[10px] text-ink-400">{it.costSource}</span></td>
                  <td className="tabular px-3 py-3 text-sm">{money(it.margin)}</td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className={cx('h-full rounded-full', meta.bar)} style={{ width: `${Math.min(100, Math.max(0, it.marginPercent))}%` }} /></div>
                      <span className="tabular text-xs font-bold">{it.marginPercent}%</span>
                    </div>
                  </td>
                  <td className="tabular px-3 py-3 text-xs font-semibold">{it.popularityIndex.toFixed(2)}×</td>
                  <td className="tabular px-3 py-3 text-xs font-semibold">{it.profitabilityIndex.toFixed(2)}×</td>
                  <td className="max-w-[230px] px-3 py-3 text-[11px] leading-relaxed text-ink-500">{it.advice}</td>
                </tr>
              );
            })}
          </Table>
        )}
        {d.caveats.length > 0 && (
          <div className="border-t border-ink-100 p-4 dark:border-ink-800">
            <ul className="space-y-1 text-[11px] leading-relaxed text-ink-400">{d.caveats.map((c, i) => <li key={i} className="flex gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{c}</li>)}</ul>
          </div>
        )}
      </Card>
    </div>
  );
}

/* --------------------------------- insights -------------------------------- */
function InsightsTab({ scopeQuery }: { scopeQuery: string }) {
  const [days, setDays] = useState(30);
  const query = useQuery<InsightsResponse>({
    queryKey: ['ai-insights', days, scopeQuery],
    queryFn: () => api(`/api/ai/insights?days=${days}${scopeQuery ? `&${scopeQuery}` : ''}`),
  });
  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-display text-base font-extrabold">Automated insights</p>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-500">RestroOS scans sales momentum, discounts, stock cover, peak-hour staffing, reviews, reservations and loyalty every time you open this page — and tells you what to do about what it finds.</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
            {[7, 30, 90, 180].map((x) => <option key={x} value={x}>Look back {x} days</option>)}
          </Select>
          <Button size="sm" variant="outline" icon={<RefreshCw className={cx('h-3.5 w-3.5', query.isFetching && 'animate-spin')} />} onClick={() => void query.refetch()}>Refresh</Button>
        </div>
      </Card>

      {query.isPending ? <div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
        : query.isError ? <Card><EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not generate insights" description={errMessage(query.error)} action={<Button onClick={() => void query.refetch()}>Retry</Button>} /></Card>
          : (() => {
            const d = query.data!;
            return (
              <>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <Kpi label="Insights found" value={d.summary.total} delta={`Across ${days} days of data`} icon={<Lightbulb className="h-5 w-5" />} tone="ember" />
                  <Kpi label="Critical" value={d.summary.critical} delta="Needs action now" icon={<CircleAlert className="h-5 w-5" />} tone="rose" />
                  <Kpi label="Warnings" value={d.summary.warnings} delta="Worth reviewing soon" icon={<TriangleAlert className="h-5 w-5" />} tone="sky" />
                  <Kpi label="Positives" value={d.summary.positives} delta="Things going well" icon={<CircleCheck className="h-5 w-5" />} tone="mint" />
                </div>
                {d.insights.length === 0 ? <Card><EmptyState icon={<Lightbulb className="h-5 w-5" />} title="Nothing notable yet" description="Insights appear once there is enough sales, stock and customer activity to analyse." /></Card> : (
                  <div className="grid gap-4 lg:grid-cols-2">
                    {d.insights.map((ins) => {
                      const meta = SEVERITY_META[ins.severity] ?? SEVERITY_META.info;
                      return (
                        <Card key={ins.id} className={cx('border-l-4', meta.ring)}>
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3">
                              <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-xl', ins.severity === 'critical' ? 'bg-rose-100 text-rose-600 dark:bg-rose-900/40 dark:text-rose-300' : ins.severity === 'warning' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' : ins.severity === 'positive' ? 'bg-mint-100 text-mint-600 dark:bg-mint-900/40 dark:text-mint-300' : 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300')}>{meta.icon}</span>
                              <div>
                                <p className="font-display text-base font-extrabold leading-snug">{ins.title}</p>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  <Badge tone={meta.tone}>{meta.label}</Badge>
                                  <Badge tone="neutral">{ins.category}</Badge>
                                  {ins.value && <span className="text-xs font-extrabold text-ink-600 dark:text-ink-300">{ins.value}</span>}
                                </div>
                              </div>
                            </div>
                          </div>
                          <p className="mt-3 text-sm leading-relaxed text-ink-600 dark:text-ink-300">{ins.description}</p>
                          <div className="mt-3 flex items-start gap-2 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
                            <Wand2 className="mt-0.5 h-4 w-4 shrink-0 text-ember-500" />
                            <p className="text-xs leading-relaxed text-ink-600 dark:text-ink-300"><strong className="font-extrabold text-ink-800 dark:text-white">Recommended action: </strong>{ins.action}</p>
                          </div>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </>
            );
          })()}
    </div>
  );
}

/* --------------------------- growth (upsell & geo) -------------------------- */
function GrowthTab({ scopeQuery }: { scopeQuery: string }) {
  const [rangeDays, setRangeDays] = useState(30);
  const { fromIso, toIso } = useMemo(() => lastNDays(rangeDays), [rangeDays]);
  const scopePart = scopeQuery ? `&${scopeQuery}` : '';
  const upsell = useQuery<UpsellReport>({ queryKey: ['upsell-report', fromIso, toIso, scopeQuery], queryFn: () => api(`/api/admin/upsell-report?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}${scopePart}`) });
  const geo = useQuery<GeoReport>({ queryKey: ['geo-report', fromIso, toIso, scopeQuery], queryFn: () => api(`/api/admin/geo-report?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}${scopePart}`) });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-ink-500">Last {rangeDays} days · {scopeQuery ? 'all outlets' : 'active outlet'}</p>
        <div className="inline-flex rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
          {[7, 30, 90].map((d) => (
            <button key={d} onClick={() => setRangeDays(d)} className={cx('rounded-lg px-3 py-1.5 text-xs font-bold transition', rangeDays === d ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500')}>{d} days</button>
          ))}
        </div>
      </div>

      {/* ---------------------------- upsell analytics --------------------------- */}
      <Card>
        <CardHeader title="AI upselling performance" subtitle="How guests respond to complementary-item and combo suggestions on the menu and kiosk." action={<Badge tone="ember"><Sparkles className="mr-1 inline h-3 w-3" />Smart upsell</Badge>} />
        {upsell.isPending ? <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
          : upsell.isError ? <EmptyState icon={<CircleAlert className="h-5 w-5" />} title="Could not load upselling analytics" description={errMessage(upsell.error)} action={<Button onClick={() => void upsell.refetch()}>Retry</Button>} />
            : (() => {
              const s = upsell.data!.summary;
              return (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                    <Kpi label="Suggestions shown" value={s.displayed} delta={`${s.sessions} guest session${s.sessions === 1 ? '' : 's'}`} icon={<Sparkles className="h-5 w-5" />} tone="sky" />
                    <Kpi label="Accepted" value={s.accepted} delta={`${s.combosAccepted} via combos · ${s.dismissed} dismissed`} icon={<CircleCheck className="h-5 w-5" />} tone="mint" />
                    <Kpi label="Conversion rate" value={`${s.conversionRatePercent}%`} delta="Accepted ÷ shown" icon={<Target className="h-5 w-5" />} tone="ember" />
                    <Kpi label="Additional revenue" value={money(s.additionalRevenue)} delta="Attributed to accepted suggestions" icon={<Zap className="h-5 w-5" />} tone="mint" />
                    <Kpi label="Avg uplift / session" value={s.sessions ? money(Math.round(s.additionalRevenue / s.sessions)) : '—'} delta="Additional revenue per guest session" icon={<TrendingUp className="h-5 w-5" />} tone="rose" />
                  </div>
                  <div className="grid gap-4 xl:grid-cols-2">
                    <div>
                      <p className="mb-2 font-display text-sm font-extrabold">Best suggestion sources</p>
                      {upsell.data!.topSources.length === 0 ? <EmptyState icon={<Sparkles className="h-5 w-5" />} title="No upsell events yet" description="When guests open the menu or kiosk, complementary suggestions get shown and tracked here." /> : (
                        <Table headers={['Source item', 'Shown', 'Accepted', 'Conv.', 'Revenue']}>
                          {upsell.data!.topSources.map((src) => (
                            <tr key={src.menuItemId}>
                              <td className="px-3 py-2.5 text-sm font-bold">{src.name}</td>
                              <td className="tabular px-3 py-2.5 text-sm">{src.shown}</td>
                              <td className="tabular px-3 py-2.5 text-sm font-bold">{src.accepted}</td>
                              <td className="px-3 py-2.5"><Badge tone={src.conversionRatePercent >= 25 ? 'success' : src.conversionRatePercent >= 10 ? 'warning' : 'neutral'}>{src.conversionRatePercent}%</Badge></td>
                              <td className="tabular px-3 py-2.5 text-sm font-extrabold">{money(src.revenue)}</td>
                            </tr>
                          ))}
                        </Table>
                      )}
                    </div>
                    <div className="space-y-4">
                      <div>
                        <p className="mb-2 font-display text-sm font-extrabold">Event mix</p>
                        {upsell.data!.byType.length === 0 ? <p className="text-xs text-ink-400">No events recorded yet.</p> : (
                          <div className="grid grid-cols-2 gap-2">
                            {upsell.data!.byType.map((ev) => (
                              <div key={ev.eventType} className="rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
                                <p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">{ev.eventType.replace(/_/g, ' ')}</p>
                                <p className="mt-0.5 font-display text-lg font-extrabold">{ev.count}</p>
                                <p className="text-[11px] text-ink-500">{money(ev.revenue)} revenue</p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <div>
                        <p className="mb-2 font-display text-sm font-extrabold">Combo bundles accepted</p>
                        {upsell.data!.combos.length === 0 ? <p className="text-xs text-ink-400">No combos accepted in this period.</p> : (
                          <ul className="space-y-1.5">
                            {upsell.data!.combos.map((c, i) => (
                              <li key={i} className="flex items-center justify-between rounded-xl bg-ink-50 px-3 py-2 text-xs dark:bg-ink-950">
                                <span className="font-bold">{c.comboPrice != null ? `Combo at ${money(c.comboPrice)}` : 'Combo bundle'}</span>
                                <span className="text-ink-500">{c.times}× accepted · <strong className="text-ink-800 dark:text-ink-100">{money(c.revenue)}</strong></span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
      </Card>

      {/* ----------------------------- geo shield ------------------------------- */}
      <Card>
        <CardHeader title="Anti-fake order shield · geo verification" subtitle="Location checks performed on table QR and kiosk sessions before an order is accepted." action={<Badge tone="success"><ShieldCheck className="mr-1 inline h-3 w-3" />Geo-fence</Badge>} />
        {geo.isPending ? <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
          : geo.isError ? <EmptyState icon={<ShieldAlert className="h-5 w-5" />} title="Could not load geo verification report" description={errMessage(geo.error)} action={<Button onClick={() => void geo.refetch()}>Retry</Button>} />
            : (() => {
              const g = geo.data!;
              const s = g.summary;
              const blocked = s.outside + s.flagged;
              return (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
                    <Kpi label="Location checks" value={s.total} delta={`${s.skipped} skipped (geo off)`} icon={<ShieldCheck className="h-5 w-5" />} tone="sky" />
                    <Kpi label="Verified nearby" value={s.verified} delta="Inside the outlet radius" icon={<CircleCheck className="h-5 w-5" />} tone="mint" />
                    <Kpi label="Blocked" value={blocked} delta={`${s.outside} outside · ${s.flagged} flagged`} icon={<ShieldAlert className="h-5 w-5" />} tone="rose" />
                    <Kpi label="Staff fallbacks" value={s.fallback} delta="Approved in person at the table" icon={<Zap className="h-5 w-5" />} tone="ember" />
                    <Kpi label="Avg risk score" value={s.avgRiskScore} delta="0 = trusted · 100 = high risk" icon={<Target className="h-5 w-5" />} tone="rose" />
                    <Kpi label="Avg distance" value={s.avgDistanceMeters ? `${s.avgDistanceMeters} m` : '—'} delta="Reported device → outlet" icon={<Layers className="h-5 w-5" />} tone="sky" />
                  </div>

                  <div className="grid gap-4 xl:grid-cols-2">
                    <div>
                      <p className="mb-2 font-display text-sm font-extrabold">Checks by result</p>
                      {g.byResult.length === 0 ? <p className="text-xs text-ink-400">No location checks recorded in this period. Enable geo-fencing under Settings → Geo-fence &amp; shield.</p> : (
                        <div className="space-y-3">
                          {g.byResult.map((r) => {
                            const share = s.total ? Math.round((r.count / s.total) * 1000) / 10 : 0;
                            const tone = r.result === 'verified' ? 'bg-mint-500' : r.result === 'fallback' ? 'bg-ember-500' : r.result === 'skipped' ? 'bg-ink-300 dark:bg-ink-600' : 'bg-rose-500';
                            return (
                              <div key={r.result}>
                                <div className="mb-1 flex items-center justify-between text-xs"><span className="font-bold capitalize">{r.result === 'outside' ? 'Outside radius' : r.result}</span><span className="tabular font-bold">{r.count} <span className="font-normal text-ink-400">· {share}%</span></span></div>
                                <div className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className={cx('h-full rounded-full', tone)} style={{ width: `${Math.max(2, share)}%` }} /></div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <div>
                      <p className="mb-2 font-display text-sm font-extrabold">Daily checks <span className="ml-1 text-xs font-normal text-ink-400">blocked in rose</span></p>
                      {g.trend.length === 0 ? <div className="grid h-32 place-items-center text-xs text-ink-400">No trend data yet</div> : (
                        <div className="flex h-36 items-end gap-1.5 overflow-x-auto">
                          {g.trend.map((t) => {
                            const max = Math.max(1, ...g.trend.map((x) => x.checks));
                            return (
                              <div key={t.date} className="flex h-full min-w-[18px] flex-1 flex-col items-center justify-end gap-1" title={`${t.date}: ${t.checks} checks · ${t.verified} verified/skipped · ${t.blocked} blocked`}>
                                <div className="relative flex w-full max-w-[26px] flex-col justify-end overflow-hidden rounded-t-md bg-sky-400/80" style={{ height: `${Math.max(3, (t.checks / max) * 100)}%` }}>
                                  <div className="w-full bg-rose-500" style={{ height: `${t.checks ? (t.blocked / t.checks) * 100 : 0}%` }} />
                                </div>
                                <span className="text-[9px] text-ink-400">{shortDate(t.date)}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <p className="mb-2 font-display text-sm font-extrabold">Recent blocked verifications</p>
                    {g.recentFlags.length === 0 ? <EmptyState icon={<ShieldCheck className="h-5 w-5" />} title="No blocked sessions in this period" description="Orders placed near your outlets are passing the geo-fence. Suspicious attempts would appear here." /> : (
                      <Table headers={['When', 'Result', 'Risk', 'Distance', 'Table', 'Reasons']}>
                        {g.recentFlags.map((f) => (
                          <tr key={f.id}>
                            <td className="px-3 py-2.5 text-xs text-ink-500" title={dateTime(f.createdAt)}>{relativeTime(f.createdAt)}</td>
                            <td className="px-3 py-2.5"><Badge tone={f.result === 'flagged' ? 'danger' : 'warning'}>{f.result === 'outside' ? 'Outside radius' : f.result}</Badge></td>
                            <td className="tabular px-3 py-2.5 text-sm font-extrabold">{f.riskScore}</td>
                            <td className="tabular px-3 py-2.5 text-xs text-ink-500">{f.distanceMeters != null ? `${Math.round(f.distanceMeters)} m` : '—'}{f.radiusMeters != null ? ` / ${Math.round(f.radiusMeters)} m` : ''}</td>
                            <td className="px-3 py-2.5 font-mono text-xs">{f.tableCode ?? '—'}</td>
                            <td className="max-w-[280px] px-3 py-2.5 text-[11px] text-ink-500">{f.reasons.length ? f.reasons.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join(' · ') : '—'}</td>
                          </tr>
                        ))}
                      </Table>
                    )}
                  </div>
                </div>
              );
            })()}
      </Card>
    </div>
  );
}

/* -------------------------------- settings -------------------------------- */
function SettingsTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const config = useQuery<AiConfig>({ queryKey: ['ai-config'], queryFn: () => api('/api/ai/config') });
  const [form, setForm] = useState<{ enabled: boolean; provider: AiConfig['provider']; model: string; apiUrl: string; apiKey: string; features: AiConfig['features'] }>({
    enabled: true, provider: 'builtin', model: '', apiUrl: '', apiKey: '', features: { assistant: true, forecasting: true, menuIntelligence: true, upselling: true },
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!config.data) return;
    const c = config.data;
    setForm({ enabled: c.enabled, provider: c.provider, model: c.model ?? '', apiUrl: c.apiUrl ?? '', apiKey: '', features: { ...c.features } });
  }, [config.data]);

  const save = async () => {
    if (form.provider !== 'builtin') {
      if (!form.model.trim()) { toast('Model is required', 'Enter the model name your provider expects.', 'error'); return; }
      if (!/^https:\/\/\S+$/i.test(form.apiUrl.trim())) { toast('Valid API URL is required', 'Enter the provider endpoint starting with https://', 'error'); return; }
      if (!config.data?.hasApiKey && !form.apiKey.trim()) { toast('API key is required', 'Enter the key for the selected provider, or switch back to the built-in engine.', 'error'); return; }
    }
    setSaving(true);
    try {
      await api('/api/ai/config', {
        method: 'PUT',
        body: {
          enabled: form.enabled, provider: form.provider, model: form.model.trim() || null, apiUrl: form.apiUrl.trim() || null,
          ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}), features: form.features,
        },
      });
      toast('AI settings saved', 'Your configuration has been updated.');
      await queryClient.invalidateQueries({ queryKey: ['ai-config'] });
    } catch (error) { toast('Could not save AI settings', errMessage(error), 'error'); }
    finally { setSaving(false); }
  };

  if (config.isPending) return <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-96 w-full lg:col-span-2" /><Skeleton className="h-64 w-full" /></div>;
  if (config.isError) return <Card><EmptyState icon={<Settings2 className="h-5 w-5" />} title="Could not load AI configuration" description={errMessage(config.error)} action={<Button onClick={() => void config.refetch()}>Retry</Button>} /></Card>;
  const c = config.data;

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card>
          <CardHeader title="AI engine" subtitle="Control which intelligence features are available to your team." action={<Badge tone={c.enabled ? 'success' : 'neutral'}>{c.enabled ? 'Enabled' : 'Disabled'}</Badge>} />
          <div className="space-y-4">
            <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="AI features enabled" description="When off, AI insights, forecasts and the assistant are flagged as disabled for staff. Existing analytics pages continue to work." />
            <div>
              <p className="label">Engine provider</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {PROVIDERS.map((p) => (
                  <button key={p.id} type="button" onClick={() => setForm({ ...form, provider: p.id })} className={cx('rounded-2xl border p-3 text-left transition', form.provider === p.id ? 'border-ember-500 bg-ember-50 dark:bg-ember-900/20' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                    <p className="flex items-center gap-2 text-sm font-extrabold">{p.id === 'builtin' ? <Cpu className="h-4 w-4 text-ember-500" /> : <BrainCircuit className="h-4 w-4 text-sky-500" />}{p.label}</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-ink-500">{p.hint}</p>
                  </button>
                ))}
              </div>
            </div>
            {form.provider !== 'builtin' && (
              <div className="grid gap-3 rounded-2xl border border-ink-200 p-4 dark:border-ink-800 sm:grid-cols-2">
                <Field label="Model" hint="e.g. gpt-4o-mini, claude-3-5-sonnet"><Input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="Model identifier" maxLength={120} /></Field>
                <Field label="API URL" hint="Full endpoint URL (https)"><Input value={form.apiUrl} onChange={(e) => setForm({ ...form, apiUrl: e.target.value })} placeholder="https://api.provider.com/v1/chat" maxLength={300} /></Field>
                <Field label="API key" hint={c.hasApiKey ? 'A key is already saved. Leave blank to keep it, or type to replace.' : 'Stored server-side and never shown again.'} className="sm:col-span-2">
                  <Input type="password" autoComplete="off" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder={c.hasApiKey ? '•••••••• (saved — type to replace)' : 'Paste your API key'} maxLength={300} />
                </Field>
              </div>
            )}
            {c.hasApiKey && <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-mint-600"><KeyRound className="h-3.5 w-3.5" />An API key is saved for this restaurant.</p>}
            <div className="flex justify-end"><Button loading={saving} icon={<Save className="h-4 w-4" />} onClick={() => void save()}>Save AI settings</Button></div>
          </div>
        </Card>

        <Card>
          <CardHeader title="Feature switches" subtitle="Turn individual intelligence features on or off for your team." />
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              { key: 'assistant' as const, title: 'Assistant', text: 'Plain-language questions answered from live restaurant data.', icon: <Bot className="h-4 w-4" /> },
              { key: 'forecasting' as const, title: 'Sales & demand forecasting', text: 'Predict upcoming sales and ingredient requirements.', icon: <TrendingUp className="h-4 w-4" /> },
              { key: 'menuIntelligence' as const, title: 'Menu intelligence', text: 'Star / plowhorse / puzzle / dog classification with advice.', icon: <Utensils className="h-4 w-4" /> },
              { key: 'upselling' as const, title: 'Smart upselling', text: 'Complementary and combo suggestions shown to guests.', icon: <Sparkles className="h-4 w-4" /> },
            ]).map((f) => (
              <div key={f.key} className="rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
                <p className="flex items-center gap-2 text-sm font-extrabold"><span className="grid h-7 w-7 place-items-center rounded-lg bg-white text-ember-600 shadow-sm dark:bg-ink-900 dark:text-ember-300">{f.icon}</span>{f.title}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-ink-500">{f.text}</p>
                <div className="mt-3"><Toggle checked={form.features[f.key]} onChange={(v) => setForm({ ...form, features: { ...form.features, [f.key]: v } })} label={form.features[f.key] ? 'Enabled' : 'Disabled'} /></div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="space-y-4">
        <Card className="bg-ink-900 text-white dark:bg-ink-900">
          <p className="flex items-center gap-2 font-display text-base font-extrabold"><ShieldCheck className="h-5 w-5 text-mint-300" />How RestroOS AI works</p>
          <p className="mt-2 text-xs leading-relaxed text-white/75">{c.note ?? 'RestroOS uses a built-in analytics engine grounded in your restaurant data. External LLM providers are optional.'}</p>
          <ul className="mt-3 space-y-2 text-xs text-white/70">
            <li className="flex gap-2"><CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mint-300" />All answers, forecasts and scores are computed from your own orders, stock, recipes, customers and feedback.</li>
            <li className="flex gap-2"><CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mint-300" />No customer names, phone numbers or emails are sent anywhere by the analytics engine.</li>
            <li className="flex gap-2"><CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mint-300" />Provider credentials are stored encrypted at rest and masked in every API response.</li>
          </ul>
        </Card>
        <Card>
          <p className="font-display text-sm font-extrabold">Available capabilities</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(c.availableCapabilities ?? ['assistant', 'sales_forecast', 'demand_forecast', 'menu_intelligence', 'insights', 'upsell_analytics']).map((cap) => (
              <Badge key={cap} tone="neutral">{cap.replace(/_/g, ' ')}</Badge>
            ))}
          </div>
        </Card>
        <Card className="bg-amber-50/70 dark:bg-amber-900/10">
          <p className="flex items-center gap-2 font-display text-sm font-extrabold text-amber-800 dark:text-amber-300"><Info className="h-4 w-4" />Forecasts are estimates</p>
          <p className="mt-1.5 text-xs leading-relaxed text-amber-800/80 dark:text-amber-200/70">Statistical projections don't know about holidays, weather, competing events or sudden supply issues. Use them as a planning aid alongside your own judgement.</p>
        </Card>
      </div>
    </div>
  );
}
