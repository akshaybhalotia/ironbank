// Two large libraries. The app loads each one the first time that a screen
// needs it.
// - Password strength: zxcvbn-ts and its word lists, on the password screens.
// - The QR code: uqr, on the unlock screen.
import type {ZxcvbnFactory} from '@zxcvbn-ts/core';

let checker: Promise<ZxcvbnFactory> | null = null;

export type Strength = {score: number; strong: boolean; line: string};

/**
 * Calculate the strength of a password with zxcvbn-ts.
 *
 * A password is strong enough at the zxcvbn score 3. That is approximately
 * 10^8 guesses, and each guess is one Argon2 run.
 *
 * @param password - The password to examine.
 * @returns The zxcvbn score, true if the password is strong enough, and a
 *   line of text for the screen.
 */
export async function strength(password: string): Promise<Strength> {
  checker ??= (async () => {
    const [{ZxcvbnFactory}, common, en] = await Promise.all([
      import('@zxcvbn-ts/core'),
      import('@zxcvbn-ts/language-common'),
      import('@zxcvbn-ts/language-en'),
    ]);
    return new ZxcvbnFactory({
      translations: en.translations,
      graphs: common.adjacencyGraphs,
      dictionary: {...common.dictionary, ...en.dictionary},
    });
  })();
  const r = (await checker).check(password);
  const strong = r.score >= 3;
  const line = strong
    ? `Strong. It would take ${r.crackTimes.offlineSlowHashingXPerSecond.display} to guess.`
    : 'Too easy to guess. Add another word or two.';
  return {score: r.score, strong, line};
}

/**
 * Make an SVG QR code of the pairing link.
 *
 * The QR code is dark, and it shows on the light tile.
 *
 * @param text - The pairing link.
 * @returns The SVG, as text.
 */
export async function qrSvg(text: string): Promise<string> {
  const {renderSVG} = await import('uqr');
  return renderSVG(text, {
    pixelSize: 4,
    whiteColor: '#FFFFFF',
    blackColor: '#1F1D1A',
  });
}
