import { describe, expect, it } from 'vitest';
import { cx, dateTime, initials, money, plainMoney, relativeTime, statusLabel, statusTone, timeOnly } from './format';

describe('format helpers', () => {
  it('formats integer minor units without floating point drift', () => {
    expect(plainMoney(12_500)).toBe('125.00');
    expect(plainMoney(5)).toBe('0.05');
    expect(plainMoney(0)).toBe('0.00');
    expect(money(12_500)).toContain('125');
    expect(money(12_500)).toContain('₹');
    expect(money(12_500, 'USD')).toContain('$');
  });

  it('turns snake_case statuses into readable labels and keeps tone classes', () => {
    expect(statusLabel('new')).toBe('New');
    expect(statusLabel('dine_in')).toBe('Dine In');
    expect(statusLabel('out_for_delivery')).toBe('Out For Delivery');
    expect(statusTone.new).toContain('bg-');
    expect(statusTone.completed).toBeTruthy();
    expect(statusTone.cancelled).toBeTruthy();
  });

  it('renders empty dates safely and relative times for real values', () => {
    expect(dateTime(null)).toBe('—');
    expect(dateTime(undefined)).toBe('—');
    expect(timeOnly(null)).toBe('—');
    expect(relativeTime(null)).toBe('—');
    expect(relativeTime(new Date(Date.now() - 2 * 3600_000))).toMatch(/hour/);
    expect(relativeTime(new Date(Date.now() - 3 * 86_400_000))).toMatch(/day/);
  });

  it('joins class names and derives initials', () => {
    expect(cx('a', false, null, undefined, 'b')).toBe('a b');
    expect(cx()).toBe('');
    expect(initials('Isha Sharma')).toBe('IS');
    expect(initials('arjun')).toBe('A');
  });
});
