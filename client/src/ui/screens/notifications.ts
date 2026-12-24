// Notifications: what needs you, or happened to your account, households and devices, on this device for 90 days.
// Each row opens where it's about, with its household chosen. Activity (spends and budgets) is in the Log, not here.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, deviceWord, loadOnce, screenState} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import {dayLabel, deviceIcon, initial, noteRow, wsName} from '../words.ts';
import {approveByCode} from './devices.ts';

/** A notification, as the engine gives it. */
type Note = Result<'notifications'>[number];
/** The screen's state: the notifications, once loaded. */
type NotesState = {loaded?: number; rows?: Note[]};
const state = screenState<NotesState>(() => ({}));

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
  const open = async () => {
    if (!n.read) void call('markRead', n.id);
    const own = r.personal
      ? app.workspaces.find(x => x.kind === 'personal')
      : null;
    if (own ?? w) app.choose((own ?? w)!.id);
    app.go(r.path);
    // Approve, already open, only while that device still waits: otherwise the list shows how things are now.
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
