import { Link } from 'react-router-dom';
import {
  ArrowRight, Building2, CheckCircle2, ClipboardList, Download, GlassWater,
  LayoutDashboard, MapPinCheck, MonitorSmartphone, QrCode, ShieldCheck,
  Sparkles, Store, UtensilsCrossed, UsersRound, WalletCards, type LucideIcon,
} from 'lucide-react';
import { Button, Card } from '../../components/ui';
import { cx } from '../../lib/format';

const modules: { name: string; title: string; copy: string; icon: LucideIcon; accent: string }[] = [
  { name: 'QR Menu', title: 'Table-side QR ordering', copy: 'Guests scan, browse a translated menu and order with server-side totals — no app download.', icon: QrCode, accent: 'bg-ember-100 text-ember-600 dark:bg-ember-900/40 dark:text-ember-300' },
  { name: 'POS', title: 'Point of sale & billing', copy: 'Fast counter billing, splits, coupons, refunds and invoices with strict idempotency.', icon: WalletCards, accent: 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300' },
  { name: 'KDS', title: 'Browser kitchen display', copy: 'Live ticket routing by station, prep timers and item-level status in real time.', icon: ClipboardList, accent: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300' },
  { name: 'Kiosk', title: 'Self-ordering kiosk', copy: 'A touch-first menu for tablets and laptops, built for busy counters and old hardware.', icon: MonitorSmartphone, accent: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300' },
  { name: 'Captain', title: 'Captain & service app', copy: 'Table states, waiter requests, transfers and attendance in one pocket-sized view.', icon: UsersRound, accent: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' },
  { name: 'Owner', title: 'Owner command centre', copy: 'Multi-branch overview, inventory, CRM, reservations and explainable AI insights.', icon: LayoutDashboard, accent: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' },
];

const highlights: { title: string; copy: string; icon: LucideIcon }[] = [
  { title: 'Geo-shield', copy: 'Verify that a QR order really comes from the table with privacy-safe location checks.', icon: MapPinCheck },
  { title: 'AI upsell', copy: 'Explainable pairings and combos that guests accept or dismiss — nothing is added silently.', icon: Sparkles },
  { title: 'Loyalty & CRM', copy: 'Guest profiles, visit history and campaigns that stay inside your tenant boundary.', icon: UsersRound },
  { title: 'Multi-branch', copy: 'One menu language, many branches — every query scoped by restaurant and branch.', icon: Building2 },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-white dark:bg-ink-950">
      <header className="sticky top-0 z-40 border-b border-ink-200/70 bg-white/80 backdrop-blur-xl dark:border-ink-800 dark:bg-ink-950/80">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-ember-500 text-white shadow-glow"><UtensilsCrossed className="h-5 w-5" /></span>
            <span className="font-display text-lg font-extrabold tracking-tight text-ink-900 dark:text-white">Restro<span className="text-ember-500">OS</span></span>
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-semibold text-ink-500 md:flex dark:text-ink-300">
            <a href="#modules" className="hover:text-ember-500">Modules</a>
            <a href="#why" className="hover:text-ember-500">Why RestroOS</a>
            <Link to="/install" className="hover:text-ember-500">Install</Link>
          </nav>
          <div className="flex items-center gap-2">
            <Link to="/login" className="hidden sm:inline-flex"><Button variant="ghost" size="sm">Log in</Button></Link>
            <Link to="/register"><Button size="sm">Start free</Button></Link>
          </div>
        </div>
      </header>

      <main>
        <section className="relative isolate overflow-hidden bg-ink-950 text-white">
          <div className="absolute inset-0 -z-10">
            <img
              src="https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=1800&q=80"
              alt=""
              aria-hidden="true"
              className="h-full w-full object-cover opacity-25"
            />
            <div className="absolute inset-0 bg-gradient-to-br from-ink-950 via-ink-950/90 to-ember-900/70" />
            <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-ember-500/20 blur-3xl" />
          </div>
          <div className="mx-auto grid max-w-7xl gap-12 px-4 py-20 sm:px-6 lg:grid-cols-[1.1fr_.9fr] lg:items-center lg:px-8 lg:py-28">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold tracking-wide text-ember-200 backdrop-blur">
                <Sparkles className="h-3.5 w-3.5" /> Built for restaurants that run on their own terms
              </span>
              <h1 className="mt-6 font-display text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl">
                One operating system for <span className="text-ember-400">every service</span>.
              </h1>
              <p className="mt-6 max-w-xl text-base leading-relaxed text-ink-200 sm:text-lg">
                QR ordering, POS, kitchen, kiosk, captain and owner tools — connected by real-time events, tenant-safe data and server-calculated money.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to="/register"><Button size="xl" icon={<ArrowRight className="h-5 w-5" />}>Start your restaurant</Button></Link>
                <Link to="/login"><Button size="xl" variant="outline" className="border-white/20 bg-white/5 text-white hover:bg-white/10 dark:border-white/20 dark:bg-white/5 dark:text-white">Log in to your dashboard</Button></Link>
              </div>
              <div className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-300">
                {['6 connected modules', 'Live order tracking', 'PWA — install anywhere', 'Server-side totals'].map((item) => (
                  <span key={item} className="inline-flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-mint-400" />{item}</span>
                ))}
              </div>
            </div>
            <div className="relative">
              <div className="absolute -inset-4 rounded-[2.5rem] bg-gradient-to-br from-ember-500/25 to-transparent blur-2xl" />
              <div className="relative overflow-hidden rounded-3xl border border-white/15 bg-white/10 p-2 shadow-2xl backdrop-blur-xl">
                <div className="overflow-hidden rounded-2xl bg-ink-900">
                  <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3 text-xs text-ink-400">
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-400" /><span className="h-2.5 w-2.5 rounded-full bg-amber-400" /><span className="h-2.5 w-2.5 rounded-full bg-mint-400" />
                    <span className="ml-2">Live service board</span>
                  </div>
                  <div className="space-y-3 p-4">
                    {[
                      { table: 'Table 04', status: 'Preparing', tone: 'bg-amber-100 text-amber-700', icon: UtensilsCrossed },
                      { table: 'Kiosk 02', status: 'Ready', tone: 'bg-mint-100 text-mint-700', icon: MonitorSmartphone },
                      { table: 'Table 11', status: 'Bill requested', tone: 'bg-sky-100 text-sky-700', icon: WalletCards },
                    ].map((row) => (
                      <div key={row.table} className="flex items-center gap-3 rounded-xl bg-white/5 p-3">
                        <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/10"><row.icon className="h-4 w-4" /></span>
                        <div className="flex-1"><p className="text-sm font-semibold">{row.table}</p><p className="text-xs text-ink-400">Order in progress</p></div>
                        <span className={cx('rounded-full px-2.5 py-1 text-[11px] font-bold', row.tone)}>{row.status}</span>
                      </div>
                    ))}
                    <div className="rounded-xl border border-dashed border-white/15 p-4 text-center text-xs text-ink-400">
                      New tickets arrive over WebSocket — no page refresh needed.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="modules" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-[.2em] text-ember-500">The platform</p>
            <h2 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-ink-900 sm:text-4xl dark:text-white">Six modules, one source of truth.</h2>
            <p className="mt-3 text-ink-500 dark:text-ink-400">Every module writes to the same order, inventory and guest records — so the floor, the kitchen and the owner always agree.</p>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {modules.map(({ name, title, copy, icon: Icon, accent }) => (
              <Card key={name} className="group relative overflow-hidden p-6 transition hover:-translate-y-1 hover:shadow-lg">
                <div className={cx('grid h-12 w-12 place-items-center rounded-2xl', accent)}><Icon className="h-6 w-6" /></div>
                <p className="mt-5 text-xs font-bold uppercase tracking-wider text-ember-500">{name}</p>
                <h3 className="mt-1 font-display text-xl font-bold text-ink-900 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-500 dark:text-ink-400">{copy}</p>
              </Card>
            ))}
          </div>
        </section>

        <section id="why" className="border-y border-ink-200/70 bg-ink-50/70 py-20 dark:border-ink-800 dark:bg-ink-900/40">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="font-display text-3xl font-extrabold tracking-tight text-ink-900 sm:text-4xl dark:text-white">Details that change the shift.</h2>
            <div className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
              {highlights.map(({ title, copy, icon: Icon }) => (
                <div key={title} className="rounded-2xl border border-ink-200/70 bg-white p-5 dark:border-ink-800 dark:bg-ink-900">
                  <Icon className="h-6 w-6 text-ember-500" />
                  <h3 className="mt-4 font-display text-lg font-bold text-ink-900 dark:text-white">{title}</h3>
                  <p className="mt-1.5 text-sm text-ink-500 dark:text-ink-400">{copy}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="relative overflow-hidden rounded-3xl bg-ink-900 px-6 py-12 text-white sm:px-12">
            <div className="absolute -right-10 -top-10 h-64 w-64 rounded-full bg-ember-500/20 blur-3xl" />
            <div className="relative flex flex-col items-start justify-between gap-8 lg:flex-row lg:items-center">
              <div>
                <div className="flex items-center gap-2 text-ember-300"><GlassWater className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-widest">Take it with you</span></div>
                <h2 className="mt-3 max-w-xl font-display text-3xl font-extrabold sm:text-4xl">Install RestroOS as an app on any device.</h2>
                <p className="mt-3 max-w-xl text-ink-300">QR menus, kiosks and staff screens work offline-first where it matters, then sync when the connection returns.</p>
              </div>
              <div className="flex flex-wrap gap-3">
                <Link to="/install"><Button size="lg" icon={<Download className="h-5 w-5" />}>Installation guide</Button></Link>
                <Link to="/login"><Button size="lg" variant="outline" className="border-white/20 bg-white/5 text-white hover:bg-white/10 dark:border-white/20 dark:bg-white/5 dark:text-white">Open dashboard</Button></Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-ink-200/70 bg-white py-10 dark:border-ink-800 dark:bg-ink-950">
        <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 sm:px-6 md:flex-row md:items-center md:justify-between lg:px-8">
          <div>
            <div className="flex items-center gap-2">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-ember-500 text-white"><Store className="h-4 w-4" /></span>
              <span className="font-display font-extrabold text-ink-900 dark:text-white">Restro<span className="text-ember-500">OS</span></span>
            </div>
            <p className="mt-2 text-sm text-ink-500">The restaurant operating system — from the first scan to the final bill.</p>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-500 dark:text-ink-400">
            <Link to="/" className="hover:text-ember-500">Home</Link>
            <Link to="/login" className="hover:text-ember-500">Log in</Link>
            <Link to="/register" className="hover:text-ember-500">Register</Link>
            <Link to="/install" className="hover:text-ember-500">Install</Link>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-ink-400"><ShieldCheck className="h-3.5 w-3.5" /> Tenant-isolated by design</p>
        </div>
      </footer>
    </div>
  );
}
