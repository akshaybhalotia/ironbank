// The screens to join a household with an invite link
// (/join/<workspace>/<invite>#<secret>.<hash>).
// - The screen that asks to join.
// - The screen that waits until the household lets the user in.
// - The screen for an invite that the household canceled during the wait.
import {html, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, screenState, sentence} from '../util.ts';
import {EngineError, type Result} from '../../tallybound.ts';
import {dismissJoin} from './shell.ts';
import {signOut} from './sheets.ts';

const ABOUT: Record<string, string> = {
  earner: 'Earners do everything, including members, roles and income.',
  spender:
    'Spenders add, edit and delete spends, refunds, transfers and EMIs, and import them.',
  viewer: 'Viewers see everything and change nothing.',
};

/**
 * The state of the join: the link, the invite after the check, and the results
 * of the check and of the ask.
 */
type JoinState = {
  link?: string;
  invite?: Result<'checkInvite'>;
  closed?: boolean;
  failed?: string;
  asked?: boolean;
};
const state = screenState<JoinState>(() => ({}));

/**
 * Show the screen that checks an invite link and asks to join the household.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function join(app: App): TemplateResult {
  const v = state(app);
  if (!v.link) {
    const link = (v.link = location.href);
    // The secret must not stay in the address bar.
    history.replaceState(null, '', location.pathname);
    // The invite is closed if the device found it used or canceled. It is also
    // closed if the server tells that it is used or expired.
    void call('checkInvite', link).then(
      invite => {
        v.invite = invite;
        app.requestUpdate();
      },
      (e: unknown) => {
        v.closed =
          e instanceof EngineError &&
          ['invite_unusable', 'invite_used', 'invite_expired'].includes(
            e.code ?? ''
          );
        v.failed = sentence(e);
        app.requestUpdate();
      }
    );
  }
  if (v.asked) return waiting(app, v.invite?.workspaceId, false);
  if (v.closed) return closed(app);
  if (v.failed)
    return html`<h1 class="title">Cannot check this invite</h1>${error(v.failed)}<a class="pill quiet wide" href="/">Back</a>`;
  if (!v.invite)
    return html`<h1 class="title">Join a household</h1><p class="wait" role="status"><i></i>Checking the invite</p>`;
  const i = v.invite;
  const link = v.link;
  /**
   * Ask to join the household, then show the wait screen.
   *
   * @returns True if the request worked, as `App.run` tells.
   */
  const ask = () =>
    app.run(async () => {
      await call('requestJoin', link);
      v.asked = true;
      await app.refresh();
    });
  return html`<h1 class="title">Join a household</h1>
    <div class="panel">
      <p class="ok-line"><ib-icon name="tick"></ib-icon>Invite checked</p>
      <p>This invite lets you join a household as ${i.roleName === 'Custom role' ? 'a member with a role of its own' : html`a <b>${i.role}</b>`}.</p>
      <p class="dim">${ABOUT[i.role] ?? 'Its earners chose what this role may do.'} Everyone in a household sees all of it.</p>
      <p class="dim">When you are a member, you can see its name and members.</p>
    </div>
    ${error(app.error)}
    <button class="pill wide" ?disabled=${app.busy} @click=${ask}>Ask to join</button>
    <p class="note">Joining as ${app.me?.username}. <button class="link" @click=${() => signOut(app)}>Not you?</button></p>`;
}

/**
 * Show the screen for an invite that does not work any more.
 *
 * @param app - The app.
 * @returns The screen.
 */
function closed(app: App): TemplateResult {
  return html`<h1 class="title">You cannot use this invite any more</h1>
    <p>It was used or canceled, or its 7 days ended. Ask the person who sent it for a new one.</p>
    <p class="dim">Tallybound cancels the invites when a person leaves a household or is removed, in case they saw the link.</p>
    <a class="pill quiet wide" href="/">Back to ${app.workspace?.name ?? 'Personal'}</a>`;
}

/**
 * Show the wait screen for the household in the path.
 *
 * The workspace list also opens this screen (/waiting/<workspace>).
 *
 * @param app - The app.
 * @returns The wait screen, or a screen that tells that nothing waits.
 */
export function waitingScreen(app: App): TemplateResult {
  const id = app.path.split('/')[2];
  const j = app.joining.find(x => x.workspaceId === id);
  return j
    ? waiting(app, id, j.cancelled)
    : html`<h1 class="title">Nothing waiting</h1><p class="lede">You are a member, or you dismissed the request. <a class="link" href="/">Back</a></p>`;
}

/**
 * Show the wait screen, or the screen for a canceled invite.
 *
 * @param app - The app.
 * @param workspaceId - The ID of the household, if the app knows it.
 * @param cancelled - True if the household canceled the invite.
 * @returns The screen.
 */
function waiting(
  app: App,
  workspaceId: string | undefined,
  cancelled: boolean
): TemplateResult {
  const back = html`<a class="pill quiet" href="/">Back to ${app.workspace?.name ?? 'Personal'}</a>`;
  if (cancelled) {
    /**
     * Dismiss the request to join, then go to the start screen.
     *
     * @returns True if this worked, as `App.run` tells.
     */
    const dismiss = () =>
      app.run(async () => {
        await dismissJoin(app, workspaceId!);
        app.go('/');
      });
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">The invite was canceled</h1>
      <p>Nobody let you in before the household canceled the invite that you used. Ask the person who sent it for a new one.</p>
      <button class="pill quiet" @click=${dismiss}>Dismiss</button></div>`;
  }
  return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Waiting for approval</h1>
    <p>You asked to join a household. Tallybound adds you the next time that one of its earners opens it.</p>
    <p>You can close this. When you are a member, the household shows in your workspaces.</p>${back}</div>`;
}
