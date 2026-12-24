// Money: amounts are whole numbers of a currency's smallest unit (paise for rupees), as accounts store them.
// Names, symbols and decimal places come from the browser's own currency data.

// Formatters are slow to make and a screen formats hundreds of amounts, so each is made once.
const made = new Map<string, Intl.NumberFormat>();
const numbers = (
  locale: string,
  o: Intl.NumberFormatOptions
): Intl.NumberFormat => {
  const k = locale + JSON.stringify(o);
  let n = made.get(k);
  if (!n) made.set(k, (n = new Intl.NumberFormat(locale, o)));
  return n;
};

// Decimal places, saved with each account so every device reads its amounts the same way.
export const minorUnits = (currency: string): number =>
  numbers('en', {style: 'currency', currency}).resolvedOptions()
    .maximumFractionDigits ?? 2;

const part = (currency: string, display: 'name' | 'symbol', n: number) =>
  numbers('en', {
    style: 'currency',
    currency,
    currencyDisplay: display,
    maximumFractionDigits: 0,
  })
    .formatToParts(n)
    .find(p => p.type === 'currency')!.value;

// "Indian rupee", "US dollars", "₹", "A$".
export const currencyName = (currency: string, plural = false) =>
  part(currency, 'name', plural ? 2 : 1);
export const currencySymbol = (currency: string) => part(currency, 'symbol', 1);

// "₹1,20,000.00": rupees in Indian grouping, others in international grouping. A true minus sign.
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
 * Whether a part is a currency symbol rather than a letter code.
 * @param p - The part, if any.
 * @returns True for a symbol such as "₹".
 */
const symbol = (p?: Intl.NumberFormatPart) =>
  p?.type === 'currency' && !/\p{L}/u.test(p.value);

// No space after a symbol, as Safari puts in en-IN ("₹ 1,500.00"); a letter code keeps its space ("CHF 1,500.00").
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

// An amount as someone would type it: digits and separators, no symbol or sign.
export const typedAmount = (
  units: number,
  a: {currency: string; minor: number}
): string => formatAmount(units, a.currency, a.minor).replace(/[^\d,.]/g, '');

// What someone typed ("1,20,000.5", "₹ 300") as whole units, or null. No floats: digits are joined as text.
export function parseAmount(text: string, minor: number): number | null {
  const t = text.replace(/[\s,]/g, '').replace(/^[^\d.−-]+/, '');
  const m = /^([−-]?)(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (!m[2] && !m[3]) || (m[3] ?? '').length > minor) return null;
  const units = Number((m[2] || '0') + (m[3] ?? '').padEnd(minor, '0'));
  if (!Number.isSafeInteger(units)) return null;
  return m[1] ? -units : units;
}

// The currencies the browser knows, less historic ones ("Sierra Leonean Leone (1964—2022)"): some browsers list those.
let known: string[] | null = null;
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

// The currency of the browser's region, to pre-fill a personal workspace's: null when it isn't one clear match.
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

// Totals by currency, held and owed apart, open accounts only. Owed is shown positive.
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
