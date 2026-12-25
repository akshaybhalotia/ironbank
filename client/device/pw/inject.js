// device/pw/phone.ts installs this script into the page on the phone. The
// script finds elements as Playwright's locators do (role, label, text, CSS,
// filters). It checks the elements and does actions on them.
// It is plain JavaScript, because it goes through Web Inspector as text.
// phone.ts runs it in a function. Thus its names do not go into the globals of
// the page.
/**
 * Collapse the spaces in a text, as Playwright does.
 *
 * @param s - The text.
 * @returns The text with one space for each run of spaces, and no spaces at
 *   the two ends.
 */
const norm = (s) => String(s ?? "").replace(/[\s\u00a0]+/g, " ").trim();
/**
 * Make a regular expression from a text match.
 *
 * @param m - The text match from phone.ts.
 * @returns The regular expression, or null if the match is a plain text.
 */
const re = (m) => (m && m.re ? new RegExp(m.re, m.flags) : null);
/**
 * Tell if a text matches a text match.
 *
 * @param text - The text.
 * @param m - The text match: a plain text or a pattern.
 * @param exact - True if a plain text must be the full text. Else it can be
 *   a part of the text, in uppercase or lowercase.
 * @returns True if the text matches.
 */
const textMatch = (text, m, exact) => {
  const t = norm(text);
  const r = re(m);
  if (r) return r.test(t);
  const want = norm(m.s);
  return exact ? t === want : t.toLowerCase().includes(want.toLowerCase());
};
/**
 * Get the computed style of an element.
 *
 * @param el - The element.
 * @returns The computed style.
 */
const style = (el) => getComputedStyle(el);
/**
 * Tell if an element is visible, as Playwright does.
 *
 * @param el - The element.
 * @returns True if the element is visible.
 */
const visible = (el) => {
  if (!el.isConnected) return false;
  if (el.tagName === "OPTION") return visible(el.closest("select") ?? el.parentElement);
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0 && style(el).display !== "contents") return false;
  if (style(el).visibility !== "visible") return false;
  for (let e = el; e; e = e.parentElement) if (style(e).display === "none") return false;
  return true;
};
/**
 * Tell if an element is hidden from the accessibility tree.
 *
 * By default, getByRole does not find these elements.
 *
 * @param el - The element.
 * @returns True if the element is hidden.
 */
const hiddenA11y = (el) => {
  for (let e = el; e; e = e.parentElement) {
    if (e.getAttribute?.("aria-hidden") === "true" || e.hidden || e.inert) return true;
    const s = style(e);
    if (s.display === "none") return true;
    if (e.tagName === "DIALOG" && !e.open) return true;
    if (e.tagName === "DETAILS" && !e.open && e !== el && !el.closest("summary")) { if (e.contains(el) && !(el.parentElement === e && el.tagName === "SUMMARY")) return true; }
  }
  return style(el).visibility !== "visible";
};
/**
 * Find the ARIA role that the tag of an element gives.
 *
 * @param el - The element.
 * @returns The role, or null if the tag gives no role.
 */
const implicitRole = (el) => {
  const t = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") || "").toLowerCase();
  if (t === "button") return "button";
  if (t === "a" || t === "area") return el.hasAttribute("href") ? "link" : null;
  if (/^h[1-6]$/.test(t)) return "heading";
  if (t === "input") {
    if (["button", "submit", "reset", "image"].includes(type)) return "button";
    if (type === "checkbox") return el.hasAttribute("switch") ? "switch" : "checkbox";
    if (type === "radio") return "radio";
    if (type === "range") return "slider";
    if (type === "number") return "spinbutton";
    if (type === "search") return el.hasAttribute("list") ? "combobox" : "searchbox";
    if (["", "text", "email", "tel", "url", "password"].includes(type)) return el.hasAttribute("list") ? "combobox" : type === "password" ? null : "textbox";
    return null;
  }
  if (t === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
  if (t === "option") return "option";
  if (t === "textarea") return "textbox";
  if (t === "img") return el.getAttribute("alt") === "" ? "presentation" : "img";
  if (t === "dialog") return "dialog";
  if (t === "output") return "status";
  if (t === "section") return accName(el, true) ? "region" : null;
  if (t === "nav") return "navigation";
  if (t === "main") return "main";
  if (t === "form") return accName(el, true) ? "form" : null;
  if (t === "ul" || t === "ol") return "list";
  if (t === "li") return "listitem";
  if (t === "table") return "table";
  if (t === "tr") return "row";
  if (t === "td") return "cell";
  if (t === "th") return "columnheader";
  if (t === "summary") return "button";
  if (t === "progress") return "progressbar";
  if (t === "fieldset") return "group";
  if (t === "svg") return el.getAttribute("role");
  return null;
};
/**
 * Find the ARIA role of an element: its role attribute, or its implicit role.
 *
 * @param el - The element.
 * @returns The role, or null if it has no role.
 */
const role = (el) => (el.getAttribute("role") || "").split(/\s+/)[0] || implicitRole(el);
const FROM_CONTENT = new Set(["button", "link", "heading", "radio", "switch", "checkbox", "option", "tab", "menuitem", "cell", "columnheader", "row", "treeitem", "tooltip", "listitem", "status", "alert"]);
/**
 * Get the text of a node, as the accessibility tree gives it.
 *
 * @param node - The node.
 * @param top - The element whose text the function gets.
 * @returns The text. It is not normalized.
 */
const textOf = (node, top) => {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1) return "";
  const el = node;
  if (el !== top && hiddenA11y(el)) return "";
  if (["SCRIPT", "STYLE", "TEMPLATE"].includes(el.tagName)) return "";
  if (el !== top) {
    if (el.getAttribute("aria-label")) return " " + el.getAttribute("aria-label") + " ";
    if (el.tagName === "IMG") return " " + (el.getAttribute("alt") || "") + " ";
    if (el.tagName === "INPUT" && ["button", "submit", "reset"].includes(el.type)) return " " + el.value + " ";
    if (el.tagName === "SVG" || el.tagName === "svg") { const t = el.querySelector("title"); return t ? " " + t.textContent + " " : ""; }
  }
  const block = el !== top && /^(block|flex|grid|list-item|table)/.test(style(el).display) ? " " : "";
  return block + [...el.childNodes].map((c) => textOf(c, top)).join("") + block;
};
/**
 * Get the label elements of an element.
 *
 * @param el - The element.
 * @returns The labels.
 */
const labelsOf = (el) => {
  const out = [];
  if (el.labels) for (const l of el.labels) out.push(l);
  return out;
};
/**
 * Find the accessible name of an element, as Playwright does.
 *
 * @param el - The element.
 * @param noContent - True if the name must not come from the content of the
 *   element.
 * @returns The name, normalized.
 */
const accName = (el, noContent) => {
  const by = el.getAttribute("aria-labelledby");
  if (by) return norm(by.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map((e) => textOf(e, e)).join(" "));
  if (el.getAttribute("aria-label")) return norm(el.getAttribute("aria-label"));
  const t = el.tagName;
  if (t === "INPUT" && ["button", "submit", "reset"].includes(el.type)) return norm(el.value || (el.type === "submit" ? "Submit" : ""));
  if (t === "IMG") return norm(el.getAttribute("alt") || el.getAttribute("title") || "");
  if (["INPUT", "SELECT", "TEXTAREA"].includes(t)) {
    const ls = labelsOf(el);
    if (ls.length) return norm(ls.map((l) => textOf(l, l).replace(el.value ?? "", "")).join(" "));
    return norm(el.getAttribute("title") || el.getAttribute("placeholder") || "");
  }
  if (t === "svg" || t === "SVG") { const tt = el.querySelector("title"); if (tt) return norm(tt.textContent); }
  if (t === "FIELDSET") { const lg = el.querySelector(":scope > legend"); if (lg) return norm(textOf(lg, lg)); }
  if (t === "TABLE") { const c = el.querySelector("caption"); if (c) return norm(textOf(c, c)); }
  if (!noContent && FROM_CONTENT.has(role(el))) return norm(textOf(el, el));
  return norm(el.getAttribute("title") || "");
};
/**
 * Get all the elements in a root.
 *
 * @param root - The document or an element.
 * @returns The elements under the root.
 */
const all = (root) => [...(root.querySelectorAll ? root.querySelectorAll("*") : [])];
/**
 * Tell if an element is checked, from aria-checked or from `checked`.
 *
 * @param el - The element.
 * @returns True if the element is checked.
 */
const checkedOf = (el) => (el.getAttribute("aria-checked") != null ? el.getAttribute("aria-checked") === "true" : !!el.checked);
/**
 * Get the text of an element for getByText.
 *
 * @param e - The element.
 * @returns The value of an input button, or else the text content.
 */
const own = (e) => (e.tagName === "INPUT" && ["button", "submit"].includes(e.type) ? e.value : e.textContent);
/**
 * Apply one step of a locator to each element that the previous steps found.
 *
 * @param roots - The elements that the previous steps found.
 * @param s - The step.
 * @returns The elements that the step finds.
 */
const step = (roots, s) => {
  const out = [];
  /**
   * Add an element to the result, if the result does not have it.
   *
   * @param e - The element.
   */
  const add = (e) => { if (!out.includes(e)) out.push(e); };
  if (s.k === "nth") { const list = roots; const i = s.i < 0 ? list.length + s.i : s.i; return list[i] ? [list[i]] : []; }
  if (s.k === "filter") {
    return roots.filter((e) => {
      if (s.visible !== undefined && visible(e) !== s.visible) return false;
      if (s.hasText && !textMatch(e.textContent, s.hasText, false)) return false;
      if (s.hasNotText && textMatch(e.textContent, s.hasNotText, false)) return false;
      if (s.has && !resolve(s.has, [e]).length) return false;
      if (s.hasNot && resolve(s.hasNot, [e]).length) return false;
      return true;
    });
  }
  for (const root of roots) {
    if (s.k === "css") {
      let sel = s.css, vis = false;
      if (sel === "visible=true") { for (const e of [root]) if (visible(e)) add(e); continue; }
      if (sel.endsWith(":visible")) { vis = true; sel = sel.slice(0, -":visible".length); }
      for (const e of root.querySelectorAll(sel)) if (!vis || visible(e)) add(e);
    } else if (s.k === "role") {
      for (const e of all(root)) {
        if (role(e) !== s.role) continue;
        if (!s.includeHidden && hiddenA11y(e)) continue;
        if (s.level !== undefined && Number((e.getAttribute("aria-level")) || (/^H([1-6])$/.exec(e.tagName) || [])[1]) !== s.level) continue;
        if (s.checked !== undefined && checkedOf(e) !== s.checked) continue;
        if (s.name !== undefined && !textMatch(accName(e), s.name, s.exact)) continue;
        add(e);
      }
    } else if (s.k === "label") {
      for (const e of all(root)) {
        const names = [];
        if (e.getAttribute("aria-label")) names.push(e.getAttribute("aria-label"));
        const by = e.getAttribute("aria-labelledby");
        if (by) names.push(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
        for (const l of labelsOf(e)) names.push(textOf(l, l).replace(e.value ?? "", ""));
        if (names.some((n) => textMatch(n, s.text, s.exact))) add(e);
      }
    } else if (s.k === "placeholder") {
      for (const e of root.querySelectorAll("[placeholder]")) if (textMatch(e.getAttribute("placeholder"), s.text, s.exact)) add(e);
    } else if (s.k === "text") {
      const cands = all(root).filter((e) => !["SCRIPT", "STYLE", "HEAD", "TITLE", "TEMPLATE"].includes(e.tagName));
      const hits = cands.filter((e) => textMatch(own(e), s.text, s.exact));
      for (const e of hits) if (![...e.children].some((c) => hits.includes(c))) add(e);
    }
  }
  return out;
};
/**
 * Find the elements of a locator.
 *
 * @param chain - The steps of the locator.
 * @param roots - The elements where the first step starts.
 * @returns The elements that the locator finds.
 */
const resolve = (chain, roots = [document]) => { let cur = roots; for (const s of chain) cur = step(cur, s); return cur.filter((e) => e !== document); };

/**
 * Find the center of the first box of an element, where Playwright clicks.
 *
 * A link that wraps has a gap in its bounding box.
 *
 * @param el - The element.
 * @returns The x and y of the center.
 */
const center = (el) => { const r = [...el.getClientRects()].find((b) => b.width && b.height) ?? el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
/**
 * Tell if an element is enabled.
 *
 * @param el - The element.
 * @returns True if the element and its fieldset are not disabled.
 */
const enabled = (el) => !(el.disabled || el.closest("fieldset[disabled]") || el.getAttribute("aria-disabled") === "true");
/**
 * Tell if an element is editable.
 *
 * @param el - The element.
 * @returns True if it is an enabled field that is not read-only.
 */
const editable = (el) => enabled(el) && !el.readOnly && (el.matches("input, textarea, select") || el.isContentEditable);
/**
 * Tell if the elements are actionable, as Playwright does.
 *
 * There must be one element (strict mode). The element must be visible, still
 * and enabled. It must also be the element that a tap at its center hits.
 * `need` tells which of these checks apply.
 *
 * @param els - The elements that the locator finds.
 * @param need - The checks for the action.
 * @returns `el` if the element is actionable. `wait` with the cause, if it
 *   is not actionable now. `error` if more than one element matches.
 */
const actionable = (els, need) => {
  if (els.length === 0) return { wait: "no element yet" };
  if (els.length > 1 && !need.any) return { error: `strict mode: ${els.length} elements match` };
  const el = els[0];
  if (need.visible !== false && !visible(el)) return { wait: "not visible" };
  if (need.enabled && !enabled(el)) return { wait: "disabled" };
  if (need.editable && !editable(el)) return { wait: "not editable" };
  if (need.hit) {
    el.scrollIntoView({ block: "center", inline: "center" });
    const p = center(el);
    const at = document.elementFromPoint(p.x, p.y);
    if (at && at !== el && !el.contains(at) && !(el.tagName === "LABEL" && el.control === at) && !(at.tagName === "LABEL" && at.control === el)) { const cls = at.getAttribute("class"); return { wait: `covered by <${at.tagName.toLowerCase()}${cls ? "." + cls.split(" ")[0] : ""}>` }; }
  }
  return { el };
};
/**
 * Send a pointer or mouse event of a touch to an element.
 *
 * @param el - The element.
 * @param type - The type of the event, for example "pointerdown".
 * @param p - The x and y of the touch.
 * @returns False if a handler canceled the event, else true.
 */
const pointer = (el, type, p) => el.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, button: 0, buttons: type.endsWith("down") ? 1 : 0, pointerType: "touch", isPrimary: true, view: window }));
/**
 * Put a text into the focused element.
 *
 * @param text - The text.
 */
const insertText = (text) => { if (!document.execCommand("insertText", false, text)) { const el = document.activeElement; if (el && "value" in el) { setValue(el, el.value + text); } } };
/**
 * Set the value of a field, and send an input event.
 *
 * @param el - The field.
 * @param v - The value.
 */
const setValue = (el, v) => {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: v }));
};
const KEYS = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, Tab: 9, Backspace: 8 };
/**
 * Press a key on the focused element, with its default actions.
 *
 * @param combo - The key and its modifier keys, for example "Meta+a".
 */
const press = (combo) => {
  const parts = combo.split("+");
  const key = parts.pop();
  const mods = new Set(parts.map((m) => (m === "ControlOrMeta" ? "Meta" : m)));
  const target = document.activeElement || document.body;
  const init = { key, code: key.length === 1 ? (/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`) : key, keyCode: KEYS[key] ?? key.toUpperCase().charCodeAt(0), bubbles: true, cancelable: true, composed: true, metaKey: mods.has("Meta"), ctrlKey: mods.has("Control"), shiftKey: mods.has("Shift"), altKey: mods.has("Alt") };
  const down = target.dispatchEvent(new KeyboardEvent("keydown", init));
  // Do the default actions of the browser. A key event from a script does not
  // get them.
  if (down) {
    const editableNow = target.matches?.("input, textarea") || target.isContentEditable;
    if (mods.has("Meta") && key.toLowerCase() === "a") { if (target.select) target.select(); else document.execCommand("selectAll"); }
    else if (key.length === 1 && !mods.has("Meta") && !mods.has("Control") && editableNow) insertText(key);
    else if (key === "Enter" && !mods.size && target.tagName === "INPUT" && target.form) target.form.requestSubmit();
    else if (key === "Enter" && !mods.size && target.isContentEditable) document.execCommand("insertParagraph");
    else if (key === "Escape") { const d = [...document.querySelectorAll("dialog[open]")].pop(); if (d && d.dispatchEvent(new Event("cancel", { cancelable: true }))) d.close(); }
    else if (key === "Backspace" && editableNow) document.execCommand("delete");
  }
  target.dispatchEvent(new KeyboardEvent("keyup", init));
};

// These are the files that the app gives to the browser to save. The script
// keeps them for waitForEvent("download"), in place of the download sheet of
// iOS.
const downloads = [];
/**
 * Keep the file of a download link. If this fails, keep the error.
 *
 * @param a - The link.
 * @returns A promise that resolves when the file or the error is kept.
 */
const keep = (a) => take(a).catch((e) => downloads.push({ error: String(e?.message ?? e) }));
// The CSP of the app refuses fetch("blob:…"). Thus the script reads the Blob
// that the app gave to createObjectURL.
const blobs = new Map();
const made = URL.createObjectURL.bind(URL);
/**
 * Read the Blob of a download link, and keep it as base64.
 *
 * @param a - The link.
 * @throws Error if this page did not make the Blob.
 */
const take = async (a) => {
  const blob = blobs.get(a.href);
  if (!blob) throw new Error(`no Blob made here for ${a.href}`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  downloads.push({ name: a.download, url: a.href, b64: btoa(s) });
};
if (!window.pwShim) {
  URL.createObjectURL = (b) => { const u = made(b); blobs.set(u, b); return u; };
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute("download")) { void keep(this); return; } return HTMLElement.prototype.click.call(this); };
  document.addEventListener("click", (e) => { const a = e.target.closest?.("a[download]"); if (a && !e.defaultPrevented) { e.preventDefault(); void keep(a); } }, true);

  window.pwShim = {
    count: (chain) => resolve(chain).length,
    // These give the data that a matcher needs, for each element that the
    // locator finds.
    css: (chain, prop) => resolve(chain).map((el) => getComputedStyle(el).getPropertyValue(prop)),
    read: (chain) => resolve(chain).map((el) => ({ visible: visible(el), text: norm(el.textContent), inner: el.innerText ?? el.textContent, value: "value" in el ? String(el.value) : null, checked: checkedOf(el), enabled: enabled(el), editable: editable(el), focused: document.activeElement === el, attrs: Object.fromEntries([...el.attributes].map((a) => [a.name, a.value])), cls: String(el.className?.baseVal ?? el.className ?? "") })),
    act(chain, action, arg) {
      const need = { click: { enabled: true, hit: true }, check: { enabled: true, hit: true }, uncheck: { enabled: true, hit: true }, fill: { editable: true }, press: {}, select: { enabled: true }, focus: {}, value: { visible: false }, attr: { visible: false }, files: { visible: false }, dispatch: { visible: false }, box: { visible: false }, text: { visible: false } }[action];
      const a = actionable(resolve(chain), need);
      if (!a.el) return a;
      const el = a.el;
      if (action === "click" || action === "check" || action === "uncheck") {
        if ((action === "check" && checkedOf(el)) || (action === "uncheck" && !checkedOf(el))) return { ok: true };
        const p = center(el);
        for (const t of ["pointerdown", "mousedown"]) pointer(el, t, p);
        if (el.focus && !el.matches(":focus-within")) el.focus({ preventScroll: true });
        for (const t of ["pointerup", "mouseup"]) pointer(el, t, p);
        el.click();
        return { ok: true };
      }
      if (action === "fill") {
        el.focus();
        if (["date", "month", "time", "datetime-local", "number", "range", "color"].includes(el.type) || el.tagName === "SELECT") { setValue(el, arg); el.dispatchEvent(new Event("change", { bubbles: true })); return { ok: true }; }
        if (el.isContentEditable) document.execCommand("selectAll"); else el.select?.();
        if (arg === "") { if (!document.execCommand("delete")) setValue(el, ""); }
        else if (!document.execCommand("insertText", false, arg) || (el.value !== undefined && el.value !== arg && !el.isContentEditable)) setValue(el, arg);
        return { ok: true };
      }
      if (action === "press") { el.focus(); press(arg); return { ok: true }; }
      if (action === "focus") { el.focus(); return { ok: true }; }
      if (action === "select") {
        const want = [].concat(arg);
        const opts = [...el.options];
        const picked = want.map((w) => opts.find((o) => (typeof w === "string" ? o.value === w || norm(o.label) === norm(w) : w.label !== undefined ? norm(o.label) === norm(w.label) : w.value !== undefined ? o.value === w.value : opts.indexOf(o) === w.index)));
        if (picked.some((o) => !o)) return { wait: "option not there yet" };
        for (const o of opts) o.selected = picked.includes(o);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: picked.map((o) => o.value) };
      }
      if (action === "value") return { ok: String(el.value ?? "") };
      if (action === "text") return { ok: el.textContent };
      if (action === "inner") return { ok: el.innerText };
      if (action === "attr") return { ok: el.getAttribute(arg) };
      if (action === "box") { const r = el.getBoundingClientRect(); return { ok: r.width || r.height ? { x: r.x, y: r.y, width: r.width, height: r.height } : null }; }
      if (action === "dispatch") { el.dispatchEvent(new Event(arg.type, { bubbles: true, cancelable: true, ...arg.init })); return { ok: true }; }
      if (action === "files") {
        const dt = new DataTransfer();
        for (const f of arg) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.mimeType }));
        el.files = dt.files;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true };
      }
      return { error: `unknown action ${action}` };
    },
    press,
    type: (text) => { for (const ch of text) press(ch); },
    takeDownload: () => downloads.shift() ?? null,
  };
}
