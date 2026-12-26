// `<ib-app>` is the full app. It keeps the data that all the screens use:
// the user who is signed in, the workspaces, and the open path.
// It selects the screen for the status of the engine and for the path.
// It also runs the actions.
// The screens are functions in ./screens that return templates.
// Each screen keeps its own small state in `app.view`.
// `app.view` starts again when the path changes.
import {LitElement, html, nothing, type TemplateResult} from 'lit';
import {tallybound, EngineError, type Result} from '../tallybound.ts';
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
 * The data that the open path keeps.
 *
 * It is a new object each time the path changes. The screens keep their own
 * state with this object as the key (util.ts, `screenState`). This type holds
 * the data that more than one module reads.
 */
export type View = {signingOut?: boolean};

/** The `<ib-app>` element, which is the full app. */
export class App extends LitElement {
  status = 'starting';
  setup: Partial<Result<'setup'>> = {};
  me: Result<'whoami'> | null = null;
  workspaces: Workspace[] = [];
  joining: Result<'waitingToJoin'> = [];
  current = saved.get('workspace') ?? '';
  online = true;
  // True until the first sync after the app opens ("Checking for changes").
  checking = true;
  path = location.pathname;
  view: View = {};
  error = '';
  busy = false;
  // The number of settings saves that wait until `busy` is false.
  waiting = 0;
  sheet: (() => TemplateResult) | null = null;
  signedOutBecause: '' | 'expired' | 'revoked' = '';
  // True if the app locked while it was open, because a different device
  // replaced the keys of the account.
  keysReplaced = false;
  // The number of changes of the user that did not count.
  // The "Review" notice uses it.
  attention = 0;
  // The number of notifications that the user did not read on this device.
  // The bell shows a dot, and the sidebar shows the number.
  unread = 0;
  // True while the app lock (screens/lock.ts) covers all the app.
  // It stays until the user passes the lock.
  locked = false;
  // The data that a screen holds in memory (the copy of the SQL console).
  // The app tells the screen to remove it when the user goes to a different
  // screen or when the app locks.
  held: ((lock: boolean) => void) | null = null;
  // A new version, which waits for the Reload button.
  updateReady: ServiceWorker | null = null;
  // The result of the check, which tells if the new version is a published
  // release. It is `null` while the check runs.
  updateCheck: Check | null = null;
  // True after the user selects "Not now" on an update that is not a release.
  updateHidden = false;
  private askedPassword = false;
  // The timer for a sync that failed. The app tries it again one minute later.
  private retry = 0;
  private refreshing: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private reload = false;
  // The count of refreshes. After each refresh, a screen that loaded its own
  // data loads it again.
  generation = 0;
  // The count of all refreshes, for all workspaces. A screen uses it for the
  // data that it reads from other workspaces.
  refreshes = 0;

  /**
   * Show the element in the light DOM, so that app.css applies.
   *
   * @returns The element.
   */
  createRenderRoot(): this {
    return this; // The light DOM, so that app.css applies.
  }

  /** Start the app when the browser puts the element on the page. */
  connectedCallback(): void {
    super.connectedCallback();
    addEventListener('popstate', () => this.arrive(location.pathname));
    addEventListener('keydown', e => onKey(this, e));
    applyAppearance();
    watchLock(this);
    void this.serviceWorker();
    tallybound.on(e => this.onEvent(e));
    void this.start();
  }

  /**
   * Get the status of the engine, and load the data for the first screen.
   *
   * If the status is "ready", the app then gets the changes from the server.
   * After that, it asks for a new password if it is necessary.
   */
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

  // Only the signed-out screens read the setup. Thus the app does not get it
  // each time that it opens. These screens wait for it.
  private setupAsked = false;
  private setupLoaded = false;
  /**
   * Get the setup one time, and keep the setting of the console on this device.
   */
  private async loadSetup(): Promise<void> {
    if (this.setupAsked) return;
    this.setupAsked = true;
    this.setup = await call('setup').catch(() => ({}));
    if (typeof this.setup.console === 'boolean')
      saved.set('console', this.setup.console ? '1' : '0');
    this.setupLoaded = true;
    this.requestUpdate();
  }

  /**
   * Tell if this installation has the SQL console (`TALLYBOUND_SQL_CONSOLE`).
   *
   * The app asks one time, and keeps the answer for when it is offline.
   *
   * @returns True if the installation has the SQL console.
   */
  get hasConsole(): boolean {
    void this.loadSetup();
    return typeof this.setup.console === 'boolean'
      ? this.setup.console
      : saved.get('console') === '1';
  }

  /**
   * Ask one time for a new password, if the user unlocked after a reset link.
   *
   * The password of a reset link signs in. But it cannot unlock data until the
   * user sets the password again.
   */
  private async askPassword(): Promise<void> {
    if (this.askedPassword) return;
    this.askedPassword = true;
    if (await call('needsPassword').catch(() => false))
      passwordSheet(this, true);
  }

  /**
   * Change the app for an event from the engine.
   *
   * @param e - The event.
   */
  private onEvent(e: EngineEvent): void {
    if (e.type === 'status') {
      const was = this.status;
      this.status = e.status;
      if (e.status === 'session_expired') this.signedOutBecause = 'expired';
      if (e.status === 'signed_out' && was !== 'signed_out')
        this.signedOutBecause = this.view.signingOut ? '' : 'revoked';
      this.keysReplaced = e.status === 'locked' && was === 'ready';
      if (e.status !== 'ready') this.letGo(true);
      // After a sign-in, a sign-up or an unlock, go to the link that brought
      // the user, or to the Log. Do this here, before the user can tap.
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
        }); // A sign-in or a sign-up did a sync a short time before.
      else void this.loadSetup();
      if (e.status === 'ready') void keepRegistered();
      this.requestUpdate();
    } else if (e.type === 'online') {
      this.online = e.online;
      this.requestUpdate();
    } else if (this.status === 'ready') {
      // A sync of a different workspace does not load this screen again.
      void this.refresh(e.type !== 'workspace' || e.id === this.current);
    }
  }

  /**
   * Start the service worker, and monitor for a new version.
   *
   * The service worker keeps the files of the app on the device. A new version
   * waits. The Reload button of the notice moves all the tabs to it at the same
   * time.
   */
  private async serviceWorker(): Promise<void> {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker
      .register('/sw.js')
      .catch(() => null);
    if (!reg) return;
    /**
     * Show the notice for a new version that waits, and check if it is a
     * release.
     */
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
    // The app also checks the first installation, when it starts to run.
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
      // If the user tapped a notification, open the notifications.
      if (data === 'open-notifications') this.go('/notifications');
      else if (readers.isRec(data) && data.t === 'alert' && e.ports[0])
        void call('openAlert', readers.str(data.sealed, 'sealed'))
          .catch(() => null)
          // The app reads the sealed notification for the service worker (15a).
          .then(x => e.ports[0].postMessage(x ?? null));
    });
    document.addEventListener(
      'visibilitychange',
      () => !document.hidden && reg.update().catch(() => {})
    );
    check();
  }

  /**
   * Get again the data that all the screens read.
   *
   * This data is the user who is signed in, the workspaces, and the requests to
   * join. A call during a refresh waits for one more refresh after it. That
   * refresh gets all the data that came during the first refresh.
   *
   * @param reload - True if the open screen must load its data again.
   * @returns A promise that is complete after the refresh.
   */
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

  /**
   * Find the workspace that the app shows now.
   *
   * @returns The workspace, or `undefined` if the list does not have it.
   */
  get workspace(): Workspace | undefined {
    return this.workspaces.find(w => w.id === this.current);
  }

  /**
   * Select a workspace, and keep the selection on this device.
   *
   * @param id - The ID of the workspace, or "" for no workspace.
   */
  choose(id: string): void {
    this.current = id;
    saved.set('workspace', id || null);
    this.requestUpdate();
  }

  // --- Movement in the app -------------------------------------------------

  /**
   * Go to a path in the app.
   *
   * The path can have a #fragment, as a join link or a pairing link has.
   *
   * @param to - The path.
   * @param replace - True to replace the last item of the browser history.
   *   False to add an item.
   */
  go(to: string, replace = false): void {
    const url = new URL(to, location.href);
    if (url.href !== location.href)
      history[replace ? 'replaceState' : 'pushState'](null, '', url);
    this.arrive(url.pathname);
  }

  /**
   * Tell the screen to remove the data that it holds in memory.
   *
   * @param lock - True if the cause is a lock, false if the user goes to a
   *   different screen.
   */
  letGo(lock: boolean): void {
    const h = this.held;
    this.held = null;
    h?.(lock);
  }

  /**
   * Show the screen for a path, with a new view and no sheet or error.
   *
   * @param path - The path.
   */
  private arrive(path: string): void {
    if (path !== this.path) this.letGo(false);
    this.path = path;
    this.view = {};
    this.error = '';
    this.sheet = null;
    this.requestUpdate();
    scrollTo(0, 0);
  }

  /**
   * Go to the path of a link in the app without a reload of the page.
   *
   * @param e - The click event.
   * @throws Malformed if the target of the event is not an element.
   */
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

  // --- Actions ---------------------------------------------------------------

  /**
   * Run an action for a screen.
   *
   * The app runs only one action at a time. The screen shows the error of the
   * action. If the engine asks for it, "Confirm that it is you" comes first (D6).
   *
   * @param fn - The action.
   * @param reason - The text that gives the reason for the password.
   * @returns True if the action worked. False if it did not work, or if a
   *   different action runs.
   */
  async run(
    fn: () => Promise<unknown>,
    reason = 'Type your password to do this.'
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
        // The sheet that started the action opens again after the user
        // confirms.
        const covered = this.sheet;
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

  /**
   * Open a sheet, and clear the error.
   *
   * @param sheet - The function that shows the sheet.
   */
  openSheet(sheet: () => TemplateResult): void {
    this.sheet = sheet;
    this.error = '';
    this.requestUpdate();
  }

  /** Close the sheet, and clear the error. */
  closeSheet(): void {
    this.sheet = null;
    this.error = '';
    this.requestUpdate();
  }

  // --- The screen ------------------------------------------------------------

  /**
   * Show the screen for the status of the engine, and the open sheet.
   *
   * @returns The template of the app.
   */
  render(): TemplateResult | typeof nothing {
    if (
      this.status === 'starting' ||
      (!this.setupLoaded &&
        (this.status === 'signed_out' || this.status === 'session_expired'))
    )
      // Show this while the engine starts.
      return html`<div class="solo"><div class="solo-top"><span class="mark"><ib-logo name="mark"></ib-logo>tallybound</span></div></div>`;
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

  /** Open or close the dialog, so that it agrees with the sheet. */
  updated(): void {
    const dialog = this.querySelector('dialog');
    if (!dialog) return;
    if (this.sheet && !this.locked && !dialog.open) dialog.showModal();
    // The lock closes the dialog. Nothing shows on top of the lock.
    if ((!this.sheet || this.locked) && dialog.open) dialog.close();
  }
}

customElements.define('ib-app', App);
keepLink();
