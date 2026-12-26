// The screens for problems.
// - A workspace that the app cannot verify, that must have a newer app, or that is
//   not on the server any more.
// - The problems of the server with a workspace that continues to sync.
// - The changes of the user that did not count.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {
  call,
  copyText,
  day,
  error,
  loadOnce,
  screenState,
  sentence,
} from '../util.ts';
import type {Result} from '../../tallybound.ts';
import {
  changeTitle,
  changeWhy,
  problemLine,
  snapshotLine,
  wsName,
} from '../words.ts';

/**
 * The state of the screens: the data that loaded, and if the user copied the
 * details.
 */
type StatusState = {
  loaded?: number;
  copied?: boolean;
  problems?: Result<'workspaceProblems'>;
  items?: Result<'attention'>;
};
const state = screenState<StatusState>(() => ({}));

/**
 * Show the status of the current workspace.
 *
 * The screen tells if the app cannot verify the workspace. It also tells if
 * the workspace must have a newer app, or if it is not on the server any more. If
 * not, the screen shows the problems of the server and the snapshots.
 *
 * @param app - The app.
 * @returns The screen, or an empty template if there is no current workspace.
 */
export function workspaceStatus(app: App): TemplateResult {
  const w = app.workspace;
  const v = state(app);
  if (!w) return html``;
  loadOnce(
    v,
    app,
    () =>
      void call('workspaceProblems', w.id).then(p => {
        v.problems = p;
        app.requestUpdate();
      })
  );
  const problems = (v.problems?.serverProblems ?? []).map(p =>
    problemLine(p.seq, p.verdict)
  );
  const name = wsName(w);
  // Other screens show only a notice, without these details (Q4).
  const snapshots = (v.problems?.snapshots ?? []).map(snapshotLine);
  const details = [
    w.reason ? sentence(w.reason) : '',
    ...problems,
    ...snapshots,
  ].filter(Boolean);
  /**
   * Copy the details, for the person who runs the server.
   *
   * @returns A promise that resolves after the copy.
   */
  const copy = () =>
    copyText(
      v,
      app,
      `Tallybound on ${location.host}, workspace ${w.id}:\n${details.join('\n')}`
    );
  /**
   * Verify the workspace again, then load the problems again.
   *
   * @returns True if the action worked, as `App.run` tells.
   */
  const check = () =>
    app.run(async () => {
      await call('reverify', w.id);
      await app.refresh();
      v.loaded = -1;
    });
  /**
   * Remove the workspace from this device, then go to the start screen.
   *
   * @returns True if the action worked, as `App.run` tells.
   */
  const forget = () =>
    app.run(async () => {
      await call('forgetWorkspace', w.id);
      await app.refresh();
      app.go('/');
    });
  const list = details.length
    ? html`<p class="day">What did not pass the check</p><div class="group">${details.map(d => html`<div class="kv"><span>${d}</span></div>`)}</div>`
    : nothing;
  const remove = html`<p class="centre stack"><button class="link danger" @click=${forget}>Remove ${name} from this device</button></p>`;
  if (w.status === 'unverifiable') {
    return html`<div class="panel"><span class="stamp warn corner">Cannot verify</span>
        <h1 class="title">Syncing ${name} stopped</h1>
        <p>The server sent changes to ${name} that are not correct. The data on this device is as it was before.</p></div>
      ${list}
      <p class="help">This can mean that a person tampered with the server, or restored it from an old backup. Tell the person who runs ${location.host}, and send them these details.</p>
      ${error(app.error)}
      <div class="actions"><button class="pill" ?disabled=${app.busy} @click=${check}>${app.busy ? 'Checking…' : 'Check again'}</button><button class="pill quiet" @click=${copy}>${v.copied ? 'Copied' : 'Copy details'}</button></div>
      ${remove}`;
  }
  if (w.status === 'update_app') {
    return html`<h1 class="title">${name} must have a newer tallybound</h1>
      <p class="lede">A change in it follows rules that this version of the app does not know. No data is lost. It syncs again after the app updates.</p>
      <button class="pill wide" @click=${() => location.reload()}>Reload to update</button>`;
  }
  if (w.status === 'gone') {
    return html`<h1 class="title">${name} is not on the server any more</h1>
      <p class="lede">You are no longer a member, or the server lost it. This device keeps your copy, and you can read it.</p>
      ${error(app.error)}${remove}`;
  }
  return html`<h1 class="title">${name}</h1>
    <p class="lede">${problems.length ? `It continues to sync. But the server kept ${problems.length === 1 ? 'a change' : 'changes'} that the rules do not allow, and all devices ignore ${problems.length === 1 ? 'it' : 'them'}.` : snapshots.length ? 'It continues to sync from the log.' : 'All the checks are correct.'}</p>
    ${list}
    ${
      problems.length
        ? html`<p class="help">This can mean that a person tampered with the server. Tell the person who runs ${location.host}, and send them these details.</p>
      <div class="actions"><button class="pill quiet" @click=${copy}>${v.copied ? 'Copied' : 'Copy details'}</button></div>`
        : nothing
    }`;
}

// --- Changes that did not count ("needs attention") --------------------------

/**
 * Show the changes of the user that did not count.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function changes(app: App): TemplateResult {
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void call('attention').then(a => {
        v.items = a;
        app.requestUpdate();
      })
  );
  const items = v.items ?? [];
  const names = new Map(app.workspaces.map(w => [w.id, wsName(w)]));
  /**
   * Dismiss one change, or all the changes.
   *
   * @param id - The ID of the change, or undefined for all the changes.
   * @returns True if the action worked, as `App.run` tells.
   */
  const dismiss = (id?: number) =>
    app.run(async () => {
      await call('dismissAttention', id);
      v.items = await call('attention');
      await app.refresh();
    });
  if (v.items && !items.length)
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Nothing to review</h1><p>Every change you made counted.</p><a class="pill quiet" href="/">Back</a></div>`;
  return html`<h1 class="title">Changes that did not count</h1>
    <p class="lede">When these got to the others, the rules did not allow them any more.</p>
    <div class="list stack">${items.map(
      a => html`<div class="item"><span class="face">${(names.get(a.workspace_id) ?? '?').charAt(0)}</span>
      <span><span class="what">${changeTitle(a, names.get(a.workspace_id) ?? 'a workspace')}</span>
        <span class="meta">${a.action === 'create' ? 'Added' : 'Made'} ${a.client_time ? day(a.client_time) : ''}. ${changeWhy(a.code)}</span></span>
      <button class="link" @click=${() => dismiss(a.id)}>Dismiss</button></div>`
    )}</div>
    ${error(app.error)}
    ${items.length ? html`<button class="pill quiet wide" ?disabled=${app.busy} @click=${() => dismiss()}>Dismiss all</button>` : nothing}`;
}
