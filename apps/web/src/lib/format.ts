import { formatMoney, fromMinor, initials as sharedInitials, type OrderStatus } from '@restro/shared';

export { sharedInitials as initials };
export const money = (minor: number, currency = 'INR') => formatMoney(minor, currency);
export const plainMoney = (minor: number) => fromMinor(minor).toFixed(2);

export function dateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export function timeOnly(value: string | Date | null | undefined): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

export function relativeTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size || unit === 'second') return rtf.format(Math.round(seconds / size), unit);
  }
  return 'just now';
}

export const statusTone: Record<string, string> = {
  new: 'bg-ember-100 text-ember-700 dark:bg-ember-900/40 dark:text-ember-300',
  accepted: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
  preparing: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  ready: 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300',
  served: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300',
  completed: 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300',
  cancelled: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  paid: 'bg-mint-100 text-mint-700 dark:bg-mint-900/40 dark:text-mint-300',
  pending: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
};

export function statusLabel(status: OrderStatus | string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function cx(...values: (string | false | null | undefined)[]): string {
  return values.filter(Boolean).join(' ');
}
