// Safari on a USB iPhone as a Playwright context, page and locators, over Web Inspector (ios_webkit_debug_proxy).
// Only what the app's browser tests use. Elements are found and acted on in the page by inject.js.
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect as realExpect} from '@playwright/test';

const INJECT = readFileSync(new URL('./inject.js', import.meta.url), 'utf8');
export const BASE = process.env.IRONBANK_DEVICE_URL ?? '';
const INSPECTOR = process.env.IWDP ?? 'http://localhost:9222';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Text = {s: string} | {re: string; flags: string};
const text = (t: string | RegExp): Text =>
  t instanceof RegExp ? {re: t.source, flags: t.flags} : {s: t};
type Step = Record<string, unknown>;

// One Safari tab, over Web Inspector.
class Tab {
  sock!: WebSocket;
  target: string | null = null;
  private n = 0;
  private waiting = new Map<number, (x: any) => void>();
  listeners: ((method: string, params: any) => void)[] = [];
  readonly page: number;
  constructor(page: number) {
    this.page = page;
  }
  async open(): Promise<void> {
    this.sock = new WebSocket(
      `${INSPECTOR.replace(/^http/, 'ws')}/devtools/page/${this.page}`
    );
    this.sock.onmessage = e => {
      const m = JSON.parse(String(e.data));
      if (m.method === 'Target.targetCreated')
        this.target = m.params.targetInfo.targetId;
      if (m.method !== 'Target.dispatchMessageFromTarget') return;
      const x = JSON.parse(m.params.message);
      if (x.id) {
        this.waiting.get(x.id)?.(x);
        this.waiting.delete(x.id);
      } else for (const l of this.listeners) l(x.method, x.params);
    };
    await new Promise((r, no) => {
      this.sock.onopen = r;
      this.sock.onerror = no;
    });
    for (let i = 0; i < 30 && !this.target; i++) await sleep(100);
  }
  send(method: string, params: object = {}, ms = 30_000): Promise<any> {
    return new Promise((res, no) => {
      const i = ++this.n;
      const t = setTimeout(() => {
        this.waiting.delete(i);
        no(new Error(`${method}: no answer from the phone`));
      }, ms);
      this.waiting.set(i, x => {
        clearTimeout(t);
        x.error
          ? no(new Error(`${method}: ${x.error.message}`))
          : res(x.result);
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
  async value(expression: string, gesture = false): Promise<any> {
    for (let i = 0; i < 2; i++) {
      const r = await this.send('Runtime.evaluate', {
        expression: `window.__pw ? (${expression}) : "__no_pw__"`,
        returnByValue: true,
        emulateUserGesture: gesture,
      });
      if (r.wasThrown)
        throw new Error(
          `in the phone's page: ${r.result?.description ?? JSON.stringify(r.result)}`
        );
      if (r.result?.value !== '__no_pw__') return r.result?.value;
      await this.send('Runtime.evaluate', {expression: INJECT});
    }
    throw new Error("couldn't install the page library");
  }
  // An async expression's value: Safari's Runtime.evaluate doesn't await, so it's kept on window and read back.
  async awaitValue(expression: string, ms = 120_000): Promise<any> {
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
        const x = JSON.parse(r);
        if ('e' in x) throw new Error(x.e);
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

async function tabs(): Promise<{n: number; url: string}[]> {
  const list = await (await fetch(`${INSPECTOR}/json`)).json();
  return list.map((t: any, i: number) => ({
    n: Number(String(t.webSocketDebuggerUrl).split('/').pop()) || i + 1,
    url: t.url,
  }));
}

async function visibleTab(): Promise<Tab> {
  for (const t of await tabs()) {
    const tab = new Tab(t.n);
    try {
      await tab.open();
      if (
        (
          await tab.send(
            'Runtime.evaluate',
            {expression: 'document.visibilityState', returnByValue: true},
            3000
          )
        ).result?.value === 'visible'
      )
        return tab;
    } catch {}
    tab.close();
  }
  throw new Error(
    'no Safari tab on screen: unlock the iPhone, Auto-Lock off, Safari in front'
  );
}

const proxy = async (path: string, body: object) => {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json().catch(() => ({}));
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
  async act(action: string, arg?: unknown, timeout = 30_000): Promise<any> {
    const end = Date.now() + timeout;
    let last = '';
    for (;;) {
      const r = await this.page.tab.value(
        `window.__pw.act(${JSON.stringify(this.chain)}, ${JSON.stringify(action)}, ${JSON.stringify(arg ?? null)})`
      );
      if (r && 'ok' in r) {
        await sleep(30);
        return r.ok;
      }
      if (r?.error) throw new Error(`${action} on ${this}: ${r.error}`);
      last = r?.wait ?? '?';
      if (Date.now() > end)
        throw new Error(
          `${action} on ${this}: still ${last} after ${timeout / 1000} s`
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
    await this.page.tab.value(`window.__pw.type(${JSON.stringify(t)})`);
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
      | {name: string; mimeType: string; buffer: Uint8Array}[]
  ) {
    return this.act(
      'files',
      [].concat(f as never).map((x: any) => ({
        name: x.name,
        mimeType: x.mimeType,
        b64: Buffer.from(x.buffer).toString('base64'),
      }))
    );
  }
  count() {
    return this.page.tab.value(
      `window.__pw.count(${JSON.stringify(this.chain)})`
    ) as Promise<number>;
  }
  read(): Promise<any[]> {
    return this.page.tab.value(
      `window.__pw.read(${JSON.stringify(this.chain)})`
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
    return Array.from({length: await this.count()}, (_, i) => this.nth(i));
  }
  css(prop: string): Promise<string[]> {
    return this.page.tab.value(
      `window.__pw.css(${JSON.stringify(this.chain)}, ${JSON.stringify(prop)})`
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
        throw new Error(`waitFor ${state} on ${this}: timed out`);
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
      this.tab.value(`window.__pw.press(${JSON.stringify(k)})`),
    type: (t: string) =>
      this.tab.value(`window.__pw.type(${JSON.stringify(t)})`),
  };
  private events = new Map<string, ((x: any) => void)[]>();
  readonly ctx: PhoneContext;
  readonly tab: Tab;
  constructor(ctx: PhoneContext, tab: Tab) {
    this.ctx = ctx;
    this.tab = tab;
    tab.listeners.push((method, p) => {
      if (method === 'Console.messageAdded') {
        const m = p.message;
        const msg = {
          text: () => String(m.text ?? ''),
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
          f({status: () => r.status, url: () => r.url});
      }
    });
  }
  on(event: string, f: (x: any) => void) {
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
  getByRole(role: string, o?: any) {
    return new PhoneLocator(this, []).getByRole(role, o);
  }
  getByLabel(t: string | RegExp, o?: any) {
    return new PhoneLocator(this, []).getByLabel(t, o);
  }
  getByText(t: string | RegExp, o?: any) {
    return new PhoneLocator(this, []).getByText(t, o);
  }
  getByPlaceholder(t: string | RegExp, o?: any) {
    return new PhoneLocator(this, []).getByPlaceholder(t, o);
  }
  url(): Promise<string> & string {
    return this.tab.value('location.href') as any;
  }
  title() {
    return this.tab.value('document.title');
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
  evaluate(f: string | ((a: any) => unknown), arg?: unknown) {
    return this.tab.awaitValue(
      typeof f === 'string' ? f : `(${f})(${JSON.stringify(arg ?? null)})`
    );
  }
  async waitForFunction(
    f: string | ((a: any) => unknown),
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
        .value('window.__pw.takeDownload()')
        .catch(() => null);
      if (d?.error)
        throw new Error(`the download failed in the page: ${d.error}`);
      if (d) return new Download(d);
      if (Date.now() > end) throw new Error('no download');
      await sleep(100);
    }
  }
  async setViewportSize(s: {width: number; height: number}) {
    const w = await this.tab.value('innerWidth');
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
    this.init.push(typeof f === 'string' ? f : `(${f})()`);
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
        if (r?.id)
          void handler({
            continue: async () => {
              await proxy('/__route/continue', {id: r.id});
            },
          });
        else if (r?.cleared) return;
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
function phoneExpect(
  target: PhoneLocator | PhonePage,
  negate = false,
  soft = false
): any {
  const retry = async (
    name: string,
    check: () => Promise<[boolean, unknown]>,
    o: {timeout?: number} = {}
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
          `expect(${target}).${negate ? 'not.' : ''}${name} failed\n  got: ${JSON.stringify(got)}`
        );
      await sleep(100);
    }
  };
  const loc = target as PhoneLocator;
  const one = async () => {
    const r = await loc.read();
    if (r.length > 1)
      throw new Error(`strict mode: ${r.length} elements match ${loc}`);
    return r[0];
  };
  const has = (s: string, want: string | RegExp, whole: boolean) =>
    want instanceof RegExp
      ? want.test(s)
      : whole
        ? s === want.replace(/\s+/g, ' ').trim()
        : s.includes(want.replace(/\s+/g, ' ').trim());
  return {
    get not() {
      return phoneExpect(target, !negate, soft);
    },
    toBeVisible: (o?: any) =>
      retry(
        'toBeVisible',
        async () => {
          const e = await one();
          return [!!e?.visible, e];
        },
        o
      ),
    toBeHidden: (o?: any) =>
      retry(
        'toBeHidden',
        async () => {
          const e = await one();
          return [!e || !e.visible, e];
        },
        o
      ),
    toBeAttached: (o?: any) =>
      retry('toBeAttached', async () => [(await loc.count()) > 0, null], o),
    toHaveCount: (n: number, o?: any) =>
      retry(
        'toHaveCount',
        async () => {
          const c = await loc.count();
          return [c === n, c];
        },
        o
      ),
    toContainText: (t: string | RegExp | (string | RegExp)[], o?: any) =>
      retry(
        'toContainText',
        async () => {
          if (Array.isArray(t)) {
            const r = await loc.read();
            return [
              t.every(x => r.some(e => has(e.text, x, false))),
              r.map(e => e.text),
            ];
          }
          const e = await one();
          return [!!e && has(e.text, t, false), e?.text];
        },
        o
      ),
    toHaveText: (t: string | RegExp | (string | RegExp)[], o?: any) =>
      retry(
        'toHaveText',
        async () => {
          if (Array.isArray(t)) {
            const r = await loc.read();
            return [
              r.length === t.length &&
                t.every((x, i) => has(r[i].text, x, true)),
              r.map(e => e.text),
            ];
          }
          const e = await one();
          return [!!e && has(e.text, t, true), e?.text];
        },
        o
      ),
    toHaveValue: (v: string | RegExp, o?: any) =>
      retry(
        'toHaveValue',
        async () => {
          const e = await one();
          return [
            !!e && (v instanceof RegExp ? v.test(e.value) : e.value === v),
            e?.value,
          ];
        },
        o
      ),
    toHaveAttribute: (n: string, v?: string | RegExp, o?: any) =>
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
    toHaveClass: (v: string | RegExp, o?: any) =>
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
    toBeChecked: (o?: any) =>
      retry(
        'toBeChecked',
        async () => {
          const e = await one();
          return [!!e && e.checked === (o?.checked ?? true), e?.checked];
        },
        o
      ),
    toBeEnabled: (o?: any) =>
      retry(
        'toBeEnabled',
        async () => {
          const e = await one();
          return [!!e?.enabled, e?.enabled];
        },
        o
      ),
    toBeDisabled: (o?: any) =>
      retry(
        'toBeDisabled',
        async () => {
          const e = await one();
          return [!!e && !e.enabled, e?.enabled];
        },
        o
      ),
    toBeEditable: (o?: any) =>
      retry(
        'toBeEditable',
        async () => {
          const e = await one();
          return [!!e?.editable, e?.editable];
        },
        o
      ),
    toBeFocused: (o?: any) =>
      retry(
        'toBeFocused',
        async () => {
          const e = await one();
          return [!!e?.focused, e?.focused];
        },
        o
      ),
    toBeEmpty: (o?: any) =>
      retry(
        'toBeEmpty',
        async () => {
          const e = await one();
          return [!!e && (e.value ?? e.text) === '', e];
        },
        o
      ),
    toHaveCSS: (n: string, v: string | RegExp, o?: any) =>
      retry(
        'toHaveCSS',
        async () => {
          const c = await loc.css(n);
          if (c.length > 1)
            throw new Error(`strict mode: ${c.length} elements match ${loc}`);
          return [
            c.length === 1 && (v instanceof RegExp ? v.test(c[0]) : c[0] === v),
            c[0],
          ];
        },
        o
      ),
    toHaveURL: (u: string | RegExp, o?: any) =>
      retry(
        'toHaveURL',
        async () => {
          const h = await (target as PhonePage).url();
          return [
            u instanceof RegExp ? u.test(h) : h === new URL(u, BASE).href,
            h,
          ];
        },
        o
      ),
    toHaveTitle: (t: string | RegExp, o?: any) =>
      retry(
        'toHaveTitle',
        async () => {
          const h = await (target as PhonePage).title();
          return [t instanceof RegExp ? t.test(h) : h === t, h];
        },
        o
      ),
  };
}
const isPhone = (x: unknown) =>
  x instanceof PhoneLocator || x instanceof PhonePage;
export const expect: typeof realExpect = new Proxy(
  ((x: unknown, m?: any) =>
    isPhone(x) ? phoneExpect(x as PhoneLocator) : realExpect(x, m)) as any,
  {
    get: (t, p) =>
      p === 'soft'
        ? (x: unknown, m?: any) =>
            isPhone(x)
              ? phoneExpect(x as PhoneLocator, false, true)
              : realExpect.soft(x, m)
        : (realExpect as any)[p],
  }
);
