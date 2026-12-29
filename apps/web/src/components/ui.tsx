import {
  createContext, forwardRef, useCallback, useContext, useMemo, useState,
  type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { AlertCircle, Check, Loader2, X } from 'lucide-react';
import { cx, statusLabel, statusTone } from '../lib/format';

/* ---------------------------------- Button --------------------------------- */
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success' | 'outline';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  loading?: boolean;
  icon?: ReactNode;
  full?: boolean;
};

export function Button({ variant = 'primary', size = 'md', loading, icon, full, className, children, disabled, ...rest }: ButtonProps) {
  const variants = {
    primary: 'bg-ember-500 text-white hover:bg-ember-600 shadow-sm',
    secondary: 'bg-ink-900 text-white hover:bg-ink-800 dark:bg-white dark:text-ink-900 dark:hover:bg-ink-100',
    ghost: 'bg-transparent text-ink-600 hover:bg-ink-100 dark:text-ink-300 dark:hover:bg-ink-800',
    danger: 'bg-rose-600 text-white hover:bg-rose-700',
    success: 'bg-mint-600 text-white hover:bg-mint-700',
    outline: 'border border-ink-200 bg-white text-ink-700 hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-200 dark:hover:bg-ink-800',
  } as const;
  const sizes = { sm: 'h-8 px-3 text-xs', md: 'h-10 px-4 text-sm', lg: 'h-12 px-5 text-sm', xl: 'h-14 px-6 text-base' } as const;
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx('inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition active:scale-[.98] disabled:pointer-events-none disabled:opacity-50', variants[variant], sizes[size], full && 'w-full', className)}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button aria-label={label} title={label} {...rest} className={cx('inline-flex h-9 w-9 items-center justify-center rounded-xl text-ink-500 transition hover:bg-ink-100 hover:text-ink-900 dark:text-ink-400 dark:hover:bg-ink-800 dark:hover:text-white', className)}>
      {children}
    </button>
  );
}

/* ---------------------------------- Layout --------------------------------- */
export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('card p-4 sm:p-5', className)}>{children}</div>;
}

export function CardHeader({ title, subtitle, action, className }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx('mb-4 flex items-start justify-between gap-3', className)}>
      <div>
        <h3 className="font-display text-lg font-bold text-ink-900 dark:text-white">{title}</h3>
        {subtitle && <p className="mt-0.5 text-sm text-ink-500 dark:text-ink-400">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

/* ---------------------------------- Inputs --------------------------------- */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...rest }, ref) => (
  <input ref={ref} {...rest} className={cx('input', className)} />
));
Input.displayName = 'Input';

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...rest }, ref) => (
  <textarea ref={ref} {...rest} className={cx('input min-h-24 resize-y', className)} />
));
Textarea.displayName = 'Textarea';

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...rest }, ref) => (
  <select ref={ref} {...rest} className={cx('input cursor-pointer appearance-none', className)}>{children}</select>
));
Select.displayName = 'Select';

export function Field({ label, hint, error, children, className }: { label?: string; hint?: string; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      {label && <span className="label">{label}</span>}
      {children}
      {error ? <span className="mt-1 flex items-center gap-1 text-xs text-rose-600"><AlertCircle className="h-3 w-3" />{error}</span> : hint ? <span className="mt-1 block text-xs text-ink-400">{hint}</span> : null}
    </label>
  );
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (value: boolean) => void; label: string; description?: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm font-semibold text-ink-800 dark:text-ink-100">{label}</p>
        {description && <p className="text-xs text-ink-500">{description}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx('relative h-6 w-11 shrink-0 rounded-full transition', checked ? 'bg-ember-500' : 'bg-ink-300 dark:bg-ink-700')}
      >
        <span className={cx('absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all', checked ? 'left-6' : 'left-1')} />
      </button>
    </div>
  );
}

/* ---------------------------------- Display -------------------------------- */
export function Badge({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ember'; className?: string }) {
  const tones = {
    neutral: 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300',
    success: 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300',
    warning: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    danger: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
    info: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
    ember: 'bg-ember-100 text-ember-700 dark:bg-ember-900/40 dark:text-ember-300',
  } as const;
  return <span className={cx('chip', tones[tone], className)}>{children}</span>;
}

export function StatusPill({ status }: { status: string }) {
  return <span className={cx('chip capitalize', statusTone[status] ?? statusTone.neutral)}>{statusLabel(status)}</span>;
}

export function StatCard({ label, value, delta, icon, tone = 'ember' }: { label: string; value: string | number; delta?: string; icon?: ReactNode; tone?: 'ember' | 'mint' | 'sky' | 'rose' }) {
  const tones = { ember: 'bg-ember-100 text-ember-600 dark:bg-ember-900/40', mint: 'bg-mint-100 text-mint-600 dark:bg-mint-900/40', sky: 'bg-sky-100 text-sky-600 dark:bg-sky-900/40', rose: 'bg-rose-100 text-rose-600 dark:bg-rose-900/40' } as const;
  return (
    <Card className="relative overflow-hidden">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">{label}</p>
          <p className="tabular mt-2 font-display text-2xl font-extrabold text-ink-900 dark:text-white">{value}</p>
          {delta && <p className="mt-1 text-xs font-medium text-mint-600">{delta}</p>}
        </div>
        {icon && <div className={cx('grid h-10 w-10 place-items-center rounded-xl', tones[tone])}>{icon}</div>}
      </div>
    </Card>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-xl bg-ink-200/70 dark:bg-ink-800', className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('h-5 w-5 animate-spin text-ember-500', className)} />;
}

export function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-ink-200 px-6 py-12 text-center dark:border-ink-700">
      <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-ink-100 text-ink-400 dark:bg-ink-800">{icon ?? <AlertCircle className="h-5 w-5" />}</div>
      <p className="font-display font-bold text-ink-800 dark:text-white">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-ink-500">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/* ---------------------------------- Overlays -------------------------------- */
export function Modal({ open, onClose, title, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  if (!open) return null;
  const sizes = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' } as const;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/50 p-0 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx('animate-pop w-full overflow-hidden rounded-t-3xl bg-white shadow-2xl dark:bg-ink-900 sm:rounded-2xl', sizes[size])}>
        <div className="flex items-center justify-between border-b border-ink-100 px-5 py-4 dark:border-ink-800">
          <h3 className="font-display text-lg font-bold">{title}</h3>
          <IconButton label="Close" onClick={onClose}><X className="h-5 w-5" /></IconButton>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-ink-100 px-5 py-4 dark:border-ink-800">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink-950/50 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex h-full w-full max-w-md animate-fade-up flex-col bg-white shadow-2xl dark:bg-ink-900">
        <div className="flex items-center justify-between border-b border-ink-100 px-5 py-4 dark:border-ink-800">
          <h3 className="font-display text-lg font-bold">{title}</h3>
          <IconButton label="Close" onClick={onClose}><X className="h-5 w-5" /></IconButton>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
        {footer && <div className="border-t border-ink-100 p-5 dark:border-ink-800">{footer}</div>}
      </div>
    </div>
  );
}

export function Tabs({ tabs, active, onChange, className }: { tabs: { id: string; label: string; count?: number }[]; active: string; onChange: (id: string) => void; className?: string }) {
  return (
    <div className={cx('no-scrollbar flex gap-1 overflow-x-auto rounded-xl bg-ink-100 p-1 dark:bg-ink-800', className)}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          onClick={() => onChange(tab.id)}
          className={cx('shrink-0 rounded-lg px-3 py-2 text-sm font-semibold transition', active === tab.id ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500 hover:text-ink-800 dark:hover:text-white')}
        >
          {tab.label}{tab.count !== undefined && <span className="ml-1.5 text-xs opacity-60">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Table({ headers, children, className }: { headers: string[]; children: ReactNode; className?: string }) {
  return (
    <div className={cx('overflow-x-auto', className)}>
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-400 dark:border-ink-800">
            {headers.map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-100 dark:divide-ink-800">{children}</tbody>
      </table>
    </div>
  );
}

/* ---------------------------------- Toast ---------------------------------- */
type Tone = 'success' | 'error' | 'info';
interface ToastItem { id: string; title: string; description?: string; tone: Tone }
interface ToastContextValue { toast: (title: string, description?: string, tone?: Tone) => void }
const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const toast = useCallback((title: string, description?: string, tone: Tone = 'success') => {
    const id = Math.random().toString(36).slice(2);
    setItems((prev) => [...prev, { id, title, description, tone }]);
    window.setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== id)), 4200);
  }, []);
  const value = useMemo(() => ({ toast }), [toast]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(92vw,360px)] flex-col gap-2">
        {items.map((item) => (
          <div key={item.id} className={cx('animate-fade-up rounded-xl border bg-white p-3 shadow-xl dark:bg-ink-900', item.tone === 'error' ? 'border-rose-200 dark:border-rose-900' : item.tone === 'info' ? 'border-sky-200 dark:border-sky-900' : 'border-mint-200 dark:border-mint-900')}>
            <div className="flex items-start gap-2">
              {item.tone === 'success' ? <Check className="mt-0.5 h-4 w-4 text-mint-600" /> : <AlertCircle className={cx('mt-0.5 h-4 w-4', item.tone === 'error' ? 'text-rose-600' : 'text-sky-600')} />}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-900 dark:text-white">{item.title}</p>
                {item.description && <p className="mt-0.5 text-xs text-ink-500">{item.description}</p>}
              </div>
              <button onClick={() => setItems((prev) => prev.filter((i) => i.id !== item.id))} className="text-ink-400"><X className="h-4 w-4" /></button>
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
