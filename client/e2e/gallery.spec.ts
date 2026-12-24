// The component gallery under the app's real CSP: every component draws with no inline styles or data: URLs, the
// textures and fonts load, and the amounts font has ₹. bin/e2e builds the gallery into dist/; the image never ships it.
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
    const width = (font: string, text: string) => (
      (c.font = font),
      c.measureText(text).width
    );
    return {
      fonts: ['Delius', 'Mona Sans', 'Monaspace Radon'].map(f =>
        document.fonts.check(`20px "${f}"`)
      ),
      // Radon draws ₹ itself: the same width whatever the fallback, and as wide as a digit.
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
