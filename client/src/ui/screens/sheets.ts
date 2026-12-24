// Sheets more than one screen opens: "Confirm it's you" (D6) and signing out.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {
  call,
  deviceWord,
  error,
  screenState,
  sentence,
  showToggle,
} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import {passkeysWork, usePasskey} from '../passkey.ts';
import {forget} from '../push.ts';
import * as readers from '../../check.ts';

/** "Confirm it's you" while it's open: whether it's checking, what went wrong, and whether the password shows. */
type Reauth = {busy?: boolean; error?: string; show?: boolean};
const state = screenState<{reauth?: Reauth}>(() => ({}));

// Before a sensitive action: the password, then the action runs again. Asks again only after 5 minutes.
export function confirmItsYou(
  app: App,
  reason: string,
  then: () => unknown
): TemplateResult {
  const s = state(app);
  const v = (s.reauth ??= {});
  const confirm = async (check: () => Promise<unknown>) => {
    v.busy = true;
    v.error = '';
    app.requestUpdate();
    try {
      await check();
      s.reauth = undefined;
      app.closeSheet();
      await then();
    } catch (err) {
      v.error = sentence(err);
    } finally {
      v.busy = false;
      app.requestUpdate();
    }
  };
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const password = readers.str(
      new FormData(readers.elementOf(e.target, HTMLFormElement)).get(
        'password'
      ),
      'password'
    );
    void confirm(() => call('reauth', password));
  };
  const passkey = () =>
    confirm(async () =>
      call(
        'reauthWithPasskey',
        await usePasskey(await call('passkeyOptions', 'reauth'))
      )
    );
  return html`<h2 class="title small">Confirm it's you</h2>
    <p class="dim">${reason}</p>
    <form @submit=${submit} novalidate>
      <div class="group"><label class="field"><span>Password</span><span class="line"><input name="password" type=${v.show ? 'text' : 'password'} autocomplete="current-password" required autofocus>
        ${showToggle(v, app)}</span></label></div>
      ${error(v.error ?? '')}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${v.busy}>Confirm</button></div>
      ${passkeysWork() ? html`<p class="centre"><button type="button" class="link" ?disabled=${v.busy} @click=${passkey}>Use a passkey instead</button></p>` : nothing}
    </form>`;
}

// Signing out sends what's waiting first. If something can't be sent, it asks before erasing it.
export async function signOut(app: App): Promise<void> {
  app.view.signingOut = true;
  await app.run(async () => {
    const unsent = await call('signOut');
    if (unsent.length) app.openSheet(() => unsentSheet(app, unsent));
    else {
      await forget().catch(() => {});
      app.go('/', true);
    }
  });
}

function unsentSheet(app: App, unsent: Result<'signOut'>): TemplateResult {
  const names = new Map(
    app.workspaces.map(w => [
      w.id,
      w.name ?? (w.kind === 'personal' ? 'Personal' : 'a household'),
    ])
  );
  const where = [
    ...new Set(unsent.map(u => names.get(u.workspace_id) ?? 'a workspace')),
  ];
  const erase = () =>
    app.run(async () => {
      await call('signOut', true);
      await forget().catch(() => {});
      app.closeSheet();
      app.go('/', true);
    });
  return html`<h2 class="title small">${unsent.length === 1 ? "1 change hasn't synced" : `${unsent.length} changes haven't synced`}</h2>
    <p>${unsent.length === 1 ? "It's" : "They're"} only on this ${deviceWord()}, in ${where.join(' and ')}. Signing out now erases ${unsent.length === 1 ? 'it' : 'them'}.</p>
    <p class="dim">Go back online and ${unsent.length === 1 ? "it'll" : "they'll"} sync on ${unsent.length === 1 ? 'its' : 'their'} own. Then sign out.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill danger" @click=${erase}>Sign out and erase ${unsent.length === 1 ? 'it' : 'them'}</button><button class="pill" @click=${() => app.closeSheet()}>Stay signed in</button></div>
    ${nothing}`;
}
