// The tests that tokens.css and the color names that people see (colours.ts)
// agree. Each accent color and each group color has all its values.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {ACCENTS, GROUPS, DEFAULT_ACCENT} from '../src/ui/colours.ts';

const css = readFileSync(
  new URL('../src/ui/tokens.css', import.meta.url),
  'utf8'
);
const pair = /light-dark\(#[0-9A-F]{6}, #[0-9A-F]{6}\)/;

test('every accent has its four values, light and dark', () => {
  assert.equal(ACCENTS.length, 12);
  for (const [id] of ACCENTS) {
    const rule = css.match(
      new RegExp(`\\[data-accent="${id}"\\] \\{([^}]*)\\}`)
    )?.[1];
    assert.ok(rule, `no rule for ${id}`);
    for (const v of ['acc', 'acc-ink', 'acc-soft'])
      assert.match(
        rule,
        new RegExp(`--${v}: (${pair.source}|#[0-9A-F]{6});`),
        `${id} --${v}`
      );
    assert.match(rule, /--on-acc: #[0-9A-F]{6};/, `${id} --on-acc`);
  }
  assert.ok(ACCENTS.some(([id]) => id === DEFAULT_ACCENT));
});

test('every group colour has a strong shade and a tint, light and dark, and a class', () => {
  assert.equal(GROUPS.length, 25);
  for (const [id] of GROUPS) {
    for (const v of [`g-${id}`, `g-${id}-bg`])
      assert.match(css, new RegExp(`--${v}: ${pair.source};`), v);
    assert.match(
      css,
      new RegExp(
        `\\.g-${id} \\{ --g: var\\(--g-${id}\\); --g-bg: var\\(--g-${id}-bg\\); \\}`
      ),
      `.g-${id}`
    );
  }
});
