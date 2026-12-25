// A test of the component gallery under the real CSP of the app. Each
// component draws with no inline styles or `data:` URLs. The textures and
// fonts load. The font for amounts has the ₹ sign.
// bin/e2e builds the gallery into dist/. The image does not contain it.
import {test, expect} from '@playwright/test';

test('the gallery renders under the CSP, with its fonts and textures', async ({
  page,
}) => {
  const problems: string[] = [];
  const loaded: string[] = [];
  page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', e => problems.push(e.message));
  page.on('response', r =>
    r.status() >= 400
      ? problems.push(`${r.status()} ${r.url()}`)
      : loaded.push(new URL(r.url()).pathname)
  );
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', e =>
      console.error(`CSP blocked ${e.blockedURI} (${e.violatedDirective})`)
    )
  );

  await page.goto('/gallery/');
  await page.evaluate(() => document.fonts.ready);
  const facts = await page.evaluate(async () => {
    await document.fonts.load('20px "Monaspace Radon"', '₹0');
    const c = document.createElement('canvas').getContext('2d')!;
    /**
     * Measure the width of a text in a font.
     *
     * @param font - The font, in the CSS format.
     * @param text - The text.
     * @returns The width, in pixels.
     */
    const width = (font: string, text: string) => (
      (c.font = font),
      c.measureText(text).width
    );
    return {
      fonts: ['Delius', 'Mona Sans', 'Monaspace Radon'].map(f =>
        document.fonts.check(`20px "${f}"`)
      ),
      // Radon draws ₹ itself. The width is the same with each fallback font,
      // and it is the same as the width of a digit.
      rupee:
        width('20px "Monaspace Radon", serif', '₹') ===
          width('20px "Monaspace Radon", sans-serif', '₹') &&
        width('20px "Monaspace Radon", serif', '₹') ===
          width('20px "Monaspace Radon", serif', '0'),
      icons: document.querySelectorAll('ib-icon svg').length,
      illustrations: document.querySelectorAll('ib-illustration svg').length,
    };
  });
  expect(facts).toEqual({
    fonts: [true, true, true],
    rupee: true,
    icons: expect.any(Number),
    illustrations: 2,
  });
  expect(facts.icons).toBeGreaterThan(20);
  for (const file of [
    'grain-light',
    'ink-wear',
    'MonaSans-VF',
    'MonaspaceRadon-Var',
    'delius-latin-400',
  ]) {
    expect(
      loaded.some(p => p.includes(file)),
      file
    ).toBe(true);
  }

  await page.getByRole('button', {name: 'Open the example'}).click();
  await expect(page.locator('#g-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#g-dialog')).toBeHidden();
  expect(problems).toEqual([]);
});
