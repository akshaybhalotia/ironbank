// <ib-icon name="cart"> and <ib-illustration name="safe">: the SVG files in client/assets, inlined so the page's CSS
// colours them (icons take currentColor; illustrations use classes styled in base.css).
// Icons are Lucide's (lucide-static, ISC; client/assets/icons/README.md), but the marigold sticker's flower, which is ours.
import back from 'lucide-static/icons/chevron-left.svg';
import bank from 'lucide-static/icons/landmark.svg';
import bell from 'lucide-static/icons/bell.svg';
import bolt from 'lucide-static/icons/zap.svg';
import bowl from 'lucide-static/icons/soup.svg';
import car from 'lucide-static/icons/car.svg';
import card from 'lucide-static/icons/credit-card.svg';
import cart from 'lucide-static/icons/shopping-cart.svg';
import cash from 'lucide-static/icons/banknote.svg';
import down from 'lucide-static/icons/chevron-down.svg';
import moneyIn from 'lucide-static/icons/banknote-arrow-down.svg';
import key from 'lucide-static/icons/key-round.svg';
import laptop from 'lucide-static/icons/laptop.svg';
import lock from 'lucide-static/icons/lock.svg';
import loan from 'lucide-static/icons/hand-coins.svg';
import phone from 'lucide-static/icons/smartphone.svg';
import plus from 'lucide-static/icons/plus.svg';
import search from 'lucide-static/icons/search.svg';
import star from 'lucide-static/icons/star.svg';
import swap from 'lucide-static/icons/arrow-left-right.svg';
import tabAnalytics from 'lucide-static/icons/chart-line.svg';
import tabBooks from 'lucide-static/icons/scale.svg';
import tabBudget from 'lucide-static/icons/chart-pie.svg';
import tabLog from 'lucide-static/icons/notebook-text.svg';
import tabMore from 'lucide-static/icons/ellipsis.svg';
import tablet from 'lucide-static/icons/tablet.svg';
import tick from 'lucide-static/icons/check.svg';
import wallet from 'lucide-static/icons/wallet.svg';
import flower from '../../assets/icons/flower.svg';
import safe from '../../assets/illustrations/safe.svg';
import scales from '../../assets/illustrations/scales.svg';

export const ICONS: Record<string, string> = {
  back,
  bank,
  bell,
  bolt,
  bowl,
  car,
  card,
  cart,
  cash,
  down,
  flower,
  in: moneyIn,
  key,
  laptop,
  loan,
  lock,
  phone,
  plus,
  search,
  star,
  swap,
  'tab-analytics': tabAnalytics,
  'tab-books': tabBooks,
  'tab-budget': tabBudget,
  'tab-log': tabLog,
  'tab-more': tabMore,
  tablet,
  tick,
  wallet,
};
export const ILLUSTRATIONS: Record<string, string> = {safe, scales};

// Drawn once on the page, not when created: Lit copies its templates with these inside, and children added mid-copy
// would throw off where it puts its values.
function svgElement(tag: string, files: Record<string, string>): void {
  customElements.define(
    tag,
    class extends HTMLElement {
      static observedAttributes = ['name'];
      connectedCallback(): void {
        this.innerHTML = files[this.getAttribute('name') ?? ''] ?? '';
        this.querySelector('svg')?.setAttribute('aria-hidden', 'true'); // Lucide's files don't say so
      }
      attributeChangedCallback(): void {
        if (this.isConnected) this.connectedCallback();
      }
    }
  );
}

svgElement('ib-icon', ICONS);
svgElement('ib-illustration', ILLUSTRATIONS);
