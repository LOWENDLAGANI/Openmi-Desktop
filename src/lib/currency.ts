/**
 * 190+ currency conversion (powered by open.er-api.com base IDR) and 3-decimal M token formatting.
 */

export const FALLBACK_IDR_RATES: Record<string, number> = {
  IDR: 1,
  MYR: 0.000275,
  USD: 0.000062,
  SGD: 0.000083,
  EUR: 0.000057,
  GBP: 0.000049,
  JPY: 0.0095,
  AUD: 0.000095,
  CAD: 0.000086,
  INR: 0.0052,
  PHP: 0.0036,
  THB: 0.00215,
  VND: 1.56,
  KRW: 0.086,
  CNY: 0.00045,
  BRL: 0.00036,
};

/**
 * Format raw Openmi quota units in millions with exact 3-decimal precision (e.g. `1.250M`).
 */
export function formatTokenBalanceM(units: number): string {
  const safe = Number.isFinite(units) ? units : 0;
  const millions = safe / 1_000_000;
  return `${millions.toFixed(3)}M`;
}

/**
 * Convert an IDR price to the target ISO-4217 currency code using live rates (or fallback).
 */
export function convertFromIdr(
  idrAmount: number,
  currencyCode: string,
  rates: Record<string, number> = FALLBACK_IDR_RATES,
): number {
  const code = currencyCode.toUpperCase();
  if (code === "IDR") return idrAmount;
  const rate = rates[code] ?? FALLBACK_IDR_RATES[code];
  if (!rate || !Number.isFinite(rate)) return idrAmount;
  return idrAmount * rate;
}

/**
 * Format an IDR amount in any of the 190+ ISO-4217 currencies via `Intl.NumberFormat`.
 */
export function formatPriceFromIdr(
  idrAmount: number,
  currencyCode: string,
  rates: Record<string, number> = FALLBACK_IDR_RATES,
): string {
  const code = currencyCode.toUpperCase();
  const converted = convertFromIdr(idrAmount, code, rates);
  const zeroDecimal = code === "IDR" || code === "JPY" || code === "KRW" || code === "VND";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      maximumFractionDigits: zeroDecimal ? 0 : 2,
      minimumFractionDigits: zeroDecimal ? 0 : 2,
    }).format(converted);
  } catch {
    return `${code} ${converted.toFixed(zeroDecimal ? 0 : 2)}`;
  }
}
