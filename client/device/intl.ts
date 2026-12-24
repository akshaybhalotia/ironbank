// How this device's Intl writes currencies, part by part, with each character's code point (the rupee's spacing).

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

export function run(): Record<string, string> {
  return {
    'en-IN INR': parts('en-IN', 'INR'),
    'en USD': parts('en', 'USD'),
    'en-IN USD': parts('en-IN', 'USD'),
    'en EUR': parts('en', 'EUR'),
  };
}
