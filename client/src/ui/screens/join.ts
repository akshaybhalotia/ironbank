// Joining a household by invite link (/join/<workspace>/<invite>#<secret>.<hash>), waiting to be let in, and an
// invite that was cancelled while waiting.
import {html, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, screenState, sentence} from '../util.ts';
import {EngineError, type Result} from '../../ironbank.ts';
import {dismissJoin} from './shell.ts';
import {signOut} from './sheets.ts';

const ABOUT: Record<string, string> = {
  earner: 'Earners do everything, including members, roles and income.',
  spender:
    'Spenders add, edit and delete spends, refunds, transfers and EMIs, and import them.',
  viewer: 'Viewers see everything and change nothing.',
};

/** Joining's state: the link, the invite once checked, and how checking and asking went. */
type JoinState = {
  link?: string;
  invite?: Result<'checkInvite'>;
  closed?: boolean;
  failed?: string;
  asked?: boolean;
};
const state = screenState<JoinState>(() => ({}));

export function join(app: App): TemplateResult {
  const v = state(app);
  if (!v.link) {
    const link = (v.link = location.href);
    history.replaceState(null, '', location.pathname); // the secret isn't left in the address bar
    // Closed: the device found it used or cancelled, or the server said so (used, or expired).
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
    return html`<h1 class="title">Can't check this invite</h1>${error(v.failed)}<a class="pill quiet wide" href="/">Back</a>`;
  if (!v.invite)
    return html`<h1 class="title">Join a household</h1><p class="wait" role="status"><i></i>Checking the invite</p>`;
  const i = v.invite;
  const link = v.link;
  const ask = () =>
    app.run(async () => {
      await call('requestJoin', link);
      v.asked = true;
      await app.refresh();
    });
  return html`<h1 class="title">Join a household</h1>
    <div class="panel">
      <p class="ok-line"><ib-icon name="tick"></ib-icon>Invite checked</p>
      <p>You're invited to join a household as ${i.roleName === 'Custom role' ? 'a member with a role of its own' : html`a <b>${i.role}</b>`}.</p>
      <p class="dim">${ABOUT[i.role] ?? 'Its earners chose what this role may do.'} Everyone in a household sees all of it.</p>
      <p class="dim">You'll see its name and members once you're in.</p>
    </div>
    ${error(app.error)}
    <button class="pill wide" ?disabled=${app.busy} @click=${ask}>Ask to join</button>
    <p class="note">Joining as ${app.me?.username}. <button class="link" @click=${() => signOut(app)}>Not you?</button></p>`;
}

function closed(app: App): TemplateResult {
  return html`<h1 class="title">This invite doesn't work any more</h1>
    <p>It was used, cancelled, or it ran out after 7 days. Ask whoever sent it for a new one.</p>
    <p class="dim">Invites are cancelled when someone leaves a household or is removed, in case they saw the link.</p>
    <a class="pill quiet wide" href="/">Back to ${app.workspace?.name ?? 'Personal'}</a>`;
}

// Also opened from the workspace list (/waiting/<workspace>).
export function waitingScreen(app: App): TemplateResult {
  const id = app.path.split('/')[2];
  const j = app.joining.find(x => x.workspaceId === id);
  return j
    ? waiting(app, id, j.cancelled)
    : html`<h1 class="title">Nothing waiting</h1><p class="lede">You're in, or the request was dismissed. <a class="link" href="/">Back</a></p>`;
}

function waiting(
  app: App,
  workspaceId: string | undefined,
  cancelled: boolean
): TemplateResult {
  const back = html`<a class="pill quiet" href="/">Back to ${app.workspace?.name ?? 'Personal'}</a>`;
  if (cancelled) {
    const dismiss = () =>
      app.run(async () => {
        await dismissJoin(app, workspaceId!);
        app.go('/');
      });
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">The invite was cancelled</h1>
      <p>Nobody let you in before the household cancelled the invite you used. Ask whoever sent it for a new one.</p>
      <button class="pill quiet" @click=${dismiss}>Dismiss</button></div>`;
  }
  return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Waiting to be let in</h1>
    <p>You asked to join a household. You'll be let in the next time one of its earners opens ironbank.</p>
    <p>You can close this. The household appears in your workspaces once you're in.</p>${back}</div>`;
}
