// The gallery page (gallery.html): the theme and accent switch, colour swatches drawn from the token lists, and the
// HTML under each example. Built only with `node build.ts --gallery`; never shipped in the app.
import './gallery.css';
import {ACCENTS, GROUPS} from './ui/colours.ts';
import {ICONS} from './ui/elements.ts';
import {qrSvg} from './ui/lazy.ts';
import * as readers from './check.ts';

const root = document.documentElement;
const el = (tag: string, cls = '', text = '') =>
  Object.assign(document.createElement(tag), {
    className: cls,
    textContent: text,
  });

// Theme and accent, as Settings → Appearance will set them.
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
    document.getElementById('g-accent-name')!.textContent = `Colour: ${name}`;
  });
  label.append(input, el('i'));
  accents.append(label);
}

// Swatches: each takes its colour from tokens.css through a class or data-accent, never a second list of values.
for (const box of document.querySelectorAll<HTMLElement>('[data-tokens]')) {
  for (const t of box.dataset.tokens!.split(' ')) {
    const tile = el('span', 'g-tile');
    const chip = el('span', 'g-chip');
    chip.style.background = `var(--${t})`;
    tile.append(chip, el('code', '', `--${t}`));
    box.append(tile);
  }
}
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

// The QR tile, drawn by uqr as on the unlock screen, for a placeholder link.
void qrSvg('https://money.example/pair#placeholder.placeholder').then(
  svg => (document.querySelector('.g-qr')!.innerHTML = svg)
);

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-open]')) {
  b.addEventListener('click', () =>
    document.querySelector<HTMLDialogElement>(`#${b.dataset.open}`)!.showModal()
  );
}

// The HTML under each example, as written (icons emptied; the page fills them in).
for (const ex of document.querySelectorAll('.g-ex')) {
  const copy = readers.elementOf(ex.cloneNode(true), HTMLElement);
  for (const s of copy.querySelectorAll('ib-icon, ib-illustration'))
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

// Bars' widths, through element.style (the CSP refuses style attributes), after the HTML above is copied.
for (const i of document.querySelectorAll<HTMLElement>('[data-w]'))
  i.style.width = `${i.dataset.w}%`;
