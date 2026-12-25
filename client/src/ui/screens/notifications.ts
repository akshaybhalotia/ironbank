// The Notifications screen. It shows the items that need the user, and the
// events of the account, the households and the devices of the user.
// The notifications are on this device for 90 days.
// Each row opens the screen of its item, with its household selected.
// Activity (spends and budgets) is in the Log, not on this screen.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, deviceWord, loadOnce, screenState} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import {dayLabel, deviceIcon, initial, noteRow, wsName} from '../words.ts';
import {approveByCode} from './devices.ts';

/** A notification, as the engine gives it. */
type Note = Result<'notifications'>[number];
/** The state of the screen: the notifications, after they load. */
type NotesState = {loaded?: number; rows?: Note[]};
const state = screenState<NotesState>(() => ({}));

/**
 * Show the Notifications screen, with the notifications by day.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function notifications(app: App): TemplateResult {
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void call('notifications').then(
        rows => {
          v.rows = rows;
          app.requestUpdate();
        },
        () => {}
      )
  );
  const rows = v.rows ?? [];
  const days = new Map<string, Note[]>();
  for (const n of rows)
    days.set(dayLabel(n.at), [...(days.get(dayLabel(n.at)) ?? []), n]);
  return html`<div class="head-row"><div><h1 class="title">Notifications</h1><p class="lede">On this ${deviceWord()}. Kept for 90 days</p></div>
      ${app.unread ? html`<button class="link" @click=${() => call('markRead')}>Mark all as read</button>` : nothing}</div>
    ${
      !v.rows
        ? nothing
        : rows.length
          ? [...days].map(
              ([label, list]) => html`<p class="day">${label}</p>
      <div class="list">${list.map(n => row(app, n))}</div>`
            )
          : html`<p class="dim">Nothing yet. When someone joins a household, a device waits for approval, or a change doesn't count, it shows here.</p>`
    }`;
}

/**
 * Show one notification as a button that opens its item.
 *
 * @param app - The app.
 * @param n - The notification.
 * @returns The row.
 */
function row(app: App, n: Note): TemplateResult {
  const w = app.workspaces.find(x => x.id === n.workspaceId);
  const r = noteRow(n, wsName(w));
  const time = new Date(n.at).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const face = n.kind.startsWith('device')
    ? html`<span class="face device"><ib-icon name=${deviceIcon(n.name ?? '')}></ib-icon></span>`
    : html`<span class="face">${initial(n.kind === 'joined' ? (n.who ?? '?') : wsName(w))}</span>`;
  /**
   * Open the item of the notification, and mark the notification as read.
   *
   * The function first selects the household of the notification. For a
   * personal notification, it selects the personal workspace.
   */
  const open = async () => {
    if (!n.read) void call('markRead', n.id);
    const own = r.personal
      ? app.workspaces.find(x => x.kind === 'personal')
      : null;
    if (own ?? w) app.choose((own ?? w)!.id);
    app.go(r.path);
    // Open Approve only while that device still waits. If not, the list shows
    // the current state of the devices.
    if (
      n.kind === 'device-waiting' &&
      (await call('devices').catch(() => [])).some(
        d => d.id === n.device && d.waiting_since
      )
    )
      approveByCode(app);
  };
  return html`<button class="item note ${n.read ? '' : 'unread'}" @click=${open}>${face}
    <span><span class="what">${n.read ? nothing : html`<span class="visually-hidden">Unread: </span>`}${r.what}</span>${(n.who && n.whoIsUsername) || (n.byName && n.byIsUsername) ? html`<span class="tag">Username</span>` : nothing}<span class="meta">${r.meta ? `${time}. ${r.meta}` : time}</span></span>
    <span class="go">${r.label}</span></button>`;
}
