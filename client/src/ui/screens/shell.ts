// The app after the sign-in and the unlock. This file holds the frame (the top
// bar and the tabs on a phone, the sidebar on a laptop). It also holds the
// workspace switcher, the notices, and the screen for the path.
import {html, nothing, type TemplateResult} from 'lit';
import type {App, Workspace} from '../app.ts';
import {call, deviceWord, error} from '../util.ts';
import {differedLine, downloadLine, initial, wsName} from '../words.ts';
import {settings} from './settings.ts';
import {backupsPage, exportPage} from './backups.ts';
import {approveScanned, devices} from './devices.ts';
import {inviteSheet, member, members} from './members.ts';
import {join, waitingScreen} from './join.ts';
import {changes, workspaceStatus} from './status.ts';
import {lockSettings} from './lock.ts';
import {notifications} from './notifications.ts';
import {account, books, mainCurrencySheet, startAdding} from './books.ts';
import {addList, isEarner, may, mayAdd} from './entries.ts';
import {compareScreen, draftScreen, draftsScreen, planNext} from './drafts.ts';
import {projectionScreen, whatIfScreen} from './projection.ts';
import {asking, budget, headPage, question, shownBudget} from './budget.ts';
import {log} from './log.ts';
import {analytics, overUnder, trend, trends, wideView} from './analytics.ts';
import {pivot, tagList, tagPage} from './pivot.ts';
import {sqlConsole} from './sqlpage.ts';
import {reconcile} from './reconcile.ts';
import {history} from './history.ts';
import {repeating, rulePage} from './repeat.ts';
import {NAME_MAX} from '../../content.ts';
import {openPalette, paletteKey} from '../palette.ts';
import * as readers from '../../check.ts';

type Screen = {
  title: string;
  key?: string;
  render: (app: App) => TemplateResult;
};

// The main screens, by path, with the number key that opens each screen.
// Only a household has the Members screen.
const MAIN: Array<[path: string, screen: Screen]> = [
  ['/', {title: 'Log', key: '1', render: log}],
  ['/budget', {title: 'Budget', key: '2', render: budget}],
  ['/analytics', {title: 'Analytics', key: '3', render: analytics}],
  ['/books', {title: 'Books', key: '4', render: books}],
  ['/members', {title: 'Members', key: '5', render: members}],
];
/**
 * Find the main screens for this workspace.
 *
 * @param app - The app.
 * @returns The main screens. Members is in the list only for a household.
 */
const mainFor = (app: App) =>
  MAIN.filter(
    ([path]) => path !== '/members' || app.workspace?.kind === 'household'
  );

// The screens of the app after the sign-in, by path.
const ROUTES: Array<[RegExp, Screen]> = [
  ...MAIN.map(([path, s]): [RegExp, Screen] => [new RegExp(`^${path}$`), s]),
  [/^\/books\/[0-9a-f]{32}$/, {title: 'Books', render: account}],
  [/^\/analytics\/wide$/, {title: 'Wide view', render: wideView}],
  [/^\/analytics\/over$/, {title: 'Over and under', render: overUnder}],
  [/^\/analytics\/trends$/, {title: 'Trends', render: trends}],
  [/^\/analytics\/trends\/[0-9a-f]{32}$/, {title: 'Trends', render: trend}],
  [/^\/analytics\/pivot$/, {title: 'Pivot', render: pivot}],
  [/^\/analytics\/tags$/, {title: 'Tags', render: tagList}],
  [/^\/analytics\/sql$/, {title: 'SQL console', render: sqlConsole}],
  [/^\/analytics\/tags\/[^/]+$/, {title: 'Tag', render: tagPage}],
  [/^\/budget\/drafts$/, {title: 'Drafts', render: draftsScreen}],
  [/^\/budget\/drafts\/[0-9a-f]{32}$/, {title: 'Draft', render: draftScreen}],
  [
    /^\/budget\/drafts\/[0-9a-f]{32}\/compare$/,
    {title: 'Compare', render: compareScreen},
  ],
  [
    /^\/budget\/drafts\/[0-9a-f]{32}\/projection$/,
    {title: 'Projection', render: projectionScreen},
  ],
  [/^\/budget\/projection$/, {title: 'Projection', render: projectionScreen}],
  [/^\/budget\/whatif$/, {title: 'What-if', render: whatIfScreen}],
  [/^\/budget\/[0-9a-f]{32}$/, {title: 'Budget', render: headPage}],
  [
    /^\/books\/[0-9a-f]{32}\/reconcile$/,
    {title: 'Reconcile', render: reconcile},
  ],
  [/^\/members\/[0-9a-f]{32}$/, {title: 'Members', render: member}],
  [
    /^\/history\/(spend|refund|transfer|income|emi|head|group|account|debt|settle|rule)\/[0-9a-f]{32}$/,
    {title: 'History', render: history},
  ],
  [/^\/repeating$/, {title: 'Repeating', render: repeating}],
  [/^\/repeating\/[0-9a-f]{32}$/, {title: 'Repeating', render: rulePage}],
  [/^\/notifications$/, {title: 'Notifications', render: notifications}],
  [/^\/settings$/, {title: 'Settings', render: settings}],
  [/^\/settings\/devices$/, {title: 'Signed-in devices', render: devices}],
  [/^\/settings\/lock$/, {title: 'App lock', render: lockSettings}],
  [/^\/settings\/export$/, {title: 'Export', render: exportPage}],
  [/^\/settings\/backups$/, {title: 'Backups', render: backupsPage}],
  [/^\/pair$/, {title: 'Approve a new device', render: approveScanned}],
  [
    /^\/join\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/,
    {title: 'Join a household', render: join},
  ],
  [
    /^\/waiting\/[0-9a-f]{32}$/,
    {title: 'Waiting for approval', render: waitingScreen},
  ],
  [/^\/workspace$/, {title: 'Workspace', render: workspaceStatus}],
  [/^\/changes$/, {title: 'Changes that did not count', render: changes}],
];

/**
 * Do the action of a key on the keyboard (design.md, Keyboard).
 *
 * ⌘K or Ctrl+K opens the palette, also in a field, but not over a sheet (6a).
 * The number keys change the screen. I invites a person on Members. N opens
 * Add on Log, Books and Budget. P plans the next month on Budget (11b). /
 * searches the Log. These keys do nothing while the user types or while a
 * sheet is open.
 *
 * @param app - The app.
 * @param e - The keyboard event.
 * @throws Malformed if the target of the event is not an element.
 */
export function onKey(app: App, e: KeyboardEvent): void {
  if (
    (e.metaKey || e.ctrlKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === 'k' &&
    app.status === 'ready' &&
    !app.locked &&
    !app.sheet &&
    !asking(app)
  ) {
    e.preventDefault(); // ⌘K works in fields too, but not over a sheet (6a).
    openPalette(app);
    return;
  }
  if (
    app.status !== 'ready' ||
    app.sheet ||
    asking(app) ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    readers
      .elementOf(e.target, Element)
      .closest('input, textarea, select, [contenteditable]')
  )
    return;
  const main = mainFor(app).find(([, s]) => s.key === e.key);
  if (main) app.go(main[0]);
  else if (
    e.key.toLowerCase() === 'i' &&
    app.path === '/members' &&
    isEarner(app)
  )
    inviteSheet(app);
  else if (
    e.key.toLowerCase() === 'n' &&
    ['/', '/books', '/budget'].includes(app.path) &&
    mayAdd(app)
  )
    addList(app, () => startAdding(app));
  else if (
    e.key.toLowerCase() === 'p' &&
    app.path === '/budget' &&
    may(app, 'draft')
  ) {
    const b = shownBudget(app);
    if (b) planNext(app, b); // Plan the next month (11b).
  } else if (e.key === '/' && app.path === '/') {
    e.preventDefault();
    document.querySelector<HTMLInputElement>('#log-search')?.focus();
  }
}

const TABS: Array<[path: string, label: string, icon: string]> = [
  ['/', 'Log', 'tab-log'],
  ['/budget', 'Budget', 'tab-budget'],
  ['/analytics', 'Analytics', 'tab-analytics'],
  ['/books', 'Books', 'tab-books'],
  ['/settings', 'More', 'tab-more'],
];

/**
 * Show the frame of the app, with the screen for the path.
 *
 * @param app - The app.
 * @returns The frame with the screen.
 */
export function shell(app: App): TemplateResult {
  const screen = ROUTES.find(([re]) => re.test(app.path))?.[1] ?? notFound;
  document.title = screen.title ? `${screen.title} · tallybound` : 'tallybound';
  const status = !app.online
    ? 'Offline'
    : app.checking
      ? 'Checking for changes'
      : 'Synced';
  /**
   * Tell if a link goes to the open page.
   *
   * A link to Settings, Books, Budget or Analytics also agrees with the pages
   * under it.
   *
   * @param path - The path of the link.
   * @returns "page" if the link goes to the open page, or `undefined` if not.
   */
  const isCurrent = (path: string) =>
    app.path === path ||
    (['/settings', '/books', '/budget', '/analytics'].includes(path) &&
      app.path.startsWith(`${path}/`))
      ? 'page'
      : undefined;
  // The question of a target holds an earner in this workspace. Only the
  // switcher, Lock and Sign out stay (build.md, Targets' choices).
  const asked = app.workspace?.status === 'ok' ? question(app) : null;
  return html`<div class="shell">
    <aside class="side" aria-label="Screens">
      ${switcher(app, true)}
      ${
        asked
          ? html`<span class="grow"></span>`
          : html`<button class="nav find" @click=${() => openPalette(app)}><ib-icon name="search"></ib-icon>Search… <kbd>${paletteKey()}</kbd></button>
      ${mainFor(app).map(([path, s]) => html`<a class="nav" href=${path} aria-current=${isCurrent(path) ?? nothing}>${s.title} <kbd>${s.key}</kbd></a>`)}
      <span class="grow"></span>
      <a class="nav" href="/notifications" aria-current=${isCurrent('/notifications') ?? nothing}>Notifications${app.unread ? html` <span class="count" aria-label="${app.unread} unread">${app.unread}</span>` : nothing}</a>
      <a class="nav" href="/settings" aria-current=${isCurrent('/settings') ?? nothing}>Settings</a>`
      }
      <span class="status-line"><ib-icon name="lock"></ib-icon>End-to-end encrypted. ${status}</span>
    </aside>
    <div>
      <header class="topbar">${switcher(app, false)}<span class="end">
        ${asked ? nothing : html`<button class="badge" aria-label="Search" @click=${() => openPalette(app)}><ib-icon name="search"></ib-icon></button>`}
        <a class="badge bell" href="/notifications" aria-label=${app.unread ? `Notifications, ${app.unread} unread` : 'Notifications'}><ib-icon name="bell"></ib-icon>${app.unread ? html`<i></i>` : nothing}</a>
        ${app.online && !app.checking ? html`<span class="badge" title="End-to-end encrypted"><ib-icon name="lock"></ib-icon></span>` : html`<span class="dim">${status}</span>`}</span></header>
      <main class="content" aria-busy=${app.busy || app.waiting > 0 ? 'true' : 'false'}><div class="inner">${asked ?? html`${notices(app)}${screen.render(app)}`}</div></main>
      ${asked ? nothing : html`<nav class="tabs" aria-label="Screens">${TABS.map(([path, label, icon]) => html`<a href=${path} aria-current=${isCurrent(path) ?? nothing}><ib-icon name=${icon}></ib-icon>${label}</a>`)}</nav>`}
    </div>
  </div>`;
}

const notFound: Screen = {
  title: '',
  /**
   * Show the page for a path that the app does not have.
   *
   * @returns The page.
   */
  render: () =>
    html`<h1 class="title">Nothing here</h1><p class="lede">There is no such page. <a class="link" href="/">Go to the log</a></p>`,
};

/**
 * Show the button that opens the list of workspaces.
 *
 * @param app - The app.
 * @param laptop - True for the sidebar on a laptop. It also shows the kind of
 *   the workspace.
 * @returns The button.
 */
function switcher(app: App, laptop: boolean): TemplateResult {
  const w = app.workspace;
  const name = wsName(w);
  return html`<button class="wsbtn" aria-haspopup="dialog" @click=${() => app.openSheet(() => workspacesSheet(app))}>
    <span class="avatar">${initial(name)}</span>
    ${laptop ? html`<span>${name}<small>${w?.kind === 'household' ? 'A household' : 'Just you'}</small></span>` : name}
    <ib-icon name="down"></ib-icon></button>`;
}

/**
 * Make the line of a workspace in the list.
 *
 * If the workspace has a problem, the line tells its state. If not, the line
 * tells whose workspace it is.
 *
 * @param w - The workspace.
 * @returns The line.
 */
const meta = (w: Workspace): TemplateResult => {
  if (w.status === 'unverifiable')
    return html`<span class="meta bad">Cannot verify. Syncing stopped</span>`;
  if (w.status === 'update_app')
    return html`<span class="meta next">Needs a newer tallybound. Reload to update</span>`;
  if (w.status === 'gone')
    return html`<span class="meta">Not on the server any more. This device keeps your copy</span>`;
  return html`<span class="meta">${w.kind === 'personal' ? 'Just you' : 'A household'}</span>`;
};

/**
 * Show the sheet with all the workspaces, in all states, and the requests to
 * join.
 *
 * @param app - The app.
 * @returns The sheet.
 */
export function workspacesSheet(app: App): TemplateResult {
  /**
   * Select a workspace, and go to it.
   *
   * A workspace that is not "ok" opens its status page.
   *
   * @param w - The workspace.
   */
  const pick = (w: Workspace) => {
    app.choose(w.id);
    app.closeSheet();
    app.go(w.status === 'ok' ? '/' : '/workspace');
  };
  /**
   * Open the waiting screen of a request to join.
   *
   * @param j - The request.
   */
  const open = (j: App['joining'][number]) => {
    app.closeSheet();
    app.go(`/waiting/${j.workspaceId}`);
  };
  return html`<h2 class="title small">Workspaces</h2>
    <div class="stack">
      ${app.workspaces.map(
        w => html`<button class="ws ${w.id === app.current ? 'current' : ''} ${w.status === 'gone' ? 'gone' : ''}" @click=${() => pick(w)}>
        <span class="avatar">${initial(wsName(w))}</span><span><span class="what">${wsName(w)}</span>${meta(w)}</span>${w.id === app.current ? html`<ib-icon name="tick"></ib-icon>` : html`<span></span>`}</button>`
      )}
      ${app.joining.map(
        j => html`<button class="ws asked" @click=${() => open(j)}><span class="avatar">?</span><span><span class="what">A household</span>
        <span class="meta">${j.cancelled ? 'Invite canceled' : 'Asked to join. Waiting for approval'}</span></span><span></span></button>`
      )}
    </div>
    <div class="actions"><button class="pill quiet wide" @click=${() => newHousehold(app)}><ib-icon name="plus"></ib-icon>New household</button></div>`;
}

/**
 * Remove a request to join, and then get the data of the app again.
 *
 * @param app - The app.
 * @param workspaceId - The ID of the workspace of the request.
 */
export async function dismissJoin(
  app: App,
  workspaceId: string
): Promise<void> {
  await call('forgetJoin', workspaceId);
  await app.refresh();
}

/**
 * Open the sheet that makes a new household.
 *
 * @param app - The app.
 */
function newHousehold(app: App): void {
  app.openSheet(() => {
    /**
     * Check the name, make the household, and then go to it.
     *
     * @param e - The submit event.
     * @throws Malformed if the target of the event is not a form, or if the
     *   form does not have text for the name.
     */
    const submit = (e: SubmitEvent) => {
      e.preventDefault();
      const name = readers
        .str(
          new FormData(readers.elementOf(e.target, HTMLFormElement)).get(
            'name'
          ),
          'name'
        )
        .trim();
      void app.run(async () => {
        if (!name) throw new Error('Give the household a name');
        if (Array.from(name).length > NAME_MAX)
          throw new Error(`Keep the name to ${NAME_MAX} characters`);
        const id = await call('createHousehold', name);
        await app.refresh();
        app.choose(id);
        app.go('/');
        // The sheet asks for the main currency of the new household. The main
        // currency of the personal workspace fills it in first.
        mainCurrencySheet(app);
      });
    };
    return html`<h2 class="title small">New household</h2>
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>Name</span><input name="name" required autofocus></label></div>
        <p class="help">Only its members' devices can read the name. You can invite people after you make it.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Make household</button></div>
      </form>`;
  });
}

/**
 * Show the notice for a new version.
 *
 * The app checks the version against the published releases before Reload
 * (README, "Checking the app's updates").
 *
 * @param app - The app.
 * @returns The notice.
 */
function updateNotice(app: App): TemplateResult {
  const c = app.updateCheck;
  const reload = html`<button class="link" @click=${() => app.updateReady!.postMessage('update', [])}>Reload</button>`;
  if (c?.state === 'not-release') {
    return html`<div class="notice"><i></i><p>This update is not a published tallybound release. Possibly, a person changed it on the server.</p>
      <button class="link" @click=${() => app.updateReady!.postMessage('update', [])}>Use it anyway</button><button class="link" @click=${() => {
        app.updateHidden = true;
        app.requestUpdate();
      }}>Not now</button></div>`;
  }
  if (!c)
    return html`<div class="notice info"><i></i><p>A new version of tallybound is ready. Checking it…</p></div>`;
  const line =
    c.state === 'release'
      ? `tallybound ${c.version} is ready, a published release.`
      : c.state === 'unchecked'
        ? 'A new version of tallybound is ready. tallybound could not check it against the published releases.'
        : 'A new version of tallybound is ready.';
  return html`<div class="notice info"><i></i><p>${line}</p>${reload}</div>`;
}

/**
 * Show the small notices at the top of a screen.
 *
 * The screen shows one or two notices at a time, the newest first.
 *
 * @param app - The app.
 * @returns The notices, or `nothing` if there are no notices.
 */
function notices(app: App): TemplateResult | typeof nothing {
  const out: TemplateResult[] = [];
  const w = app.workspace;
  if (app.updateReady && !app.updateHidden) out.push(updateNotice(app));
  if (!app.online)
    out.push(
      html`<div class="notice info"><i></i><p>Offline. What you see is saved on this ${deviceWord()}.</p></div>`
    );
  if (w?.snapshotNotice)
    out.push(
      html`<div class="notice"><i></i><p>${differedLine(wsName(w), w.snapshotNotice, deviceWord())}</p><a class="link" href="/settings/backups">Backups</a><button class="link" @click=${() => call('dismissSnapshotNotice', w.id)}>Dismiss</button></div>`
    );
  if (w?.download)
    out.push(
      html`<div class="notice info"><i></i><p>${downloadLine(wsName(w), w.download)}</p></div>`
    );
  if (w?.syncFailure && app.online)
    out.push(
      html`<div class="notice info"><i></i><p>Could not sync ${wsName(w)}. tallybound tries again in a minute.</p><button class="link" @click=${() => call('syncAll').catch(() => {})}>Try now</button></div>`
    );
  if (w?.serverProblems)
    out.push(
      html`<div class="notice"><i></i><p>The server stored ${w.serverProblems === 1 ? 'a change' : `${w.serverProblems} changes`} to ${wsName(w)} that ${w.serverProblems === 1 ? 'is' : 'are'} not correct.</p><a class="link" href="/workspace">Details</a></div>`
    );
  if (app.attention)
    out.push(
      html`<div class="notice"><i></i><p>${app.attention === 1 ? 'One of your changes was not allowed any more.' : `${app.attention} of your changes were not allowed any more.`}</p><a class="link" href="/changes">Review</a></div>`
    );
  if (w?.status === 'update_app')
    out.push(
      html`<div class="notice info"><i></i><p>${wsName(w)} must have a newer version of tallybound to continue to sync.</p><button class="link" @click=${() => location.reload()}>Reload</button></div>`
    );
  return out.length ? html`${out.slice(0, 2)}` : nothing;
}
