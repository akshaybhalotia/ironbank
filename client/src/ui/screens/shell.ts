// Signed in and unlocked: the frame (top bar and tabs on a phone, sidebar on a laptop), the workspace switcher,
// notices, and the screen for the path.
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

// The main screens, by path, with the number key that opens each. Members is only a household's.
const MAIN: Array<[path: string, screen: Screen]> = [
  ['/', {title: 'Log', key: '1', render: log}],
  ['/budget', {title: 'Budget', key: '2', render: budget}],
  ['/analytics', {title: 'Analytics', key: '3', render: analytics}],
  ['/books', {title: 'Books', key: '4', render: books}],
  ['/members', {title: 'Members', key: '5', render: members}],
];
const mainFor = (app: App) =>
  MAIN.filter(
    ([path]) => path !== '/members' || app.workspace?.kind === 'household'
  );

// The screens of the signed-in app, by path.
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
    {title: 'Waiting to be let in', render: waitingScreen},
  ],
  [/^\/workspace$/, {title: 'Workspace', render: workspaceStatus}],
  [/^\/changes$/, {title: "Changes that didn't count", render: changes}],
];

// Number keys switch screens, I invites someone on Members, N opens Add on Log and Books, and / searches the Log
// (design.md, Keyboard).
// Not while typing or in a sheet.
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
    e.preventDefault(); // ⌘K, in fields too; not over a sheet (6a)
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
    if (b) planNext(app, b); // Plan next month (11b)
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

export function shell(app: App): TemplateResult {
  const screen = ROUTES.find(([re]) => re.test(app.path))?.[1] ?? notFound;
  document.title = screen.title ? `${screen.title} · ironbank` : 'ironbank';
  const status = !app.online
    ? 'Offline'
    : app.checking
      ? 'Checking for changes'
      : 'Synced';
  const isCurrent = (path: string) =>
    app.path === path ||
    (['/settings', '/books', '/budget', '/analytics'].includes(path) &&
      app.path.startsWith(`${path}/`))
      ? 'page'
      : undefined;
  // A target's question holds an earner in this workspace: only the switcher, Lock and Sign out stay (build.md, Targets' choices).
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
  render: () =>
    html`<h1 class="title">Nothing here</h1><p class="lede">This page doesn't exist. <a class="link" href="/">Go to the log</a></p>`,
};

function switcher(app: App, laptop: boolean): TemplateResult {
  const w = app.workspace;
  const name = wsName(w);
  return html`<button class="wsbtn" aria-haspopup="dialog" @click=${() => app.openSheet(() => workspacesSheet(app))}>
    <span class="avatar">${initial(name)}</span>
    ${laptop ? html`<span>${name}<small>${w?.kind === 'household' ? 'A household' : 'Just you'}</small></span>` : name}
    <ib-icon name="down"></ib-icon></button>`;
}

/**
 * A workspace's line in the list: its state when something's off, or whose it is.
 *
 * @param w - The workspace.
 * @returns The line.
 */
const meta = (w: Workspace): TemplateResult => {
  if (w.status === 'unverifiable')
    return html`<span class="meta bad">Can't verify. Syncing stopped</span>`;
  if (w.status === 'update_app')
    return html`<span class="meta next">Needs a newer ironbank. Reload to update</span>`;
  if (w.status === 'gone')
    return html`<span class="meta">Not on the server any more. Your copy is kept</span>`;
  return html`<span class="meta">${w.kind === 'personal' ? 'Just you' : 'A household'}</span>`;
};

// Every workspace, in whatever state it's in, and requests to join.
export function workspacesSheet(app: App): TemplateResult {
  const pick = (w: Workspace) => {
    app.choose(w.id);
    app.closeSheet();
    app.go(w.status === 'ok' ? '/' : '/workspace');
  };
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
        <span class="meta">${j.cancelled ? 'Invite cancelled' : 'Asked to join. Waiting to be let in'}</span></span><span></span></button>`
      )}
    </div>
    <div class="actions"><button class="pill quiet wide" @click=${() => newHousehold(app)}><ib-icon name="plus"></ib-icon>New household</button></div>`;
}

export async function dismissJoin(
  app: App,
  workspaceId: string
): Promise<void> {
  await call('forgetJoin', workspaceId);
  await app.refresh();
}

function newHousehold(app: App): void {
  app.openSheet(() => {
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
        mainCurrencySheet(app); // asked when it's made, pre-filled from the personal workspace's
      });
    };
    return html`<h2 class="title small">New household</h2>
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>Name</span><input name="name" required autofocus></label></div>
        <p class="help">Only its members' devices can read the name. You can invite people once it's made.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Make household</button></div>
      </form>`;
  });
}

// A new version, checked against the published releases before Reload (README, "Checking the app's updates").
function updateNotice(app: App): TemplateResult {
  const c = app.updateCheck;
  const reload = html`<button class="link" @click=${() => app.updateReady!.postMessage('update', [])}>Reload</button>`;
  if (c?.state === 'not-release') {
    return html`<div class="notice"><i></i><p>This update isn't a published ironbank release. It may have been changed on the server.</p>
      <button class="link" @click=${() => app.updateReady!.postMessage('update', [])}>Use it anyway</button><button class="link" @click=${() => {
        app.updateHidden = true;
        app.requestUpdate();
      }}>Not now</button></div>`;
  }
  if (!c)
    return html`<div class="notice info"><i></i><p>A new version of ironbank is ready. Checking it…</p></div>`;
  const line =
    c.state === 'release'
      ? `ironbank ${c.version} is ready, a published release.`
      : c.state === 'unchecked'
        ? "A new version of ironbank is ready. Couldn't check it against the published releases."
        : 'A new version of ironbank is ready.';
  return html`<div class="notice info"><i></i><p>${line}</p>${reload}</div>`;
}

// Small notices at the top of a screen: one or two at a time, newest first.
function notices(app: App): TemplateResult | typeof nothing {
  const out: TemplateResult[] = [];
  const w = app.workspace;
  if (app.updateReady && !app.updateHidden) out.push(updateNotice(app));
  if (!app.online)
    out.push(
      html`<div class="notice info"><i></i><p>Offline. Showing what's saved on this ${deviceWord()}.</p></div>`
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
      html`<div class="notice info"><i></i><p>Couldn't sync ${wsName(w)}. Trying again in a minute.</p><button class="link" @click=${() => call('syncAll').catch(() => {})}>Try now</button></div>`
    );
  if (w?.serverProblems)
    out.push(
      html`<div class="notice"><i></i><p>The server stored ${w.serverProblems === 1 ? 'a change' : `${w.serverProblems} changes`} to ${wsName(w)} that ${w.serverProblems === 1 ? "doesn't" : "don't"} check out.</p><a class="link" href="/workspace">Details</a></div>`
    );
  if (app.attention)
    out.push(
      html`<div class="notice"><i></i><p>${app.attention === 1 ? "One of your changes wasn't allowed any more." : `${app.attention} of your changes weren't allowed any more.`}</p><a class="link" href="/changes">Review</a></div>`
    );
  if (w?.status === 'update_app')
    out.push(
      html`<div class="notice info"><i></i><p>${wsName(w)} needs a newer ironbank to keep syncing.</p><button class="link" @click=${() => location.reload()}>Reload</button></div>`
    );
  return out.length ? html`${out.slice(0, 2)}` : nothing;
}
