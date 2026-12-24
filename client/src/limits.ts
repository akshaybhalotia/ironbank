// Constants the rules and the screens share. A leaf: it imports nothing, so months.ts and home.ts can use these too
// (content.ts imports months.ts). Review C.3.9.

// The length limits a screen checks before writing, with its own wording. Counted in code points, as the rules count.
export const NAME_MAX = 60;
export const NOTE_MAX = 200;
export const LOAN_TYPES = ['loan_taken', 'loan_given']; // from version 5
export const LONG_KINDS = ['yearly', 'years', 'target']; // long-term heads, whose money accounts hold (version 10)
export const HOME_KIND = 'home'; // version 9: your share of a household's heads, in your own books; never offered on a form
// The entries that can name a member's account in a household: the ones its owner is alerted to and gets a copy of.
export const MEMBER_ACCOUNT_TYPES = ['transfer', 'spend', 'refund'];
export const SHARES = 10_000; // a member's part, in hundredths of a percent

// Text cut to at most `max` code points, so it's never split inside an emoji and the rule's count agrees.
export const clip = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
};
