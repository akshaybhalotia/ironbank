// <ib-app>: the whole app. It keeps what every screen needs (who's signed in, the workspaces, where we are), picks the
// screen for the engine's status and the path, and runs actions. Screens are functions in ./screens that return
// templates; they keep their own small state in `app.view`, which resets when the path changes.
import {LitElement, html, nothing, type TemplateResult} from 'lit';
import {ironbank, EngineError, type Result} from '../ironbank.ts';
import type {EngineEvent} from '../engine.ts';
import {call, saved, sentence} from './util.ts';
import {signedOut, keepLink, takeLink} from './screens/auth.ts';
import {locked} from './screens/unlock.ts';
import {onKey, shell} from './screens/shell.ts';
import {confirmItsYou} from './screens/sheets.ts';
import {applyAppearance, passwordSheet} from './screens/settings.ts';
import {lockedScreen, watchLock} from './screens/lock.ts';
import {keepRegistered} from './push.ts';
import type {Check} from '../appcheck.ts';
import {checkWorker} from './updates.ts';
import * as readers from '../check.ts';

/** A workspace, as the engine lists it. */
export type Workspace = Result<'listWorkspaces'>[number];

/**
 * What the open path keeps: a new object each time the path changes. Screens keep their own state against it
 * (util.ts, screenState); this holds what more than one module reads.
 */
export type View = {signingOut?: boolean};

export class App extends LitElement {
  status = 'starting';
  setup: Partial<Result<'setup'>> = {};
  me: Result<'whoami'> | null = null;
  workspaces: Workspace[] = [];
  joining: Result<'waitingToJoin'> = [];
  current = saved.get('workspace') ?? '';
  online = true;
  checking = true; // "Checking for changes", until the first sync after opening
  path = location.pathname;
  view: View = {};
  error = '';
  busy = false;
  waiting = 0; // settings saves waiting for busy to clear
  sheet: (() => TemplateResult) | null = null;
  signedOutBecause: '' | 'expired' | 'revoked' = '';
  keysReplaced = false; // locked while open: another device replaced the account's keys
  attention = 0; // the user's changes that didn't count, for the "Review" notice
  unread = 0; // notifications not yet read on this device: the bell's dot and the sidebar's number
  locked = false; // the app lock (screens/lock.ts) covers everything until it's passed
  held: ((lock: boolean) => void) | null = null; // what a screen holds in memory, let go on leaving or locking (the SQL console's copy)
  updateReady: ServiceWorker | null = null; // a new version, waiting for Reload
  updateCheck: Check | null = null; // whether it's a published release; null while checking
  updateHidden = false; // "Not now" on an update that isn't a release
  private askedPassword = false;
  private retry = 0; // a sync that failed is tried again a minute later
  private refreshing: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private reload = false;
  generation = 0; // counts refreshes: a screen that loaded its own data loads it again after each one
  refreshes = 0; // every refresh, whichever workspace it was for: for what a screen reads from other workspaces

  createRenderRoot() {
    return this; // light DOM, so app.css applies
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener('popstate', () => this.arrive(location.pathname));
    addEventListener('keydown', e => onKey(this, e));
    applyAppearance();
    watchLock(this);
    void this.serviceWorker();
    ironbank.on(e => this.onEvent(e));
    void this.start();
  }

  private async start(): Promise<void> {
    this.status = await call('status');
    if (this.status !== 'ready') await this.loadSetup();
    if (this.status === 'ready') await this.refresh();
    if (this.status === 'ready') void keepRegistered();
    this.requestUpdate();
    if (this.status === 'ready')
      void call('catchUp')
        .catch(() => {})
        .finally(() => {
          this.checking = false;
          this.requestUpdate();
          void this.askPassword();
        });
  }

  // Read only by the signed-out screens, so not fetched on every open. They wait for it.
  private setupAsked = false;
  private setupLoaded = false;
  private async loadSetup(): Promise<void> {
    if (this.setupAsked) return;
    this.setupAsked = true;
    this.setup = await call('setup').catch(() => ({}));
    if (typeof this.setup.console === 'boolean')
      saved.set('console', this.setup.console ? '1' : '0');
    this.setupLoaded = true;
    this.requestUpdate();
  }

  // Whether this install has the SQL console (IRONBANK_SQL_CONSOLE): asked once, and kept for when offline.
  get hasConsole(): boolean {
    void this.loadSetup();
    return typeof this.setup.console === 'boolean'
      ? this.setup.console
      : saved.get('console') === '1';
  }

  // Unlocked after a reset link: its password signs in but can't unlock data until it's set again.
  private async askPassword(): Promise<void> {
    if (this.askedPassword) return;
    this.askedPassword = true;
    if (await call('needsPassword').catch(() => false))
      passwordSheet(this, true);
  }

  private onEvent(e: EngineEvent): void {
    if (e.type === 'status') {
      const was = this.status;
      this.status = e.status;
      if (e.status === 'session_expired') this.signedOutBecause = 'expired';
      if (e.status === 'signed_out' && was !== 'signed_out')
        this.signedOutBecause = this.view.signingOut ? '' : 'revoked';
      this.keysReplaced = e.status === 'locked' && was === 'ready';
      if (e.status !== 'ready') this.letGo(true);
      // Signed in, up or unlocked: on to the link that brought them, or the log. Here, before anyone can tap.
      const fromAuth = [
        '/signup',
        '/signin',
        '/reset-signin',
        '/unlock/recovery',
      ].includes(this.path);
      const link = e.status === 'ready' ? takeLink() : null;
      if (e.status === 'ready' && (link || fromAuth))
        this.go(link ?? '/', true);
      else if (e.status === 'locked' && fromAuth) this.go('/', true);
      if (e.status === 'ready')
        void this.refresh().then(() => {
          this.checking = false;
          void this.askPassword();
        }); // signing in or up just synced
      else void this.loadSetup();
      if (e.status === 'ready') void keepRegistered();
      this.requestUpdate();
    } else if (e.type === 'online') {
      this.online = e.online;
      this.requestUpdate();
    } else if (this.status === 'ready') {
      void this.refresh(e.type !== 'workspace' || e.id === this.current); // another workspace's sync leaves this screen be
    }
  }

  // The service worker keeps the app's files on the device. A new version waits, and the notice's Reload moves every
  // tab onto it at once.
  private async serviceWorker(): Promise<void> {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker
      .register('/sw.js')
      .catch(() => null);
    if (!reg) return;
    const check = () => {
      if (
        reg.waiting &&
        navigator.serviceWorker.controller &&
        this.updateReady !== reg.waiting
      ) {
        const waiting = (this.updateReady = reg.waiting);
        this.updateCheck = null;
        this.updateHidden = false;
        this.requestUpdate();
        void checkWorker(waiting).then(c => {
          if (this.updateReady === waiting) this.updateCheck = c;
          this.requestUpdate();
        });
      }
    };
    // The first install is checked too, once it runs.
    if (!navigator.serviceWorker.controller)
      void navigator.serviceWorker.ready.then(
        r => r.active && checkWorker(r.active)
      );
    reg.addEventListener('updatefound', () =>
      reg.installing?.addEventListener('statechange', check)
    );
    navigator.serviceWorker.addEventListener('controllerchange', () =>
      location.reload()
    );
    navigator.serviceWorker.addEventListener('message', e => {
      const data: unknown = e.data;
      if (data === 'open-notifications') this.go('/notifications'); // an alert tapped
      else if (readers.isRec(data) && data.t === 'alert' && e.ports[0])
        void call('openAlert', readers.str(data.sealed, 'sealed'))
          .catch(() => null)
          .then(x => e.ports[0].postMessage(x ?? null)); // read for the worker (15a)
    });
    document.addEventListener(
      'visibilitychange',
      () => !document.hidden && reg.update().catch(() => {})
    );
    check();
  }

  // What every screen reads: who's signed in, the workspaces, and requests to join. A call during a refresh waits for
  // one more after it, which takes in whatever arrived meanwhile; `reload` has the open screen load its data again.
  refresh(reload = true): Promise<void> {
    this.reload ||= reload;
    if (this.refreshing)
      return (this.queued ??= this.refreshing
        .catch(() => {})
        .then(() => {
          this.queued = null;
          return this.refresh(false);
        }));
    this.refreshing = (async () => {
      let bump = this.reload;
      this.reload = false;
      try {
        let attention: Result<'attention'>;
        [
          this.me,
          this.workspaces,
          this.joining,
          this.online,
          attention,
          this.unread,
        ] = await Promise.all([
          call('whoami'),
          call('listWorkspaces'),
          call('waitingToJoin').catch(() => this.joining),
          call('isOnline'),
          call('attention'),
          call('unreadNotifications'),
        ]);
        this.attention = attention.length;
        if (this.workspaces.some(w => w.syncFailure) && !this.retry) {
          this.retry = window.setTimeout(() => {
            this.retry = 0;
            void call('syncAll').catch(() => {});
          }, 60_000);
        }
        if (!this.workspaces.some(w => w.id === this.current)) {
          this.choose(this.workspaces[0]?.id ?? '');
          bump = true;
        }
        if (bump) this.generation++;
        this.refreshes++;
      } finally {
        this.refreshing = null;
        this.requestUpdate();
      }
    })();
    return this.refreshing;
  }

  get workspace(): Workspace | undefined {
    return this.workspaces.find(w => w.id === this.current);
  }

  choose(id: string): void {
    this.current = id;
    saved.set('workspace', id || null);
    this.requestUpdate();
  }

  // --- moving around -----------------------------------------------------------------------------------------

  // `to` may carry a #fragment, as a join or pairing link does.
  go(to: string, replace = false): void {
    const url = new URL(to, location.href);
    if (url.href !== location.href)
      history[replace ? 'replaceState' : 'pushState'](null, '', url);
    this.arrive(url.pathname);
  }

  letGo(lock: boolean): void {
    const h = this.held;
    this.held = null;
    h?.(lock);
  }

  private arrive(path: string): void {
    if (path !== this.path) this.letGo(false);
    this.path = path;
    this.view = {};
    this.error = '';
    this.sheet = null;
    this.requestUpdate();
    scrollTo(0, 0);
  }

  // A link in the app: moves without reloading.
  link = (e: Event): void => {
    const a = readers.elementOf(e.target, Element).closest('a');
    if (
      !a ||
      a.origin !== location.origin ||
      a.target ||
      (e instanceof MouseEvent && (e.metaKey || e.ctrlKey))
    )
      return;
    e.preventDefault();
    this.go(a.pathname + a.search);
  };

  // --- actions -----------------------------------------------------------------------------------------------

  // Run an action for a screen: one at a time, its error shown on the screen, and "Confirm it's you" first when the
  // engine asks for it (D6). Returns whether it worked.
  async run(
    fn: () => Promise<unknown>,
    reason = 'This needs your password.'
  ): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.error = '';
    this.requestUpdate();
    try {
      await fn();
      return true;
    } catch (e) {
      if (e instanceof EngineError && e.code === 'reauth_required') {
        const covered = this.sheet; // a sheet the action came from comes back once it's confirmed
        this.openSheet(() =>
          confirmItsYou(this, reason, () => {
            if (covered) this.openSheet(covered);
            return this.run(fn, reason);
          })
        );
      } else {
        this.error = sentence(e);
      }
      return false;
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  openSheet(sheet: () => TemplateResult): void {
    this.sheet = sheet;
    this.error = '';
    this.requestUpdate();
  }

  closeSheet(): void {
    this.sheet = null;
    this.error = '';
    this.requestUpdate();
  }

  // --- drawing -------------------------------------------------------------------------------------------------

  render(): TemplateResult | typeof nothing {
    if (
      this.status === 'starting' ||
      (!this.setupLoaded &&
        (this.status === 'signed_out' || this.status === 'session_expired'))
    )
      return html`<div class="solo"><div class="solo-top"><span class="mark">ironbank</span></div></div>`; // while the engine starts
    const screen =
      this.status === 'signed_out' || this.status === 'session_expired'
        ? signedOut(this)
        : this.status === 'locked'
          ? locked(this)
          : this.locked
            ? lockedScreen(this)
            : shell(this);
    return html`<div @click=${this.link}>${screen}</div><dialog @close=${(e: Event) => this.sheet && !readers.elementOf(e.target, HTMLDialogElement).open && this.closeSheet()} @cancel=${() => this.closeSheet()}>${(!this.locked && this.sheet?.()) || nothing}</dialog>`;
  }

  updated(): void {
    const dialog = this.querySelector('dialog');
    if (!dialog) return;
    if (this.sheet && !this.locked && !dialog.open) dialog.showModal();
    if ((!this.sheet || this.locked) && dialog.open) dialog.close(); // locking closes it: nothing shows on top of the lock
  }
}

customElements.define('ib-app', App);
keepLink();
