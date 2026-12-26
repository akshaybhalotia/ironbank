// The gallery page (gallery.html). It has the switch for the theme and the
// accent, the color swatches from the lists of tokens, and the HTML under each
// example. Only `node build.ts --gallery` builds it. The app never has it.
import './gallery.css';
import {ACCENTS, GROUPS} from './ui/colours.ts';
import {ICONS} from './ui/elements.ts';
import {qrSvg} from './ui/lazy.ts';
import * as readers from './check.ts';

const root = document.documentElement;
/**
 * Make an element.
 *
 * @param tag - The tag name.
 * @param cls - The class name.
 * @param text - The text in the element.
 * @returns The element.
 */
const el = (tag: string, cls = '', text = '') =>
  Object.assign(document.createElement(tag), {
    className: cls,
    textContent: text,
  });

// The theme and the accent, as Settings → Appearance will set them.
for (const r of document.querySelectorAll<HTMLInputElement>(
  'input[name="g-theme"]'
)) {
  r.addEventListener('change', () =>
    r.value === 'system'
      ? delete root.dataset.theme
      : (root.dataset.theme = r.value)
  );
}
const accents = document.querySelector('.g-accents')!;
for (const [id, name] of ACCENTS) {
  const label = el('label', 'sw');
  label.dataset.accent = id;
  label.title = name;
  const input = Object.assign(document.createElement('input'), {
    type: 'radio',
    name: 'g-accent',
    checked: id === 'marigold',
  });
  input.setAttribute('aria-label', name);
  input.addEventListener('change', () => {
    root.dataset.accent = id;
    document.getElementById('g-accent-name')!.textContent = `Color: ${name}`;
  });
  label.append(input, el('i'));
  accents.append(label);
}

// The swatches. Each swatch gets its color from tokens.css through a class or
// data-accent. There is never a second list of values.
for (const box of document.querySelectorAll<HTMLElement>('[data-tokens]')) {
  for (const t of box.dataset.tokens!.split(' ')) {
    const tile = el('span', 'g-tile');
    const chip = el('span', 'g-chip');
    chip.style.background = `var(--${t})`;
    tile.append(chip, el('code', '', `--${t}`));
    box.append(tile);
  }
}
/**
 * Make an icon element.
 *
 * @param name - The name of the icon.
 * @returns The element.
 */
const icon = (name: string) => {
  const i = document.createElement('ib-icon');
  i.setAttribute('name', name);
  return i;
};
for (const [id, name] of ACCENTS) {
  const tile = el('span', 'g-tile');
  tile.dataset.accent = id;
  tile.append(
    el('span', 'g-chip g-acc'),
    el('span', 'g-chip g-acc-soft'),
    el('span', 'g-acc-ink', name)
  );
  document.querySelector('.g-accent-tiles')!.append(tile);
}
for (const [id, name] of GROUPS) {
  const tile = el('span', `g-tile g-${id}`);
  const ico = el('span', 'ico');
  ico.append(icon('cart'));
  tile.append(ico, el('span', '', name));
  document.querySelector('.g-group-tiles')!.append(tile);
  const label = el('label', `sw g-${id}`);
  label.title = name;
  const input = Object.assign(document.createElement('input'), {
    type: 'radio',
    name: 'g-group',
    checked: id === 'violet',
  });
  input.setAttribute('aria-label', name);
  label.append(input, el('i'));
  document.querySelector('.g-group-picker')!.append(label);
}

for (const name of Object.keys(ICONS)) {
  const tile = el('span', 'g-tile');
  tile.append(icon(name), el('code', '', name));
  document.querySelector('.g-icons')!.append(tile);
}

// The QR tile, which uqr draws as on the unlock screen, for a placeholder link.
void qrSvg('https://money.example/pair#placeholder.placeholder').then(
  svg => (document.querySelector('.g-qr')!.innerHTML = svg)
);

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-open]')) {
  b.addEventListener('click', () =>
    document.querySelector<HTMLDialogElement>(`#${b.dataset.open}`)!.showModal()
  );
}

// The HTML under each example, as it is in the file. The icons are empty here,
// because the page adds their content.
for (const ex of document.querySelectorAll('.g-ex')) {
  const copy = readers.elementOf(ex.cloneNode(true), HTMLElement);
  for (const s of copy.querySelectorAll('ib-icon, ib-illustration, ib-logo'))
    s.innerHTML = '';
  const lines = copy.innerHTML.split('\n').filter(l => l.trim());
  const indent = Math.min(...lines.map(l => l.match(/^ */)![0].length));
  const details = el('details', 'g-src');
  details.append(
    el('summary', '', 'HTML'),
    el('pre', '', lines.map(l => l.slice(indent)).join('\n'))
  );
  ex.after(details);
}

// The widths of the bars, through element.style, because the CSP refuses style
// attributes. This occurs after the code above copies the HTML.
for (const i of document.querySelectorAll<HTMLElement>('[data-w]'))
  i.style.width = `${i.dataset.w}%`;
