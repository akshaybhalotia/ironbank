// How this device's Intl writes currencies, part by part, with each character's code point (the rupee's spacing).
export function run(): Record<string, string> {
  const parts = (locale: string, currency: string) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
    })
      .formatToParts(-1500)
      .map(
        p =>
          `${p.type}:${[...p.value].map(c => c.codePointAt(0)!.toString(16)).join(' ')}`
      )
      .join(' | ');
  return {
    'en-IN INR': parts('en-IN', 'INR'),
    'en USD': parts('en', 'USD'),
    'en-IN USD': parts('en-IN', 'USD'),
    'en EUR': parts('en', 'EUR'),
  };
}
