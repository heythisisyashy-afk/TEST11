import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  BarChart3, Bell, Bot, Boxes, CalendarClock, ChevronDown, CircleUser, ClipboardList,
  Cpu, LayoutDashboard, LogOut, Menu, Moon, Package, PieChart, QrCode, Receipt, Settings2,
  ShoppingBag, Store, Sun, Table2, Truck, Users, UtensilsCrossed, Wallet, X,
} from 'lucide-react';
import type { Permission } from '@restro/shared';
import { useAuth } from '../lib/auth';
import { cx, initials } from '../lib/format';
import { IconButton } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  perm?: Permission;
  roles?: string[];
}

const ALL_NAV: NavItem[] = [
  { to: '/app/dashboard', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
  { to: '/app/pos', label: 'POS / Billing', icon: <Wallet className="h-4 w-4" />, perm: 'pos.access' },
  { to: '/app/orders', label: 'Orders', icon: <ClipboardList className="h-4 w-4" />, perm: 'order.view' },
  { to: '/app/kds', label: 'Kitchen Display', icon: <Cpu className="h-4 w-4" />, perm: 'kds.access' },
  { to: '/app/waiter', label: 'Captain App', icon: <UtensilsCrossed className="h-4 w-4" />, perm: 'waiter.access' },
  { to: '/app/menu', label: 'Menu Manager', icon: <UtensilsCrossed className="h-4 w-4" />, perm: 'menu.manage' },
  { to: '/app/tables', label: 'Tables & QR', icon: <QrCode className="h-4 w-4" />, perm: 'table.manage' },
  { to: '/app/inventory', label: 'Inventory', icon: <Package className="h-4 w-4" />, perm: 'inventory.manage' },
  { to: '/app/crm', label: 'Customers & CRM', icon: <CircleUser className="h-4 w-4" />, perm: 'crm.manage' },
  { to: '/app/reservations', label: 'Reservations', icon: <CalendarClock className="h-4 w-4" /> },
  { to: '/app/delivery', label: 'Delivery', icon: <Truck className="h-4 w-4" /> },
  { to: '/app/reports', label: 'Reports', icon: <BarChart3 className="h-4 w-4" />, perm: 'report.view' },
  { to: '/app/ai', label: 'AI Insights', icon: <Bot className="h-4 w-4" />, perm: 'report.view' },
  { to: '/app/notifications', label: 'Notifications', icon: <Bell className="h-4 w-4" /> },
  { to: '/app/branches', label: 'Branches', icon: <Store className="h-4 w-4" />, perm: 'branch.manage' },
  { to: '/app/staff', label: 'Staff & Shifts', icon: <Users className="h-4 w-4" />, perm: 'staff.manage' },
  { to: '/app/settings', label: 'Settings', icon: <Settings2 className="h-4 w-4" />, perm: 'settings.manage' },
  { to: '/app/platform', label: 'Platform Admin', icon: <Boxes className="h-4 w-4" />, roles: ['super_admin'] },
  { to: '/app/analytics', label: 'Analytics', icon: <PieChart className="h-4 w-4" />, roles: ['chef'] },
  { to: '/app/requests', label: 'Guest Requests', icon: <Bell className="h-4 w-4" />, roles: ['waiter', 'manager', 'owner'] },
  { to: '/app/invoices', label: 'Invoices', icon: <Receipt className="h-4 w-4" />, perm: 'bill.generate' },
];

function useTheme() {
  const [dark, setDark] = useState(() => localStorage.getItem('restro_theme') === 'dark' || (!localStorage.getItem('restro_theme') && window.matchMedia('(prefers-color-scheme: dark)').matches));
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('restro_theme', dark ? 'dark' : 'light');
  }, [dark]);
  return { dark, toggle: () => setDark((d) => !d) };
}

export function AppShell() {
  const { user, branches, activeBranchId, setBranch, logout, hasPerm } = useAuth();
  const navigate = useNavigate();
  const { dark, toggle } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);

  const items = ALL_NAV.filter((item) => {
    if (item.roles && !item.roles.some((r) => user?.roles.includes(r as never))) return false;
    if (item.perm && !hasPerm(item.perm)) return false;
    if (user?.roles.includes('cashier') && !['/app/pos', '/app/orders', '/app/invoices', '/app/notifications'].includes(item.to)) return false;
    if (user?.roles.includes('waiter') && !['/app/waiter', '/app/tables', '/app/requests', '/app/notifications', '/app/orders'].includes(item.to)) return false;
    if (user?.roles.includes('chef') && !['/app/kds', '/app/analytics', '/app/notifications'].includes(item.to)) return false;
    return true;
  });

  const primary = items.slice(0, 4);
  const linkClass = ({ isActive }: { isActive: boolean }) => cx(
    'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition',
    isActive
      ? 'bg-ember-50 text-ember-700 dark:bg-ember-900/30 dark:text-ember-300'
      : 'text-ink-500 hover:bg-ink-100 hover:text-ink-900 dark:text-ink-400 dark:hover:bg-ink-800 dark:hover:text-white',
  );

  return (
    <div className="min-h-screen bg-ink-50 dark:bg-ink-950">
      <aside className={cx('fixed inset-y-0 left-0 z-40 w-64 border-r border-ink-200/70 bg-white transition-transform dark:border-ink-800 dark:bg-ink-900 lg:translate-x-0', mobileOpen ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex h-16 items-center justify-between px-5">
          <NavLink to="/app/dashboard" className="flex items-center gap-2" onClick={() => setMobileOpen(false)}>
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-ember-500 font-display text-lg font-black text-white">R</div>
            <div><p className="font-display text-lg font-extrabold leading-none">RestroOS</p><p className="text-[10px] font-semibold uppercase tracking-widest text-ink-400">Operations</p></div>
          </NavLink>
          <IconButton label="Close menu" className="lg:hidden" onClick={() => setMobileOpen(false)}><X className="h-5 w-5" /></IconButton>
        </div>
        <nav className="no-scrollbar flex h-[calc(100vh-4rem)] flex-col gap-1 overflow-y-auto px-3 pb-6">
          <p className="px-3 pb-1 pt-3 text-[10px] font-bold uppercase tracking-widest text-ink-400">Workspace</p>
          {items.map((item) => (
            <NavLink key={item.to} to={item.to} className={linkClass} onClick={() => setMobileOpen(false)}>
              {item.icon}<span>{item.label}</span>
            </NavLink>
          ))}
          <div className="mt-auto rounded-2xl bg-gradient-to-br from-ink-900 to-ink-700 p-4 text-white dark:from-ember-900 dark:to-ink-900">
            <p className="text-xs font-semibold text-white/70">Install RestroOS</p>
            <p className="mt-1 text-sm font-bold">Work offline, stay fast</p>
            <button onClick={() => navigate('/install')} className="mt-3 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold">How to install →</button>
          </div>
        </nav>
      </aside>

      {mobileOpen && <div className="fixed inset-0 z-30 bg-ink-950/40 lg:hidden" onClick={() => setMobileOpen(false)} />}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-ink-200/70 bg-white/80 px-4 backdrop-blur-xl dark:border-ink-800 dark:bg-ink-900/80 sm:px-6">
          <IconButton label="Open menu" className="lg:hidden" onClick={() => setMobileOpen(true)}><Menu className="h-5 w-5" /></IconButton>
          <div className="hidden min-w-0 flex-1 sm:block">
            <p className="truncate text-sm font-semibold text-ink-800 dark:text-white">Welcome back, {user?.name?.split(' ')[0] ?? 'team'} 👋</p>
            <p className="truncate text-xs text-ink-400">Everything happening across your restaurant today</p>
          </div>
          <div className="flex-1 sm:hidden" />
          {branches.length > 0 && (
            <select
              value={activeBranchId ?? ''}
              onChange={(e) => setBranch(e.target.value)}
              className="max-w-[140px] rounded-xl border border-ink-200 bg-white px-2.5 py-2 text-xs font-semibold dark:border-ink-700 dark:bg-ink-950 sm:max-w-[200px]"
            >
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <IconButton label="Toggle theme" onClick={toggle}>{dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}</IconButton>
          <NavLink to="/app/notifications"><IconButton label="Notifications"><Bell className="h-5 w-5" /></IconButton></NavLink>
          <div className="relative">
            <button onClick={() => setUserOpen((v) => !v)} className="flex items-center gap-2 rounded-xl p-1 pr-2 hover:bg-ink-100 dark:hover:bg-ink-800">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-ember-100 text-xs font-bold text-ember-700 dark:bg-ember-900/40 dark:text-ember-300">{initials(user?.name ?? 'User')}</span>
              <ChevronDown className="hidden h-4 w-4 text-ink-400 sm:block" />
            </button>
            {userOpen && (
              <div className="absolute right-0 top-11 z-50 w-56 overflow-hidden rounded-xl border border-ink-200 bg-white p-1 shadow-xl dark:border-ink-700 dark:bg-ink-900">
                <div className="border-b border-ink-100 px-3 py-2 dark:border-ink-800">
                  <p className="truncate text-sm font-semibold">{user?.name}</p>
                  <p className="truncate text-xs text-ink-400">{user?.email ?? user?.phone}</p>
                </div>
                <NavLink to="/app/settings" onClick={() => setUserOpen(false)} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-ink-100 dark:hover:bg-ink-800"><Settings2 className="h-4 w-4" />Settings</NavLink>
                <button onClick={() => void logout().then(() => navigate('/login'))} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20"><LogOut className="h-4 w-4" />Sign out</button>
              </div>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-[1600px] p-4 pb-24 sm:p-6 lg:pb-6"><Outlet /></main>
      </div>

      <nav className="fixed bottom-0 left-0 right-0 z-30 flex items-center justify-around border-t border-ink-200 bg-white/95 px-2 py-1.5 backdrop-blur dark:border-ink-800 dark:bg-ink-900/95 lg:hidden">
        {primary.map((item) => (
          <NavLink key={item.to} to={item.to} className={({ isActive }) => cx('flex min-w-16 flex-col items-center gap-0.5 rounded-lg px-2 py-1.5 text-[10px] font-semibold', isActive ? 'text-ember-600' : 'text-ink-400')}>
            {item.icon}<span className="truncate">{item.label.split(' ')[0]}</span>
          </NavLink>
        ))}
        <button onClick={() => setMobileOpen(true)} className="flex min-w-16 flex-col items-center gap-0.5 py-1.5 text-[10px] font-semibold text-ink-400"><Menu className="h-4 w-4" />More</button>
      </nav>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink-900 dark:text-white sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { ready, user } = useAuth();
  const navigate = useNavigate();
  useEffect(() => { if (ready && !user) navigate('/login', { replace: true }); }, [ready, user, navigate]);
  if (!ready || !user) return <div className="grid min-h-screen place-items-center"><div className="text-center"><div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-ember-200 border-t-ember-500" /><p className="mt-3 text-sm text-ink-500">Loading your workspace…</p></div></div>;
  return <>{children}</>;
}
