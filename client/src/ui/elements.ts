// The elements `<ib-icon name="cart">`, `<ib-illustration name="safe">` and `<ib-logo name="mark">`.
// They put the SVG files of client/assets into the page. Thus the CSS of the
// page gives them their colors.
// - The icons use `currentColor`.
// - The illustrations use classes that base.css styles.
// The icons come from Lucide (lucide-static, ISC license,
// client/assets/icons/README.md). The flower of the marigold sticker is the
// only exception. tallybound made that icon.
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
import logo from '../../assets/illustrations/logo.svg';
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

/**
 * Define a custom element that shows one SVG file from a list, by name.
 *
 * The element adds its SVG when it goes on the page, not when the browser
 * makes it. Lit copies its templates with these elements in them. Children
 * that an element adds during the copy can make Lit put its values in the
 * incorrect positions.
 *
 * @param tag - The tag name of the element.
 * @param files - The SVG files, as text, by name.
 */
function svgElement(tag: string, files: Record<string, string>): void {
  customElements.define(
    tag,
    /** The custom element for one tag. */
    class extends HTMLElement {
      static observedAttributes = ['name'];
      /** Put the SVG file that the `name` attribute names into the element. */
      connectedCallback(): void {
        this.innerHTML = files[this.getAttribute('name') ?? ''] ?? '';
        // The Lucide files do not have this attribute.
        this.querySelector('svg')?.setAttribute('aria-hidden', 'true');
      }
      /** Show the new SVG file if the element is on the page. */
      attributeChangedCallback(): void {
        if (this.isConnected) this.connectedCallback();
      }
    }
  );
}

svgElement('ib-icon', ICONS);
svgElement('ib-illustration', ILLUSTRATIONS);
svgElement('ib-logo', {mark: logo});
