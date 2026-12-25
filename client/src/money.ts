// The functions for money. An amount is a whole number of the smallest unit of
// a currency (paise for rupees), as accounts keep them. The names, the symbols
// and the decimal places come from the currency data of the browser.

// It is slow to make a formatter, and a screen formats hundreds of amounts.
// Thus the code makes each formatter only one time.
const made = new Map<string, Intl.NumberFormat>();
/**
 * Get the number formatter for a locale and options, and make it if it is new.
 *
 * @param locale - The locale.
 * @param o - The options.
 * @returns The formatter.
 */
const numbers = (
  locale: string,
  o: Intl.NumberFormatOptions
): Intl.NumberFormat => {
  const k = locale + JSON.stringify(o);
  let n = made.get(k);
  if (!n) made.set(k, (n = new Intl.NumberFormat(locale, o)));
  return n;
};

/**
 * Get the number of decimal places of a currency.
 *
 * Each account keeps this number, thus each device reads its amounts in the
 * same way.
 *
 * @param currency - The currency code.
 * @returns The number of decimal places. The default is 2.
 */
export const minorUnits = (currency: string): number =>
  numbers('en', {style: 'currency', currency}).resolvedOptions()
    .maximumFractionDigits ?? 2;

/**
 * Get the name or the symbol of a currency.
 *
 * @param currency - The currency code.
 * @param display - "name" or "symbol".
 * @param n - The number that the name is for. It selects the singular or the
 *   plural.
 * @returns The name or the symbol.
 */
const part = (currency: string, display: 'name' | 'symbol', n: number) =>
  numbers('en', {
    style: 'currency',
    currency,
    currencyDisplay: display,
    maximumFractionDigits: 0,
  })
    .formatToParts(n)
    .find(p => p.type === 'currency')!.value;

/**
 * Get the name of a currency, for example "Indian rupee" or "US dollars".
 *
 * @param currency - The currency code.
 * @param plural - True for the plural name.
 * @returns The name.
 */
export const currencyName = (currency: string, plural = false): string =>
  part(currency, 'name', plural ? 2 : 1);
/**
 * Get the symbol of a currency, for example "₹" or "A$".
 *
 * @param currency - The currency code.
 * @returns The symbol.
 */
export const currencySymbol = (currency: string): string =>
  part(currency, 'symbol', 1);

/**
 * Format an amount, for example "₹1,20,000.00".
 *
 * Rupees have Indian grouping. Other currencies have international grouping.
 * The minus sign is a true minus sign.
 *
 * @param units - The amount, in the smallest unit.
 * @param currency - The currency code.
 * @param minor - The number of decimal places.
 * @returns The amount as text.
 */
export function formatAmount(
  units: number,
  currency: string,
  minor: number
): string {
  const n = numbers(currency === 'INR' ? 'en-IN' : 'en', {
    style: 'currency',
    currency,
    minimumFractionDigits: minor,
    maximumFractionDigits: minor,
  });
  return joinAmount(n.formatToParts(units / 10 ** minor));
}

/**
 * Tell if a part is a currency symbol, not a letter code.
 *
 * @param p - The part, if any.
 * @returns True for a symbol such as "₹".
 */
const symbol = (p?: Intl.NumberFormatPart) =>
  p?.type === 'currency' && !/\p{L}/u.test(p.value);

/**
 * Join the parts of a formatted amount.
 *
 * There is no space after a symbol. Safari adds one in en-IN ("₹ 1,500.00"). A
 * letter code keeps its space ("CHF 1,500.00").
 *
 * @param parts - The parts.
 * @returns The amount as text, with a true minus sign.
 */
export function joinAmount(parts: Intl.NumberFormatPart[]): string {
  return parts
    .filter(
      (p, i) =>
        !(
          p.type === 'literal' &&
          /^\s+$/.test(p.value) &&
          (symbol(parts[i - 1]) || symbol(parts[i + 1]))
        )
    )
    .map(p => p.value)
    .join('')
    .replace('-', '−');
}

/**
 * Write an amount as a person types it: digits and separators, with no symbol
 * and no sign.
 *
 * @param units - The amount, in the smallest unit.
 * @param a - The currency code and the number of decimal places.
 * @returns The amount as text.
 */
export const typedAmount = (
  units: number,
  a: {currency: string; minor: number}
): string => formatAmount(units, a.currency, a.minor).replace(/[^\d,.]/g, '');

/**
 * Parse an amount that a person typed, for example "1,20,000.5" or "₹ 300".
 *
 * The code does not use floats. It joins the digits as text.
 *
 * @param text - The text.
 * @param minor - The number of decimal places.
 * @returns The amount in the smallest unit, or null if the text is not an
 *   amount.
 */
export function parseAmount(text: string, minor: number): number | null {
  const t = text.replace(/[\s,]/g, '').replace(/^[^\d.−-]+/, '');
  const m = /^([−-]?)(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (!m[2] && !m[3]) || (m[3] ?? '').length > minor) return null;
  const units = Number((m[2] || '0') + (m[3] ?? '').padEnd(minor, '0'));
  if (!Number.isSafeInteger(units)) return null;
  return m[1] ? -units : units;
}

// The currencies that the browser knows, without the historic currencies. Some
// browsers list those, for example "Sierra Leonean Leone (1964—2022)".
let known: string[] | null = null;
/**
 * List the currencies that the browser knows, without the historic currencies.
 *
 * @returns The currency codes.
 */
export function currencies(): string[] {
  if (!known) {
    const names = new Intl.DisplayNames(['en'], {type: 'currency'});
    known = Intl.supportedValuesOf('currency').filter(
      c => !(names.of(c) ?? '').includes('(')
    );
  }
  return known;
}

const EURO = new Set(
  'AD AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA XK'.split(
    ' '
  )
);

/**
 * Find the currency of the region of the browser.
 *
 * This currency fills the currency field of a personal workspace before the
 * person selects one.
 *
 * @param locale - The locale of the browser.
 * @returns The currency code, or null if there is not one clear match.
 */
export function regionCurrency(locale: string): string | null {
  let region: string | undefined;
  try {
    region = new Intl.Locale(locale).maximize().region;
  } catch {
    return null;
  }
  if (!region) return null;
  if (EURO.has(region)) return 'EUR';
  const codes = currencies().filter(c => c.startsWith(region));
  return codes.length === 1 ? codes[0] : null;
}

export type Side = 'held' | 'owed';
export type Balance = {
  currency: string;
  minor: number;
  side: Side;
  balance: number;
  closed: boolean;
};

/**
 * Calculate the totals for each currency. Held and owed are two different
 * totals.
 *
 * Only open accounts count. The owed total is a positive number.
 *
 * @param accounts - The accounts.
 * @returns The totals, with the currency code as the key.
 */
export function totals(
  accounts: Balance[]
): Map<string, {held: number; owed: number; minor: number}> {
  const out = new Map<string, {held: number; owed: number; minor: number}>();
  for (const a of accounts) {
    if (a.closed) continue;
    const t = out.get(a.currency) ?? {held: 0, owed: 0, minor: a.minor};
    if (a.side === 'held') t.held += a.balance;
    else t.owed -= a.balance;
    out.set(a.currency, t);
  }
  return out;
}
