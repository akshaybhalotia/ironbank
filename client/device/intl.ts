// This check shows how `Intl` on this device writes currencies. It gives each
// part, with the code point of each character (to see the spaces at the rupee).

/**
 * Write -1500 in a currency, as each part's type and its characters' code points.
 *
 * @param locale - The locale.
 * @param currency - The currency's code.
 * @returns The parts, joined with " | ".
 */
function parts(locale: string, currency: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  })
    .formatToParts(-1500)
    .map(
      p =>
        `${p.type}:${Array.from(p.value, c => c.codePointAt(0)!.toString(16)).join(' ')}`
    )
    .join(' | ');
}

/**
 * Write -1500 in four pairs of locale and currency.
 *
 * @returns The parts for each pair, as `parts` gives them.
 */
export function run(): Record<string, string> {
  return {
    'en-IN INR': parts('en-IN', 'INR'),
    'en USD': parts('en', 'USD'),
    'en-IN USD': parts('en-IN', 'USD'),
    'en EUR': parts('en', 'EUR'),
  };
}
