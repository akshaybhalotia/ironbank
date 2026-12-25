// The constants that the rules and the screens share (review C.3.9). This file
// imports nothing, thus months.ts and home.ts can also use these constants.
// (content.ts imports months.ts.)

// The length limits that a screen checks before it writes, with its own words.
// The count is in code points, as the rules count.
export const NAME_MAX = 60;
export const NOTE_MAX = 200;
export const LOAN_TYPES = ['loan_taken', 'loan_given']; // from version 5
// The long-term budget heads. Accounts hold their money (version 10).
export const LONG_KINDS = ['yearly', 'years', 'target'];
// Version 9: your part of the budget heads of a household, in your own books.
// A form never shows this kind as a choice.
export const HOME_KIND = 'home';
// The entries that can name the account of a member in a household. The owner
// of the account gets an alert and a copy for these entries.
export const MEMBER_ACCOUNT_TYPES = ['transfer', 'spend', 'refund'];
export const SHARES = 10_000; // the part of a member, in 0.01 percent units

/**
 * Cut text to a maximum of `max` code points.
 *
 * The cut is never in an emoji, and the count agrees with the count of the
 * rule.
 *
 * @param s - The text.
 * @param max - The maximum number of code points.
 * @returns The text, or its first `max` code points if it is longer.
 */
export const clip = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
};
