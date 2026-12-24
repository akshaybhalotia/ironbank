// Safari on a USB iPhone as a Playwright context, page and locators, over Web Inspector (ios_webkit_debug_proxy).
// Only what the app's browser tests use. Elements are found and acted on in the page by inject.js.
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect as realExpect} from '@playwright/test';
import * as readers from '../../src/check.ts';

const INJECT = readFileSync(new URL('./inject.js', import.meta.url), 'utf8');
export const BASE = process.env.IRONBANK_DEVICE_URL ?? '';
const INSPECTOR = process.env.IWDP ?? 'http://localhost:9222';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Text = {s: string} | {re: string; flags: string};
const text = (t: string | RegExp): Text =>
  t instanceof RegExp ? {re: t.source, flags: t.flags} : {s: t};
type Step = Record<string, unknown>;
type Message = Record<string, unknown>;
// What inject.js reads of one element, for the matchers.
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
 * Read a field of a value that may not be an object.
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

// One Safari tab, over Web Inspector.
class Tab {
  sock!: WebSocket;
  target: string | null = null;
  private n = 0;
  private waiting = new Map<number, (x: Message) => void>();
  listeners: Array<(method: string, params: Message) => void> = [];
  readonly page: number;
  constructor(page: number) {
    this.page = page;
  }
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
  // A synchronous expression's value; the page library is installed first if a load cleared it.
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
  // An async expression's value: Safari's Runtime.evaluate doesn't await, so it's kept on window and read back.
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
  close(): void {
    try {
      this.sock.close();
    } catch {}
  }
}

async function tabs(): Promise<Array<{n: number; url: string}>> {
  const json: unknown = await (await fetch(`${INSPECTOR}/json`)).json();
  return readers.listOf(json, readers.rec, 'tabs').map((t, i) => ({
    n: Number(String(t.webSocketDebuggerUrl).split('/').pop()) || i + 1,
    url: String(t.url),
  }));
}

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

const proxy = async (path: string, body: object): Promise<unknown> => {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  const answer: unknown = await r.json().catch(() => ({}));
  return answer;
};

export class PhoneLocator {
  readonly page: PhonePage;
  readonly chain: Step[];
  constructor(page: PhonePage, chain: Step[]) {
    this.page = page;
    this.chain = chain;
  }
  private with(s: Step) {
    return new PhoneLocator(this.page, [...this.chain, s]);
  }
  locator(
    sel: string | PhoneLocator,
    o: {hasText?: string | RegExp; has?: PhoneLocator} = {}
  ) {
    const l =
      typeof sel === 'string'
        ? this.with({k: 'css', css: sel})
        : new PhoneLocator(this.page, [...this.chain, ...sel.chain]);
    return o.hasText || o.has ? l.filter(o) : l;
  }
  getByRole(
    role: string,
    o: {
      name?: string | RegExp;
      exact?: boolean;
      level?: number;
      checked?: boolean;
      includeHidden?: boolean;
    } = {}
  ) {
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
  getByLabel(t: string | RegExp, o: {exact?: boolean} = {}) {
    return this.with({k: 'label', text: text(t), exact: !!o.exact});
  }
  getByText(t: string | RegExp, o: {exact?: boolean} = {}) {
    return this.with({k: 'text', text: text(t), exact: !!o.exact});
  }
  getByPlaceholder(t: string | RegExp, o: {exact?: boolean} = {}) {
    return this.with({k: 'placeholder', text: text(t), exact: !!o.exact});
  }
  first() {
    return this.with({k: 'nth', i: 0});
  }
  last() {
    return this.with({k: 'nth', i: -1});
  }
  nth(i: number) {
    return this.with({k: 'nth', i});
  }
  filter(o: {
    hasText?: string | RegExp;
    hasNotText?: string | RegExp;
    has?: PhoneLocator;
    hasNot?: PhoneLocator;
    visible?: boolean;
  }) {
    return this.with({
      k: 'filter',
      hasText: o.hasText === undefined ? undefined : text(o.hasText),
      hasNotText: o.hasNotText === undefined ? undefined : text(o.hasNotText),
      has: o.has?.chain,
      hasNot: o.hasNot?.chain,
      visible: o.visible,
    });
  }
  toString() {
    return `phone locator ${JSON.stringify(this.chain)}`;
  }

  // Retries until the element is actionable, as Playwright does.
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
  click(o: {timeout?: number} = {}) {
    return this.act('click', null, o.timeout);
  }
  tap(o: {timeout?: number} = {}) {
    return this.act('click', null, o.timeout);
  }
  check(o: {timeout?: number} = {}) {
    return this.act('check', null, o.timeout);
  }
  uncheck(o: {timeout?: number} = {}) {
    return this.act('uncheck', null, o.timeout);
  }
  setChecked(v: boolean) {
    return v ? this.check() : this.uncheck();
  }
  fill(v: string, o: {timeout?: number} = {}) {
    return this.act('fill', v, o.timeout);
  }
  clear() {
    return this.act('fill', '');
  }
  press(k: string) {
    return this.act('press', k);
  }
  async type(t: string) {
    await this.act('focus');
    await this.page.tab.value(`window.pwShim.type(${JSON.stringify(t)})`);
  }
  pressSequentially(t: string) {
    return this.type(t);
  }
  focus() {
    return this.act('focus');
  }
  selectOption(v: unknown) {
    return this.act('select', v);
  }
  inputValue() {
    return this.act('value');
  }
  textContent() {
    return this.act('text');
  }
  getAttribute(n: string) {
    return this.act('attr', n);
  }
  boundingBox() {
    return this.act('box');
  }
  dispatchEvent(type: string, init: object = {}) {
    return this.act('dispatch', {type, init});
  }
  async setInputFiles(
    f:
      | {name: string; mimeType: string; buffer: Uint8Array}
      | Array<{name: string; mimeType: string; buffer: Uint8Array}>
  ) {
    return this.act(
      'files',
      (Array.isArray(f) ? f : [f]).map(x => ({
        name: x.name,
        mimeType: x.mimeType,
        b64: Buffer.from(x.buffer).toString('base64'),
      }))
    );
  }
  async count(): Promise<number> {
    return readers.num(
      await this.page.tab.value(
        `window.pwShim.count(${JSON.stringify(this.chain)})`
      ),
      'count'
    );
  }
  async read(): Promise<Seen[]> {
    return readers.listOf(
      await this.page.tab.value(
        `window.pwShim.read(${JSON.stringify(this.chain)})`
      ),
      readSeen,
      'elements'
    );
  }
  async isVisible() {
    const r = await this.read();
    return r.length > 0 && r[0].visible;
  }
  async isHidden() {
    return !(await this.isVisible());
  }
  async isChecked() {
    return (await this.read())[0]?.checked ?? false;
  }
  async allTextContents() {
    return (await this.read()).map(r => r.text);
  }
  async allInnerTexts() {
    return (await this.read()).map(r => r.inner);
  }
  async innerText() {
    return this.act('inner');
  }
  async isEnabled() {
    return (await this.read())[0]?.enabled ?? false;
  }
  async all() {
    return Array.from({length: await this.count()}, (slot, i) => this.nth(i));
  }
  async css(prop: string): Promise<string[]> {
    return readers.listOf(
      await this.page.tab.value(
        `window.pwShim.css(${JSON.stringify(this.chain)}, ${JSON.stringify(prop)})`
      ),
      readers.str,
      'styles'
    );
  }
  async scrollIntoViewIfNeeded() {
    await this.act('focus');
  }
  async waitFor(
    o: {
      state?: 'visible' | 'hidden' | 'attached' | 'detached';
      timeout?: number;
    } = {}
  ) {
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

class Download {
  private d: {name: string; url: string; b64: string};
  constructor(d: {name: string; url: string; b64: string}) {
    this.d = d;
  }
  suggestedFilename() {
    return this.d.name;
  }
  url() {
    return this.d.url;
  }
  async path() {
    const p = join(
      mkdtempSync(join(tmpdir(), 'dl-')),
      this.d.name || 'download'
    );
    writeFileSync(p, Buffer.from(this.d.b64, 'base64'));
    return p;
  }
}

export class PhonePage {
  readonly keyboard = {
    press: (k: string) =>
      this.tab.value(`window.pwShim.press(${JSON.stringify(k)})`),
    type: (t: string) =>
      this.tab.value(`window.pwShim.type(${JSON.stringify(t)})`),
  };
  private events = new Map<string, Array<(x: unknown) => void>>();
  readonly ctx: PhoneContext;
  readonly tab: Tab;
  constructor(ctx: PhoneContext, tab: Tab) {
    this.ctx = ctx;
    this.tab = tab;
    tab.listeners.push((method, p) => {
      if (method === 'Console.messageAdded') {
        const m = readers.rec(p.message, 'message');
        const msg = {
          text: () => asText(m.text ?? ''),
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
  on(event: string, f: (x: unknown) => void) {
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
  context() {
    return this.ctx;
  }
  addInitScript(f: string | (() => void)) {
    return this.ctx.addInitScript(f);
  }
  // Only setFixedTime: the page's Date stands still at that time from its next load, as Playwright's does.
  clock = {
    setFixedTime: (t: Date | number | string) =>
      this.ctx
        .addInitScript(`(() => { const T = ${new Date(t).getTime()}, D = Date;
      globalThis.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(T); } static now() { return T; } }; })()`),
  };
  locator(sel: string, o?: {hasText?: string | RegExp; has?: PhoneLocator}) {
    return new PhoneLocator(this, []).locator(sel, o);
  }
  getByRole(role: string, o?: Parameters<PhoneLocator['getByRole']>[1]) {
    return new PhoneLocator(this, []).getByRole(role, o);
  }
  getByLabel(t: string | RegExp, o?: {exact?: boolean}) {
    return new PhoneLocator(this, []).getByLabel(t, o);
  }
  getByText(t: string | RegExp, o?: {exact?: boolean}) {
    return new PhoneLocator(this, []).getByText(t, o);
  }
  getByPlaceholder(t: string | RegExp, o?: {exact?: boolean}) {
    return new PhoneLocator(this, []).getByPlaceholder(t, o);
  }
  async url(): Promise<string> {
    return readers.str(await this.tab.value('location.href'), 'location.href');
  }
  async title(): Promise<string> {
    return readers.str(await this.tab.value('document.title'), 'title');
  }
  /**
   * Name the page, for messages.
   *
   * @returns "phone page".
   */
  toString() {
    return 'phone page';
  }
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
  async goto(url: string) {
    const full = new URL(url, BASE).href;
    await this.ctx.boot(this.tab);
    await this.tab.send('Page.navigate', {url: full});
    await this.loaded();
    const res = await fetch(full).catch(() => null);
    return (
      res && {
        status: () => res.status,
        headers: () => Object.fromEntries(res.headers.entries()),
        ok: () => res.ok,
      }
    );
  }
  async reload() {
    await this.ctx.boot(this.tab);
    await this.tab.send('Page.reload');
    await this.loaded();
  }
  evaluate(f: string | ((a: never) => unknown), arg?: unknown) {
    return this.tab.awaitValue(
      typeof f === 'string'
        ? f
        : `(${f.toString()})(${JSON.stringify(arg ?? null)})`
    );
  }
  async waitForFunction(
    f: string | ((a: never) => unknown),
    arg?: unknown,
    o: {timeout?: number} = {}
  ) {
    const end = Date.now() + (o.timeout ?? 30_000);
    for (;;) {
      if (await this.evaluate(f, arg).catch(() => false)) return;
      if (Date.now() > end) throw new Error('waitForFunction: timed out');
      await sleep(100);
    }
  }
  async waitForEvent(event: string, o: {timeout?: number} = {}) {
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
  async setViewportSize(s: {width: number; height: number}) {
    const w = readers.num(await this.tab.value('innerWidth'), 'innerWidth');
    if (Math.abs(w - s.width) > 40)
      console.log(
        `  (the phone's viewport is ${w} px wide, not ${s.width}: it can't be resized)`
      );
  }
  async close() {
    if (this.ctx.first !== this)
      await this.tab.value('window.close()').catch(() => {});
    this.tab.close();
  }
}

export class PhoneContext {
  readonly pages: PhonePage[] = [];
  first: PhonePage | null = null;
  private init: string[] = [];
  readonly isPhone = true;
  // Before each test: an empty profile, as a new persistent context has.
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
    // The app answers: no page Safari kept from an older build still holds its lock (Safari frees a stopped worker's late).
    await tab.send('Page.navigate', {url: `${BASE}/`});
    for (let i = 0; ; i++) {
      await sleep(500);
      const st = await tab
        .awaitValue(
          `typeof ironbank === "undefined" ? null : Promise.race([ironbank.call("status"), new Promise((r) => setTimeout(() => r(null), 1000))])`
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
  async boot(tab: Tab) {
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
  async newPage(): Promise<PhonePage> {
    if (this.pages.length === 0) {
      this.pages.push(this.first!);
      return this.first!;
    }
    // Another tab of the same profile: opened from the first, as a person would.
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
  async addInitScript(f: string | (() => void)) {
    this.init.push(typeof f === 'string' ? f : `(${f.toString()})()`);
  }
  async setOffline(on: boolean) {
    await proxy('/__offline', {phone: on});
  }
  async route(
    pattern: RegExp,
    handler: (route: {continue: () => Promise<void>}) => Promise<void>
  ) {
    // Only holding a request back, as the app's tests do: the proxy parks matching requests until released.
    await proxy('/__route', {re: pattern.source, flags: pattern.flags});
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
  async close() {
    for (const p of this.pages.slice(1)) await p.close();
    this.first?.tab.close();
  }
}

// expect for the phone's locators and pages; anything else goes to Playwright's.
const LIMIT = 10_000;

/**
 * Tell if an element's text matches what a matcher wants.
 *
 * @param s - The element's text, its spaces already collapsed.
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

function phoneExpect(target: PhoneLocator | PhonePage, negate = false) {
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
 * Expect, for a phone's locator or page, or Playwright's for anything else.
 *
 * @param x - What the test checks.
 * @param m - Playwright's message or options.
 * @returns The matchers.
 */
function anyExpect(x: unknown, m?: ExpectMessage) {
  return isPhone(x) ? phoneExpect(x) : realExpect(x, m);
}

/**
 * expect.soft: the phone's matchers are the same, Playwright's are its soft ones.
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
