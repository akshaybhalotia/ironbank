// <ib-icon name="cart"> and <ib-illustration name="safe">: the SVG files in client/assets, inlined so the page's CSS
// colours them (icons take currentColor; illustrations use classes styled in base.css).
import bell from "../../assets/icons/bell.svg";
import bolt from "../../assets/icons/bolt.svg";
import bowl from "../../assets/icons/bowl.svg";
import car from "../../assets/icons/car.svg";
import cart from "../../assets/icons/cart.svg";
import down from "../../assets/icons/down.svg";
import flower from "../../assets/icons/flower.svg";
import key from "../../assets/icons/key.svg";
import laptop from "../../assets/icons/laptop.svg";
import lock from "../../assets/icons/lock.svg";
import phone from "../../assets/icons/phone.svg";
import plus from "../../assets/icons/plus.svg";
import search from "../../assets/icons/search.svg";
import star from "../../assets/icons/star.svg";
import swap from "../../assets/icons/swap.svg";
import tabBooks from "../../assets/icons/tab-books.svg";
import tabBudget from "../../assets/icons/tab-budget.svg";
import tabLog from "../../assets/icons/tab-log.svg";
import tabMore from "../../assets/icons/tab-more.svg";
import tablet from "../../assets/icons/tablet.svg";
import tick from "../../assets/icons/tick.svg";
import safe from "../../assets/illustrations/safe.svg";
import scales from "../../assets/illustrations/scales.svg";

export const ICONS: Record<string, string> = {
  bell, bolt, bowl, car, cart, down, flower, key, laptop, lock, phone, plus, search, star, swap,
  "tab-books": tabBooks, "tab-budget": tabBudget, "tab-log": tabLog, "tab-more": tabMore, tablet, tick,
};
export const ILLUSTRATIONS: Record<string, string> = { safe, scales };

// Drawn once on the page, not when created: Lit copies its templates with these inside, and children added mid-copy
// would throw off where it puts its values.
function svgElement(tag: string, files: Record<string, string>): void {
  customElements.define(tag, class extends HTMLElement {
    static observedAttributes = ["name"];
    connectedCallback(): void {
      this.innerHTML = files[this.getAttribute("name") ?? ""] ?? "";
    }
    attributeChangedCallback(): void {
      if (this.isConnected) this.connectedCallback();
    }
  });
}

svgElement("ib-icon", ICONS);
svgElement("ib-illustration", ILLUSTRATIONS);
