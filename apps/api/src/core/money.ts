import type { MoneyBreakdown } from '@restro/shared';

export interface TotalsInput {
  subtotal: number;
  taxBps?: number;
  serviceChargeBps?: number;
  discount?: number;
  roundOff?: boolean;
}

export function calcTotals(input: TotalsInput): MoneyBreakdown {
  const subtotal = Math.max(0, Math.round(input.subtotal));
  const discount = Math.min(subtotal, Math.max(0, Math.round(input.discount ?? 0)));
  const taxable = subtotal - discount;
  const tax = Math.round((taxable * (input.taxBps ?? 0)) / 10000);
  const serviceCharge = Math.round((subtotal * (input.serviceChargeBps ?? 0)) / 10000);
  const rawTotal = taxable + tax + serviceCharge;
  const rounded = input.roundOff === false ? rawTotal : Math.round(rawTotal / 100) * 100;
  return {
    subtotal,
    discount,
    taxable,
    tax,
    serviceCharge,
    rounding: rounded - rawTotal,
    total: rounded,
  };
}

export function bpsFromPercent(percent: number): number {
  return Math.round(percent * 100);
}
