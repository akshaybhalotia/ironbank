// This module gives Safari on an iPhone on USB as a Playwright context, page
// and locators. It uses Web Inspector (ios_webkit_debug_proxy). It has only
// the parts that the browser tests of the app use. inject.js finds the
// elements in the page and does the actions on them.
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect as realExpect} from '@playwright/test';
import * as readers from '../../src/check.ts';

const INJECT = readFileSync(new URL('./inject.js', import.meta.url), 'utf8');
export const BASE = process.env.TALLYBOUND_DEVICE_URL ?? '';
const INSPECTOR = process.env.IWDP ?? 'http://localhost:9222';
/**
 * Wait for a time.
 *
 * @param ms - The time, in ms.
 * @returns A promise that resolves after the time.
 */
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Text = {s: string} | {re: string; flags: string};
/**
 * Write a text or a pattern in the form that inject.js reads.
 *
 * @param t - The text, or a pattern.
 * @returns The text as `s`, or the source and the flags of the pattern.
 */
const text = (t: string | RegExp): Text =>
  t instanceof RegExp ? {re: t.source, flags: t.flags} : {s: t};
type Step = Record<string, unknown>;
type Message = Record<string, unknown>;
// The data that inject.js reads from one element, for the matchers.
type Seen = {
  visible: boolean;
  text: string;
  inner: string;
  value: string | null;
  checked: boolean;
  enabled: boolean;
  editable: boolean;
  focused: boolean;
  attrs: Record<string, string>;
  cls: string;
};
type Timeout = {timeout?: number};

/**
 * Read a field of a value, if the value is an object.
 *
 * @param x - The value.
 * @param k - The field's name.
 * @returns The field's value, or undefined if the value is not an object.
 */
function field(x: unknown, k: string): unknown {
  return readers.isRec(x) ? x[k] : undefined;
}

/**
 * Write a value from the page for a message: a string as it is, anything else
 * as JSON.
 *
 * @param v - The value.
 * @returns The text.
 */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (
    v == null ||
    typeof v === 'number' ||
    typeof v === 'boolean' ||
    typeof v === 'bigint'
  )
    return String(v);
  return JSON.stringify(v) ?? typeof v;
}

/**
 * Read an object whose values are all strings.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The object.
 * @throws Malformed if the value has an incorrect type.
 */
function strings(v: unknown, what = 'a value'): Record<string, string> {
  return Object.fromEntries(
    Object.entries(readers.rec(v, what)).map(([k, x]) => [
      k,
      readers.str(x, `${what}.${k}`),
    ])
  );
}

/**
 * Read what inject.js gives for one element.
 *
 * @param v - The value from the page.
 * @param what - The name of the value, for the error.
 * @returns The element's state.
 * @throws Malformed if the value has an incorrect type.
 */
function readSeen(v: unknown, what = 'an element'): Seen {
  const o = readers.rec(v, what);
  return {
    visible: readers.bool(o.visible, 'visible'),
    text: readers.str(o.text, 'text'),
    inner: readers.str(o.inner, 'inner'),
    value: readers.nullable(readers.str)(o.value, 'value'),
    checked: readers.bool(o.checked, 'checked'),
    enabled: readers.bool(o.enabled, 'enabled'),
    editable: readers.bool(o.editable, 'editable'),
    focused: readers.bool(o.focused, 'focused'),
    attrs: strings(o.attrs, 'attrs'),
    cls: readers.str(o.cls, 'cls'),
  };
}

/**
 * One Safari tab, through Web Inspector.
 */
class Tab {
  sock!: WebSocket;
  target: string | null = null;
  private n = 0;
  private waiting = new Map<number, (x: Message) => void>();
  listeners: Array<(method: string, params: Message) => void> = [];
  readonly page: number;
  /**
   * Make a tab for a page of the inspector.
   *
   * @param page - The number of the page in the list of the inspector.
   */
  constructor(page: number) {
    this.page = page;
  }
  /**
   * Connect to the tab, and wait a maximum of 3 s for its target.
   *
   * @throws The error event of the socket if the socket cannot open.
   */
  async open(): Promise<void> {
    this.sock = new WebSocket(
      `${INSPECTOR.replace(/^http/, 'ws')}/devtools/page/${this.page}`
    );
    this.sock.addEventListener('message', e => {
      const m = readers.rec(JSON.parse(String(e.data)), 'message');
      if (m.method === 'Target.targetCreated') {
        const id = field(field(m.params, 'targetInfo'), 'targetId');
        this.target = typeof id === 'string' ? id : null;
      }
      if (m.method !== 'Target.dispatchMessageFromTarget') return;
      const x = readers.rec(
        JSON.parse(readers.str(field(m.params, 'message'), 'message')),
        'message'
      );
      if (typeof x.id === 'number' && x.id) {
        this.waiting.get(x.id)?.(x);
        this.waiting.delete(x.id);
      } else
        for (const l of this.listeners)
          l(String(x.method), readers.isRec(x.params) ? x.params : {});
    });
    await new Promise((r, no) => {
      this.sock.addEventListener('open', r);
      this.sock.addEventListener('error', no);
    });
    for (let i = 0; i < 30 && !this.target; i++) await sleep(100);
  }
  /**
   * Send a protocol command to the target of the tab.
   *
   * @param method - The name of the command, for example `Runtime.evaluate`.
   * @param params - The parameters of the command.
   * @param ms - The time to wait for the answer, in ms.
   * @returns The result of the command.
   * @throws Error if the phone gives an error, or no answer in time.
   */
  send(method: string, params: object = {}, ms = 30_000): Promise<unknown> {
    return new Promise((res, no) => {
      const i = ++this.n;
      const t = setTimeout(() => {
        this.waiting.delete(i);
        no(new Error(`${method}: no answer from the phone`));
      }, ms);
      this.waiting.set(i, x => {
        clearTimeout(t);
        if (x.error)
          no(new Error(`${method}: ${String(field(x.error, 'message'))}`));
        else res(x.result);
      });
      this.sock.send(
        JSON.stringify({
          id: i,
          method: 'Target.sendMessageToTarget',
          params: {
            targetId: this.target,
            message: JSON.stringify({id: i, method, params}),
          },
        })
      );
    });
  }
  /**
   * Get the value of a synchronous expression in the page.
   *
   * If a load removed the page library (inject.js), the function installs it
   * first.
   *
   * @param expression - The JavaScript expression.
   * @param gesture - True to run the expression as a gesture of the user.
   * @returns The value of the expression.
   * @throws Error if the expression throws, or if the page library does not
   *   install.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async value(expression: string, gesture = false): Promise<unknown> {
    for (let i = 0; i < 2; i++) {
      const r = readers.rec(
        await this.send('Runtime.evaluate', {
          expression: `window.pwShim ? (${expression}) : "__no_pw__"`,
          returnByValue: true,
          emulateUserGesture: gesture,
        }),
        'Runtime.evaluate'
      );
      if (r.wasThrown)
        throw new Error(
          `in the phone's page: ${asText(field(r.result, 'description') ?? JSON.stringify(r.result))}`
        );
      const v = field(r.result, 'value');
      if (v !== '__no_pw__') return v;
      await this.send('Runtime.evaluate', {
        expression: `(() => {\n${INJECT}\n})()`,
      });
    }
    throw new Error("couldn't install the page library");
  }
  /**
   * Get the value of an async expression in the page.
   *
   * `Runtime.evaluate` in Safari does not wait for a promise. Thus the page
   * keeps the result on `window`, and the function reads it back.
   *
   * @param expression - The JavaScript expression.
   * @param ms - The time to wait for the value, in ms.
   * @returns The value, or null if the value is undefined.
   * @throws Error if the expression throws, or if there is no answer in time.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async awaitValue(expression: string, ms = 120_000): Promise<unknown> {
    const key = `r${Math.random().toString(36).slice(2)}`;
    await this.value(
      `(window.__out ??= {}, Promise.resolve().then(() => (${expression})).then((v) => { window.__out.${key} = { v: v === undefined ? null : v }; }, (e) => { window.__out.${key} = { e: String(e && e.message || e) }; }), 0)`
    );
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await this.value(
        `window.__out && window.__out.${key} && JSON.stringify(window.__out.${key})`
      ).catch(() => null);
      if (r) {
        await this.value(`delete window.__out.${key}`).catch(() => {});
        const x = readers.rec(JSON.parse(readers.str(r, 'answer')), 'answer');
        if ('e' in x) throw new Error(String(x.e));
        return x.v;
      }
      await sleep(50);
    }
    throw new Error(`no answer in ${ms / 1000} s: ${expression.slice(0, 80)}`);
  }
  /**
   * Close the socket of the tab, and ignore an error.
   */
  close(): void {
    try {
      this.sock.close();
    } catch {}
  }
}

/**
 * Get the list of the tabs from the inspector.
 *
 * @returns The number and the URL of each tab.
 * @throws Malformed if the list of tabs has an incorrect type.
 */
async function tabs(): Promise<Array<{n: number; url: string}>> {
  const json: unknown = await (await fetch(`${INSPECTOR}/json`)).json();
  return readers.listOf(json, readers.rec, 'tabs').map((t, i) => ({
    n: Number(String(t.webSocketDebuggerUrl).split('/').pop()) || i + 1,
    url: String(t.url),
  }));
}

/**
 * Find the tab that Safari shows on the screen.
 *
 * @returns The tab, connected.
 * @throws Error if no tab is visible.
 */
async function visibleTab(): Promise<Tab> {
  for (const t of await tabs()) {
    const tab = new Tab(t.n);
    try {
      await tab.open();
      const r = await tab.send(
        'Runtime.evaluate',
        {expression: 'document.visibilityState', returnByValue: true},
        3000
      );
      if (field(field(r, 'result'), 'value') === 'visible') return tab;
    } catch {}
    tab.close();
  }
  throw new Error(
    'no Safari tab on screen: unlock the iPhone, Auto-Lock off, Safari in front'
  );
}

/**
 * Send a test control to the proxy (device/proxy.mjs).
 *
 * @param path - The path of the control, for example /__offline.
 * @param body - The body, as JSON.
 * @returns The answer of the proxy, or {} if the answer is not JSON.
 * @throws Error if the status of the response is not OK.
 */
const proxy = async (path: string, body: object): Promise<unknown> => {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  const answer: unknown = await r.json().catch(() => ({}));
  return answer;
};

/**
 * A Playwright locator on the phone.
 *
 * The locator holds a chain of steps. inject.js finds the elements in the page
 * with these steps.
 */
export class PhoneLocator {
  readonly page: PhonePage;
  readonly chain: Step[];
  /**
   * Make a locator.
   *
   * @param page - The page.
   * @param chain - The steps.
   */
  constructor(page: PhonePage, chain: Step[]) {
    this.page = page;
    this.chain = chain;
  }
  /**
   * Make a locator with one more step.
   *
   * @param s - The step.
   * @returns The new locator.
   */
  private with(s: Step) {
    return new PhoneLocator(this.page, [...this.chain, s]);
  }
  /**
   * Find elements in the elements of this locator.
   *
   * @param sel - A CSS selector, or a locator whose steps this function adds.
   * @param o - The filters: a text in the element, or a locator in the element.
   * @returns The new locator.
   */
  locator(
    sel: string | PhoneLocator,
    o: {hasText?: string | RegExp; has?: PhoneLocator} = {}
  ): PhoneLocator {
    const l =
      typeof sel === 'string'
        ? this.with({k: 'css', css: sel})
        : new PhoneLocator(this.page, [...this.chain, ...sel.chain]);
    return o.hasText || o.has ? l.filter(o) : l;
  }
  /**
   * Find elements by their ARIA role, as Playwright does.
   *
   * @param role - The role.
   * @param o - The options: name, exact, level, checked and includeHidden.
   * @returns The new locator.
   */
  getByRole(
    role: string,
    o: {
      name?: string | RegExp;
      exact?: boolean;
      level?: number;
      checked?: boolean;
      includeHidden?: boolean;
    } = {}
  ): PhoneLocator {
    return this.with({
      k: 'role',
      role,
      name: o.name === undefined ? undefined : text(o.name),
      exact: !!o.exact,
      level: o.level,
      checked: o.checked,
      includeHidden: o.includeHidden,
    });
  }
  /**
   * Find elements by their label.
   *
   * @param t - The text, or a pattern.
   * @param o - The options: exact.
   * @returns The new locator.
   */
  getByLabel(t: string | RegExp, o: {exact?: boolean} = {}): PhoneLocator {
    return this.with({k: 'label', text: text(t), exact: !!o.exact});
  }
  /**
   * Find elements by their text.
   *
   * @param t - The text, or a pattern.
   * @param o - The options: exact.
   * @returns The new locator.
   */
  getByText(t: string | RegExp, o: {exact?: boolean} = {}): PhoneLocator {
    return this.with({k: 'text', text: text(t), exact: !!o.exact});
  }
  /**
   * Find elements by their placeholder.
   *
   * @param t - The text, or a pattern.
   * @param o - The options: exact.
   * @returns The new locator.
   */
  getByPlaceholder(
    t: string | RegExp,
    o: {exact?: boolean} = {}
  ): PhoneLocator {
    return this.with({k: 'placeholder', text: text(t), exact: !!o.exact});
  }
  /**
   * Keep only the first element.
   *
   * @returns The new locator.
   */
  first(): PhoneLocator {
    return this.with({k: 'nth', i: 0});
  }
  /**
   * Keep only the last element.
   *
   * @returns The new locator.
   */
  last(): PhoneLocator {
    return this.with({k: 'nth', i: -1});
  }
  /**
   * Keep only one element.
   *
   * @param i - The index of the element, from 0. A negative index counts from
   *   the end.
   * @returns The new locator.
   */
  nth(i: number): PhoneLocator {
    return this.with({k: 'nth', i});
  }
  /**
   * Keep only the elements that match the filters.
   *
   * @param o - The filters: hasText, hasNotText, has, hasNot and visible.
   * @returns The new locator.
   */
  filter(o: {
    hasText?: string | RegExp;
    hasNotText?: string | RegExp;
    has?: PhoneLocator;
    hasNot?: PhoneLocator;
    visible?: boolean;
  }): PhoneLocator {
    return this.with({
      k: 'filter',
      hasText: o.hasText === undefined ? undefined : text(o.hasText),
      hasNotText: o.hasNotText === undefined ? undefined : text(o.hasNotText),
      has: o.has?.chain,
      hasNot: o.hasNot?.chain,
      visible: o.visible,
    });
  }
  /**
   * Name the locator, for messages.
   *
   * @returns The steps of the locator, as JSON.
   */
  toString(): string {
    return `phone locator ${JSON.stringify(this.chain)}`;
  }

  /**
   * Do an action on the element of the locator.
   *
   * The function tries again until the element is actionable, as Playwright
   * does.
   *
   * @param action - The name of the action in inject.js, for example "click".
   * @param arg - The value for the action.
   * @param timeout - The time to try, in ms.
   * @returns The result of the action.
   * @throws Error if the action fails, or if the element is not actionable in
   *   time.
   */
  async act(action: string, arg?: unknown, timeout = 30_000): Promise<unknown> {
    const end = Date.now() + timeout;
    let last = '';
    for (;;) {
      const r = await this.page.tab.value(
        `window.pwShim.act(${JSON.stringify(this.chain)}, ${JSON.stringify(action)}, ${JSON.stringify(arg ?? null)})`
      );
      if (readers.isRec(r) && 'ok' in r) {
        await sleep(30);
        return r.ok;
      }
      const error = field(r, 'error');
      if (error)
        throw new Error(`${action} on ${this.toString()}: ${asText(error)}`);
      last = asText(field(r, 'wait') ?? '?');
      if (Date.now() > end)
        throw new Error(
          `${action} on ${this.toString()}: still ${last} after ${timeout / 1000} s`
        );
      await sleep(100);
    }
  }
  /**
   * Click the element.
   *
   * @param o - The options: timeout.
   * @returns True when the click is done.
   */
  click(o: {timeout?: number} = {}): Promise<unknown> {
    return this.act('click', null, o.timeout);
  }
  /**
   * Tap the element. A tap is the same as a click.
   *
   * @param o - The options: timeout.
   * @returns True when the tap is done.
   */
  tap(o: {timeout?: number} = {}): Promise<unknown> {
    return this.act('click', null, o.timeout);
  }
  /**
   * Check the element, if it is not checked.
   *
   * @param o - The options: timeout.
   * @returns True when the element is checked.
   */
  check(o: {timeout?: number} = {}): Promise<unknown> {
    return this.act('check', null, o.timeout);
  }
  /**
   * Uncheck the element, if it is checked.
   *
   * @param o - The options: timeout.
   * @returns True when the element is not checked.
   */
  uncheck(o: {timeout?: number} = {}): Promise<unknown> {
    return this.act('uncheck', null, o.timeout);
  }
  /**
   * Check or uncheck the element.
   *
   * @param v - True to check the element, false to uncheck it.
   * @returns True when the element has the state.
   */
  setChecked(v: boolean): Promise<unknown> {
    return v ? this.check() : this.uncheck();
  }
  /**
   * Put a value in the field.
   *
   * @param v - The value.
   * @param o - The options: timeout.
   * @returns True when the field has the value.
   */
  fill(v: string, o: {timeout?: number} = {}): Promise<unknown> {
    return this.act('fill', v, o.timeout);
  }
  /**
   * Remove the value of the field.
   *
   * @returns True when the field is empty.
   */
  clear(): Promise<unknown> {
    return this.act('fill', '');
  }
  /**
   * Press a key on the element.
   *
   * @param k - The key, for example "Enter" or "Meta+a".
   * @returns True when the key is pressed.
   */
  press(k: string): Promise<unknown> {
    return this.act('press', k);
  }
  /**
   * Type a text into the element, one key at a time.
   *
   * @param t - The text.
   */
  async type(t: string): Promise<void> {
    await this.act('focus');
    await this.page.tab.value(`window.pwShim.type(${JSON.stringify(t)})`);
  }
  /**
   * Type a text into the element, one key at a time.
   *
   * @param t - The text.
   * @returns A promise that resolves when the text is typed.
   */
  pressSequentially(t: string): Promise<void> {
    return this.type(t);
  }
  /**
   * Focus the element.
   *
   * @returns True when the element has the focus.
   */
  focus(): Promise<unknown> {
    return this.act('focus');
  }
  /**
   * Select options in a select element.
   *
   * @param v - The options: values, labels, or objects with a value, a label or
   *   an index.
   * @returns The values of the selected options.
   */
  selectOption(v: unknown): Promise<unknown> {
    return this.act('select', v);
  }
  /**
   * Get the value of the field.
   *
   * @returns The value, as text.
   */
  inputValue(): Promise<unknown> {
    return this.act('value');
  }
  /**
   * Get the text content of the element.
   *
   * @returns The text content.
   */
  textContent(): Promise<unknown> {
    return this.act('text');
  }
  /**
   * Get an attribute of the element.
   *
   * @param n - The name of the attribute.
   * @returns The value, or null if the element does not have the attribute.
   */
  getAttribute(n: string): Promise<unknown> {
    return this.act('attr', n);
  }
  /**
   * Get the box of the element.
   *
   * @returns The x, y, width and height, or null if the box has no size.
   */
  boundingBox(): Promise<unknown> {
    return this.act('box');
  }
  /**
   * Send an event to the element.
   *
   * @param type - The type of the event.
   * @param init - The options of the event.
   * @returns True when the event is sent.
   */
  dispatchEvent(type: string, init: object = {}): Promise<unknown> {
    return this.act('dispatch', {type, init});
  }
  /**
   * Put files in a file input.
   *
   * @param f - One file or a list of files, each with a name, a MIME type and
   *   the bytes.
   * @returns True when the input has the files.
   */
  async setInputFiles(
    f:
      | {name: string; mimeType: string; buffer: Uint8Array}
      | Array<{name: string; mimeType: string; buffer: Uint8Array}>
  ): Promise<unknown> {
    return this.act(
      'files',
      (Array.isArray(f) ? f : [f]).map(x => ({
        name: x.name,
        mimeType: x.mimeType,
        b64: Buffer.from(x.buffer).toString('base64'),
      }))
    );
  }
  /**
   * Count the elements that the locator finds.
   *
   * @returns The number of elements.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async count(): Promise<number> {
    return readers.num(
      await this.page.tab.value(
        `window.pwShim.count(${JSON.stringify(this.chain)})`
      ),
      'count'
    );
  }
  /**
   * Read the state of each element that the locator finds.
   *
   * @returns The state of each element.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async read(): Promise<Seen[]> {
    return readers.listOf(
      await this.page.tab.value(
        `window.pwShim.read(${JSON.stringify(this.chain)})`
      ),
      readSeen,
      'elements'
    );
  }
  /**
   * Tell if the first element is visible.
   *
   * @returns True if it is visible. False if there is no element.
   */
  async isVisible(): Promise<boolean> {
    const r = await this.read();
    return r.length > 0 && r[0].visible;
  }
  /**
   * Tell if the first element is hidden.
   *
   * @returns True if it is not visible, or if there is no element.
   */
  async isHidden(): Promise<boolean> {
    return !(await this.isVisible());
  }
  /**
   * Tell if the first element is checked.
   *
   * @returns True if it is checked. False if there is no element.
   */
  async isChecked(): Promise<boolean> {
    return (await this.read())[0]?.checked ?? false;
  }
  /**
   * Get the text of each element, with its spaces collapsed.
   *
   * @returns The texts.
   */
  async allTextContents(): Promise<string[]> {
    return (await this.read()).map(r => r.text);
  }
  /**
   * Get the inner text of each element.
   *
   * @returns The inner texts.
   */
  async allInnerTexts(): Promise<string[]> {
    return (await this.read()).map(r => r.inner);
  }
  /**
   * Get the inner text of the element.
   *
   * @returns The inner text.
   */
  async innerText(): Promise<unknown> {
    return this.act('inner');
  }
  /**
   * Tell if the first element is enabled.
   *
   * @returns True if it is enabled. False if there is no element.
   */
  async isEnabled(): Promise<boolean> {
    return (await this.read())[0]?.enabled ?? false;
  }
  /**
   * Make one locator for each element that the locator finds.
   *
   * @returns The locators.
   */
  async all(): Promise<PhoneLocator[]> {
    return Array.from({length: await this.count()}, (slot, i) => this.nth(i));
  }
  /**
   * Get a computed CSS property of each element.
   *
   * @param prop - The name of the property.
   * @returns The value for each element.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async css(prop: string): Promise<string[]> {
    return readers.listOf(
      await this.page.tab.value(
        `window.pwShim.css(${JSON.stringify(this.chain)}, ${JSON.stringify(prop)})`
      ),
      readers.str,
      'styles'
    );
  }
  /**
   * Focus the element, in place of a scroll into view.
   */
  async scrollIntoViewIfNeeded(): Promise<void> {
    await this.act('focus');
  }
  /**
   * Wait until the elements have a state.
   *
   * @param o - The options: state ("visible" if not given), and timeout in ms
   *   (30 s if not given).
   * @throws Error if the elements do not have the state in time.
   */
  async waitFor(
    o: {
      state?: 'visible' | 'hidden' | 'attached' | 'detached';
      timeout?: number;
    } = {}
  ): Promise<void> {
    const state = o.state ?? 'visible';
    const end = Date.now() + (o.timeout ?? 30_000);
    for (;;) {
      const r = await this.read();
      if (
        state === 'attached'
          ? r.length > 0
          : state === 'detached'
            ? r.length === 0
            : state === 'visible'
              ? r.some(x => x.visible)
              : !r.some(x => x.visible)
      )
        return;
      if (Date.now() > end)
        throw new Error(`waitFor ${state} on ${this.toString()}: timed out`);
      await sleep(100);
    }
  }
}

/**
 * A file that the app gave to the browser to save, as Playwright's Download.
 */
class Download {
  private d: {name: string; url: string; b64: string};
  /**
   * Make a download.
   *
   * @param d - The name, the URL and the bytes (as base64) of the file.
   */
  constructor(d: {name: string; url: string; b64: string}) {
    this.d = d;
  }
  /**
   * Get the name of the file.
   *
   * @returns The name.
   */
  suggestedFilename() {
    return this.d.name;
  }
  /**
   * Get the URL of the file.
   *
   * @returns The blob URL.
   */
  url() {
    return this.d.url;
  }
  /**
   * Write the file to a new temporary folder.
   *
   * @returns The path of the file.
   */
  async path() {
    const p = join(
      mkdtempSync(join(tmpdir(), 'dl-')),
      this.d.name || 'download'
    );
    writeFileSync(p, Buffer.from(this.d.b64, 'base64'));
    return p;
  }
}

/** The status, the headers and `ok` of a response, as `PhonePage.goto` gives them. */
type PhoneResponse = {
  status: () => number;
  headers: () => Record<string, string>;
  ok: () => boolean;
};

/**
 * The page of a Safari tab on the phone, as Playwright's Page.
 */
export class PhonePage {
  readonly keyboard = {
    press: (k: string): Promise<unknown> =>
      this.tab.value(`window.pwShim.press(${JSON.stringify(k)})`),
    type: (t: string): Promise<unknown> =>
      this.tab.value(`window.pwShim.type(${JSON.stringify(t)})`),
  };
  private events = new Map<string, Array<(x: unknown) => void>>();
  readonly ctx: PhoneContext;
  readonly tab: Tab;
  /**
   * Make a page for a tab.
   *
   * The page sends the console messages and the responses of the tab to the
   * event handlers.
   *
   * @param ctx - The context of the page.
   * @param tab - The tab.
   */
  constructor(ctx: PhoneContext, tab: Tab) {
    this.ctx = ctx;
    this.tab = tab;
    tab.listeners.push((method, p) => {
      if (method === 'Console.messageAdded') {
        const m = readers.rec(p.message, 'message');
        const msg = {
          /**
           * Get the text of the console message.
           *
           * @returns The text.
           */
          text: () => asText(m.text ?? ''),
          /**
           * Get the level of the console message.
           *
           * @returns The level, for example "log" or "warning".
           */
          type: () =>
            m.level === 'warning'
              ? 'warning'
              : m.level === 'log'
                ? 'log'
                : m.level,
        };
        for (const f of this.events.get('console') ?? []) f(msg);
        if (m.source === 'javascript' && m.level === 'error')
          for (const f of this.events.get('pageerror') ?? [])
            f(new Error(String(m.text)));
      }
      if (method === 'Network.responseReceived') {
        const r = p.response;
        for (const f of this.events.get('response') ?? [])
          f({status: () => field(r, 'status'), url: () => field(r, 'url')});
      }
    });
  }
  /**
   * Add a handler for an event of the page.
   *
   * The events are "console", "pageerror" and "response".
   *
   * @param event - The name of the event.
   * @param f - The handler.
   * @returns This page.
   */
  on(event: string, f: (x: unknown) => void): this {
    if (!this.events.has(event)) {
      this.events.set(event, []);
      if (event === 'response') {
        void this.tab.send('Network.enable');
        void this.tab.send('Network.setResourceCachingDisabled', {
          disabled: true,
        });
      } else void this.tab.send('Console.enable');
    }
    this.events.get(event)!.push(f);
    return this;
  }
  /**
   * Get the context of the page.
   *
   * @returns The context.
   */
  context(): PhoneContext {
    return this.ctx;
  }
  /**
   * Add a script that runs before the scripts of the page, from the next load.
   *
   * @param f - The script, as text or as a function.
   * @returns A promise that resolves when the context has the script.
   */
  addInitScript(f: string | (() => void)): Promise<void> {
    return this.ctx.addInitScript(f);
  }
  // This clock has only setFixedTime. From the next load, the Date of the page
  // stays at that time, as with Playwright.
  clock = {
    setFixedTime: (t: Date | number | string): Promise<void> =>
      this.ctx
        .addInitScript(`(() => { const T = ${new Date(t).getTime()}, D = Date;
      globalThis.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(T); } static now() { return T; } }; })()`),
  };
  /**
   * Find elements by CSS, as Playwright does.
   *
   * @param sel - The CSS selector.
   * @param o - The filters: a text in the element, or a locator in the element.
   * @returns The locator.
   */
  locator(
    sel: string,
    o?: {hasText?: string | RegExp; has?: PhoneLocator}
  ): PhoneLocator {
    return new PhoneLocator(this, []).locator(sel, o);
  }
  /**
   * Find elements by their ARIA role, as Playwright does.
   *
   * @param role - The role.
   * @param o - The options: name, exact, level, checked and includeHidden.
   * @returns The locator.
   */
  getByRole(
    role: string,
    o?: Parameters<PhoneLocator['getByRole']>[1]
  ): PhoneLocator {
    return new PhoneLocator(this, []).getByRole(role, o);
  }
  /**
   * Find elements by their label.
   *
   * @param t - The text, or a pattern.
   * @param o - The options: exact.
   * @returns The locator.
   */
  getByLabel(t: string | RegExp, o?: {exact?: boolean}): PhoneLocator {
    return new PhoneLocator(this, []).getByLabel(t, o);
  }
  /**
   * Find elements by their text.
   *
   * @param t - The text, or a pattern.
   * @param o - The options: exact.
   * @returns The locator.
   */
  getByText(t: string | RegExp, o?: {exact?: boolean}): PhoneLocator {
    return new PhoneLocator(this, []).getByText(t, o);
  }
  /**
   * Find elements by their placeholder.
   *
   * @param t - The text, or a pattern.
   * @param o - The options: exact.
   * @returns The locator.
   */
  getByPlaceholder(t: string | RegExp, o?: {exact?: boolean}): PhoneLocator {
    return new PhoneLocator(this, []).getByPlaceholder(t, o);
  }
  /**
   * Get the URL of the page.
   *
   * @returns The URL.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async url(): Promise<string> {
    return readers.str(await this.tab.value('location.href'), 'location.href');
  }
  /**
   * Get the title of the page.
   *
   * @returns The title.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async title(): Promise<string> {
    return readers.str(await this.tab.value('document.title'), 'title');
  }
  /**
   * Name the page, for messages.
   *
   * @returns "phone page".
   */
  toString(): string {
    return 'phone page';
  }
  /**
   * Wait until the document of the page is complete.
   *
   * @throws Error if the page does not load in approximately 20 s.
   */
  private async loaded() {
    await sleep(300);
    for (let i = 0; i < 200; i++) {
      if (
        (await this.tab.value('document.readyState').catch(() => null)) ===
        'complete'
      )
        return;
      await sleep(100);
    }
    throw new Error("the page didn't finish loading");
  }
  /**
   * Open a URL in the tab, and wait until the page loads.
   *
   * The response comes from a second fetch of the URL, from the Mac.
   *
   * @param url - The URL, or a path on the server.
   * @returns The status, the headers and `ok` of that response, or null if the
   *   fetch fails.
   */
  async goto(url: string): Promise<PhoneResponse | null> {
    const full = new URL(url, BASE).href;
    await this.ctx.boot(this.tab);
    await this.tab.send('Page.navigate', {url: full});
    await this.loaded();
    const res = await fetch(full).catch(() => null);
    return (
      res && {
        status: (): number => res.status,
        headers: (): Record<string, string> =>
          Object.fromEntries(res.headers.entries()),
        ok: (): boolean => res.ok,
      }
    );
  }
  /**
   * Load the page again, with the init scripts.
   */
  async reload(): Promise<void> {
    await this.ctx.boot(this.tab);
    await this.tab.send('Page.reload');
    await this.loaded();
  }
  /**
   * Run a function or an expression in the page.
   *
   * @param f - The expression, or a function.
   * @param arg - The argument for the function. It goes to the page as JSON.
   * @returns The value.
   */
  evaluate(
    f: string | ((a: never) => unknown),
    arg?: unknown
  ): Promise<unknown> {
    return this.tab.awaitValue(
      typeof f === 'string'
        ? f
        : `(${f.toString()})(${JSON.stringify(arg ?? null)})`
    );
  }
  /**
   * Wait until a function or an expression in the page gives a truthy value.
   *
   * @param f - The expression, or a function.
   * @param arg - The argument for the function.
   * @param o - The options: timeout in ms (30 s if not given).
   * @throws Error if there is no truthy value in time.
   */
  async waitForFunction(
    f: string | ((a: never) => unknown),
    arg?: unknown,
    o: {timeout?: number} = {}
  ): Promise<void> {
    const end = Date.now() + (o.timeout ?? 30_000);
    for (;;) {
      if (await this.evaluate(f, arg).catch(() => false)) return;
      if (Date.now() > end) throw new Error('waitForFunction: timed out');
      await sleep(100);
    }
  }
  /**
   * Wait for a download.
   *
   * @param event - The name of the event. Only "download" is available.
   * @param o - The options: timeout in ms (30 s if not given).
   * @returns The download.
   * @throws Error if the event is not "download", if the download fails, or if
   *   no download occurs in time.
   * @throws Malformed if the download has an incorrect type.
   */
  async waitForEvent(
    event: string,
    o: {timeout?: number} = {}
  ): Promise<Download> {
    if (event !== 'download')
      throw new Error(
        `waitForEvent("${event}") isn't stood in for on the phone`
      );
    const end = Date.now() + (o.timeout ?? 30_000);
    for (;;) {
      const d = await this.tab
        .value('window.pwShim.takeDownload()')
        .catch(() => null);
      const error = field(d, 'error');
      if (error)
        throw new Error(`the download failed in the page: ${asText(error)}`);
      if (d) {
        const got = readers.rec(d, 'download');
        return new Download({
          name: readers.str(got.name, 'name'),
          url: readers.str(got.url, 'url'),
          b64: readers.str(got.b64, 'b64'),
        });
      }
      if (Date.now() > end) throw new Error('no download');
      await sleep(100);
    }
  }
  /**
   * Write a note if the viewport of the phone and the width of the test differ
   * by more than 40 pixels.
   *
   * The phone cannot change the size of its viewport.
   *
   * @param s - The width and the height that the test asks for.
   * @throws Malformed if a value from the page has an incorrect type.
   */
  async setViewportSize(s: {width: number; height: number}): Promise<void> {
    const w = readers.num(await this.tab.value('innerWidth'), 'innerWidth');
    if (Math.abs(w - s.width) > 40)
      console.log(
        `  (the phone's viewport is ${w} px wide, not ${s.width}: it can't be resized)`
      );
  }
  /**
   * Close the tab.
   *
   * The function does not close the first tab of the context in Safari. For all
   * tabs, it closes the socket.
   */
  async close(): Promise<void> {
    if (this.ctx.first !== this)
      await this.tab.value('window.close()').catch(() => {});
    this.tab.close();
  }
}

/**
 * A Playwright browser context for Safari on the phone.
 *
 * It holds the pages (the tabs) of one test.
 */
export class PhoneContext {
  readonly pages: PhonePage[] = [];
  first: PhonePage | null = null;
  private init: string[] = [];
  readonly isPhone = true;
  /**
   * Make a context with an empty profile, as a new persistent context has.
   *
   * A test gets this context before it starts.
   *
   * @returns The context.
   * @throws Error if no tab is visible, if the app does not answer in
   *   approximately 30 seconds, or if the proxy gives an error.
   */
  static async fresh(): Promise<PhoneContext> {
    const tab = await visibleTab();
    await proxy('/__offline', {phone: false});
    await proxy('/__route', {clear: true});
    await tab
      .awaitValue(
        `(async () => { for (const r of await navigator.serviceWorker?.getRegistrations?.() ?? []) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); })()`
      )
      .catch(() => {});
    await tab.send('Page.navigate', {url: `${BASE}/__blank`});
    await sleep(800);
    await tab.awaitValue(`(async () => {
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) await root.removeEntry(name, { recursive: true }).catch(() => {});
      for (const d of (await indexedDB.databases?.()) ?? []) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; });
      localStorage.clear(); sessionStorage.clear();
      await fetch("/__clearcookies", { method: "POST" });
      return true;
    })()`);
    await tab
      .send('Network.setResourceCachingDisabled', {disabled: false})
      .catch(() => {});
    // Wait until the app answers. Then no page from an older build that Safari
    // kept still holds the lock of the app. (Safari frees the lock of a stopped
    // worker late.)
    await tab.send('Page.navigate', {url: `${BASE}/`});
    for (let i = 0; ; i++) {
      await sleep(500);
      const st = await tab
        .awaitValue(
          `typeof tallybound === "undefined" ? null : Promise.race([tallybound.call("status"), new Promise((r) => setTimeout(() => r(null), 1000))])`
        )
        .catch(() => null);
      if (st) break;
      if (i === 60)
        throw new Error(
          "the app doesn't answer: a page Safari kept from an older build may hold its lock (README)"
        );
    }
    await tab.send('Page.navigate', {url: `${BASE}/__blank`});
    await sleep(500);
    const c = new PhoneContext();
    c.first = new PhonePage(c, tab);
    return c;
  }
  /**
   * Prepare a tab before a load: the light color scheme and the init scripts.
   *
   * @param tab - The tab.
   */
  async boot(tab: Tab): Promise<void> {
    await tab.send('Page.enable').catch(() => {});
    await tab
      .send('Page.overrideUserPreference', {
        name: 'PrefersColorScheme',
        value: 'Light',
      })
      .catch(() => {}); // light, as Playwright's default
    await tab
      .send('Page.setBootstrapScript', {source: this.init.join(';\n')})
      .catch(() => {});
  } // empty clears the last test's
  /**
   * Get a page of this context.
   *
   * The first call gives the first tab. Each subsequent call opens one more
   * tab.
   *
   * @returns The page.
   * @throws Error if Safari does not open one more tab in approximately 10 s.
   */
  async newPage(): Promise<PhonePage> {
    if (this.pages.length === 0) {
      this.pages.push(this.first!);
      return this.first!;
    }
    // Open another tab of the same profile from the first tab, as a person
    // does.
    const before = new Set((await tabs()).map(t => t.n));
    await this.first!.tab.value(
      `void window.open("${BASE}/__blank", "_blank")`,
      true
    );
    for (let i = 0; i < 50; i++) {
      await sleep(200);
      const added = (await tabs()).find(t => !before.has(t.n));
      if (added) {
        const tab = new Tab(added.n);
        await tab.open();
        const p = new PhonePage(this, tab);
        this.pages.push(p);
        return p;
      }
    }
    throw new Error("Safari didn't open another tab");
  }
  /**
   * Add a script that runs before the scripts of each page, from the next load.
   *
   * @param f - The script, as text or as a function.
   */
  async addInitScript(f: string | (() => void)): Promise<void> {
    this.init.push(typeof f === 'string' ? f : `(${f.toString()})()`);
  }
  /**
   * Make the phone offline or online, through the proxy.
   *
   * @param on - True to make the phone offline.
   */
  async setOffline(on: boolean): Promise<void> {
    await proxy('/__offline', {phone: on});
  }
  /**
   * Hold back the requests of the phone whose URL matches a pattern.
   *
   * @param pattern - The pattern for the URL.
   * @param handler - The function that gets each request that the proxy holds.
   *   It calls `continue` to send the request.
   */
  async route(
    pattern: RegExp,
    handler: (route: {continue: () => Promise<void>}) => Promise<void>
  ): Promise<void> {
    // This stand-in only holds requests back, as the tests of the app do. The
    // proxy holds each request that matches until the handler continues it.
    await proxy('/__route', {re: pattern.source, flags: pattern.flags});
    /**
     * Get each new request that the proxy holds, and give it to the handler.
     *
     * The function stops when the test clears the routes.
     */
    const poll = async () => {
      for (;;) {
        const r = await proxy('/__route/next', {}).catch(() => null);
        const id = field(r, 'id');
        if (id)
          void handler({
            continue: async () => {
              await proxy('/__route/continue', {id});
            },
          });
        else if (field(r, 'cleared')) return;
        await sleep(100);
      }
    };
    void poll();
  }
  /**
   * Close the other tabs, and the socket of the first tab.
   */
  async close(): Promise<void> {
    for (const p of this.pages.slice(1)) await p.close();
    this.first?.tab.close();
  }
}

// This `expect` is for the locators and the pages of the phone. Playwright's
// `expect` gets all other values.
const LIMIT = 10_000;

/**
 * Tell if an element's text matches what a matcher wants.
 *
 * @param s - The text of the element, with its spaces collapsed.
 * @param want - The text, or a pattern.
 * @param whole - True if the whole text must match, not only a part.
 * @returns True if it matches.
 */
function textHas(s: string, want: string | RegExp, whole: boolean): boolean {
  return want instanceof RegExp
    ? want.test(s)
    : whole
      ? s === want.replace(/\s+/g, ' ').trim()
      : s.includes(want.replace(/\s+/g, ' ').trim());
}

/**
 * Make the matchers for a locator or a page of the phone.
 *
 * @param target - The locator or the page.
 * @param negate - True for the `not` matchers.
 * @returns The matchers.
 */
function phoneExpect(target: PhoneLocator | PhonePage, negate = false) {
  /**
   * Do a check again until it gives the expected result, as Playwright does.
   *
   * @param name - The name of the matcher, for the message.
   * @param check - The function that gives the result and the value it found.
   * @param o - The options: timeout in ms (`LIMIT` if not given).
   * @throws Error if the check does not give the expected result in time, or if
   *   more than one element matches (strict mode).
   */
  const retry = async (
    name: string,
    check: () => Promise<[boolean, unknown]>,
    o: Timeout = {}
  ) => {
    const end = Date.now() + (o.timeout ?? LIMIT);
    let got: unknown;
    for (;;) {
      let ok: boolean;
      try {
        [ok, got] = await check();
      } catch (e) {
        if (String(e).includes('strict mode')) throw e;
        ok = false;
        got = String(e);
      }
      if (ok !== negate) return;
      if (Date.now() > end)
        throw new Error(
          `expect(${target.toString()}).${negate ? 'not.' : ''}${name} failed\n  got: ${JSON.stringify(got)}`
        );
      await sleep(100);
    }
  };
  /**
   * Get the locator that the matcher checks.
   *
   * @returns The target, as a locator.
   * @throws Error if the target is a page.
   */
  const loc = (): PhoneLocator => {
    if (target instanceof PhoneLocator) return target;
    throw new Error(
      `expect(${target.toString()}): this matcher is for a locator`
    );
  };
  /**
   * Get the page that the matcher checks.
   *
   * @returns The target, as a page.
   * @throws Error if the target is a locator.
   */
  const page = (): PhonePage => {
    if (target instanceof PhonePage) return target;
    throw new Error(`expect(${target.toString()}): this matcher is for a page`);
  };
  /**
   * Read the one element that the locator finds.
   *
   * @returns The state of the element, or undefined if there is no element.
   * @throws Error if more than one element matches (strict mode).
   */
  const one = async (): Promise<Seen | undefined> => {
    const r = await loc().read();
    if (r.length > 1)
      throw new Error(
        `strict mode: ${r.length} elements match ${loc().toString()}`
      );
    return r[0];
  };
  return {
    get not(): object {
      return phoneExpect(target, !negate);
    },
    toBeVisible: (o?: Timeout) =>
      retry(
        'toBeVisible',
        async () => {
          const e = await one();
          return [!!e?.visible, e];
        },
        o
      ),
    toBeHidden: (o?: Timeout) =>
      retry(
        'toBeHidden',
        async () => {
          const e = await one();
          return [!e || !e.visible, e];
        },
        o
      ),
    toBeAttached: (o?: Timeout) =>
      retry('toBeAttached', async () => [(await loc().count()) > 0, null], o),
    toHaveCount: (n: number, o?: Timeout) =>
      retry(
        'toHaveCount',
        async () => {
          const c = await loc().count();
          return [c === n, c];
        },
        o
      ),
    toContainText: (t: string | RegExp | Array<string | RegExp>, o?: Timeout) =>
      retry(
        'toContainText',
        async () => {
          if (Array.isArray(t)) {
            const r = await loc().read();
            return [
              t.every(x => r.some(e => textHas(e.text, x, false))),
              r.map(e => e.text),
            ];
          }
          const e = await one();
          return [!!e && textHas(e.text, t, false), e?.text];
        },
        o
      ),
    toHaveText: (t: string | RegExp | Array<string | RegExp>, o?: Timeout) =>
      retry(
        'toHaveText',
        async () => {
          if (Array.isArray(t)) {
            const r = await loc().read();
            return [
              r.length === t.length &&
                t.every((x, i) => textHas(r[i].text, x, true)),
              r.map(e => e.text),
            ];
          }
          const e = await one();
          return [!!e && textHas(e.text, t, true), e?.text];
        },
        o
      ),
    toHaveValue: (v: string | RegExp, o?: Timeout) =>
      retry(
        'toHaveValue',
        async () => {
          const e = await one();
          return [
            !!e &&
              (v instanceof RegExp ? v.test(String(e.value)) : e.value === v),
            e?.value,
          ];
        },
        o
      ),
    toHaveAttribute: (n: string, v?: string | RegExp, o?: Timeout) =>
      retry(
        'toHaveAttribute',
        async () => {
          const e = await one();
          const a = e?.attrs?.[n];
          return [
            a !== undefined &&
              (v === undefined || (v instanceof RegExp ? v.test(a) : a === v)),
            a,
          ];
        },
        o
      ),
    toHaveClass: (v: string | RegExp, o?: Timeout) =>
      retry(
        'toHaveClass',
        async () => {
          const e = await one();
          return [
            !!e && (v instanceof RegExp ? v.test(e.cls) : e.cls === v),
            e?.cls,
          ];
        },
        o
      ),
    toBeChecked: (o?: Timeout & {checked?: boolean}) =>
      retry(
        'toBeChecked',
        async () => {
          const e = await one();
          return [!!e && e.checked === (o?.checked ?? true), e?.checked];
        },
        o
      ),
    toBeEnabled: (o?: Timeout) =>
      retry(
        'toBeEnabled',
        async () => {
          const e = await one();
          return [!!e?.enabled, e?.enabled];
        },
        o
      ),
    toBeDisabled: (o?: Timeout) =>
      retry(
        'toBeDisabled',
        async () => {
          const e = await one();
          return [!!e && !e.enabled, e?.enabled];
        },
        o
      ),
    toBeEditable: (o?: Timeout) =>
      retry(
        'toBeEditable',
        async () => {
          const e = await one();
          return [!!e?.editable, e?.editable];
        },
        o
      ),
    toBeFocused: (o?: Timeout) =>
      retry(
        'toBeFocused',
        async () => {
          const e = await one();
          return [!!e?.focused, e?.focused];
        },
        o
      ),
    toBeEmpty: (o?: Timeout) =>
      retry(
        'toBeEmpty',
        async () => {
          const e = await one();
          return [!!e && (e.value ?? e.text) === '', e];
        },
        o
      ),
    toHaveCSS: (n: string, v: string | RegExp, o?: Timeout) =>
      retry(
        'toHaveCSS',
        async () => {
          const c = await loc().css(n);
          if (c.length > 1)
            throw new Error(
              `strict mode: ${c.length} elements match ${loc().toString()}`
            );
          return [
            c.length === 1 && (v instanceof RegExp ? v.test(c[0]) : c[0] === v),
            c[0],
          ];
        },
        o
      ),
    toHaveURL: (u: string | RegExp, o?: Timeout) =>
      retry(
        'toHaveURL',
        async () => {
          const h = await page().url();
          return [
            u instanceof RegExp ? u.test(h) : h === new URL(u, BASE).href,
            h,
          ];
        },
        o
      ),
    toHaveTitle: (t: string | RegExp, o?: Timeout) =>
      retry(
        'toHaveTitle',
        async () => {
          const h = await page().title();
          return [t instanceof RegExp ? t.test(h) : h === t, h];
        },
        o
      ),
  };
}
/**
 * Tell if a value is one of the phone's locators or pages.
 *
 * @param x - The value.
 * @returns True if it is a PhoneLocator or a PhonePage.
 */
function isPhone(x: unknown): x is PhoneLocator | PhonePage {
  return x instanceof PhoneLocator || x instanceof PhonePage;
}
type ExpectMessage = Parameters<typeof realExpect>[1];

/**
 * Give the matchers for a locator or a page of the phone, or Playwright's
 * matchers for all other values.
 *
 * @param x - What the test checks.
 * @param m - Playwright's message or options.
 * @returns The matchers.
 */
function anyExpect(x: unknown, m?: ExpectMessage) {
  return isPhone(x) ? phoneExpect(x) : realExpect(x, m);
}

/**
 * Give the matchers for `expect.soft`.
 *
 * For the phone, the matchers are the same as for `expect`. For all other
 * values, they are the soft matchers of Playwright.
 *
 * @param x - What the test checks.
 * @param m - Playwright's message or options.
 * @returns The matchers.
 */
function softExpect(x: unknown, m?: ExpectMessage) {
  return isPhone(x) ? phoneExpect(x) : realExpect.soft(x, m);
}

export const expect = new Proxy(anyExpect, {
  get: (t, p) => (p === 'soft' ? softExpect : Reflect.get(realExpect, p)),
});
