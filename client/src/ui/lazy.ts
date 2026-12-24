// The two heavy helpers, each loaded the first time a screen needs it: password strength (zxcvbn-ts and its word
// lists, on password screens) and the QR code (uqr, on the unlock screen).
import type {ZxcvbnFactory} from '@zxcvbn-ts/core';

let checker: Promise<ZxcvbnFactory> | null = null;

export type Strength = {score: number; strong: boolean; line: string};

// Strong enough at zxcvbn's score 3: about 10^8 guesses, each an Argon2 run.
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

// The pairing link as an SVG QR code, drawn dark on the light tile.
export async function qrSvg(text: string): Promise<string> {
  const {renderSVG} = await import('uqr');
  return renderSVG(text, {
    pixelSize: 4,
    whiteColor: '#FFFFFF',
    blackColor: '#1F1D1A',
  });
}
