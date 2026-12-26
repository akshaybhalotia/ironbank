// The members of a household. This file holds these screens and sheets:
// - The members and their roles, and the open invites.
// - The page of one member.
// - The sheets that invite, remove or leave, change the name of the user, and
//   make a role.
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
  ACTIONS,
  KINDS,
  PRESETS,
  describeRole,
  roleLabel,
  wsName,
} from '../words.ts';
import {INVITE_DAYS, NAME_MAX} from '../../content.ts';
import {isEarner, meHex} from './entries.ts';
import * as readers from '../../check.ts';

/** A member, as the engine lists them. */
type Member = Result<'members'>[number];
/**
 * The state of the screens: the members, the roles and the open invites, after
 * they load.
 */
type MembersState = {
  loaded?: number;
  members?: Member[];
  roles?: Result<'roles'>;
  invites?: Result<'openInvites'>;
};
const state = screenState<MembersState>(() => ({}));

/**
 * Read a text field of a form.
 *
 * @param form - The values of the form.
 * @param name - The name of the field.
 * @returns The text in the field.
 * @throws Malformed if the form does not have text for the name.
 */
const field = (form: FormData, name: string): string =>
  readers.str(form.get(name), name);

/**
 * Load the members, the roles and the open invites of the household.
 *
 * If the load fails, the error shows on the screen.
 *
 * @param app - The app.
 */
async function load(app: App): Promise<void> {
  const v = state(app);
  try {
    [v.members, v.roles, v.invites] = await Promise.all([
      call('members', app.current),
      call('roles', app.current),
      call('openInvites', app.current),
    ]);
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

/**
 * Show the Members screen.
 *
 * For a workspace that is not a household, the screen shows only a note.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function members(app: App): TemplateResult {
  const v = state(app);
  if (app.workspace?.kind !== 'household')
    return html`<h1 class="title">Members</h1><p class="lede">Personal is just you. Start a household from the workspace list to share one.</p>`;
  loadOnce(v, app, () => void load(app));
  const people = v.members ?? [];
  const roles = v.roles ?? [];
  const invites = v.invites ?? [];
  /**
   * Find the name of a person.
   *
   * @param id - The ID of the user, or `null`.
   * @returns "you", the name of the member, or "a former member" if the list
   *   of members does not have the user.
   */
  const nameOf = (id: string | null) =>
    id === meHex(app)
      ? 'you'
      : (people.find(m => m.userId === id)?.name ?? 'a former member');
  return html`<div class="head-row">
      <div><h1 class="title">Members</h1><p class="lede">${wsName(app.workspace)}, a household</p></div>
      ${isEarner(app) ? html`<button class="pill" @click=${() => inviteSheet(app)}>Invite someone <kbd>I</kbd></button>` : nothing}
    </div>
    <div class="list stack">${people.map(
      m => html`<div class="item">
      <span class="face ${m.me ? 'me' : ''}">${(m.name ?? '?').charAt(0).toUpperCase()}</span>
      <span>${m.me ? html`<span class="what">${m.name}</span><span class="tag">You</span>` : html`<a class="what" href="/members/${m.userId}">${m.name}</a>`}${m.nameIsUsername ? html`<span class="tag">Username</span>` : nothing}
        <span class="meta">${roleLabel(roles.find(r => r.id === m.role) ?? {preset: true, name: m.roleName})}${m.nameIsUsername ? `. Has no name in ${wsName(app.workspace)}` : ''}</span></span>
      ${m.me ? html`<span class="acts"><button class="link" @click=${() => nameSheet(app, m)}>Change your name</button><button class="link" @click=${() => leaveSheet(app, invites.length)}>Leave</button></span>` : html`<span></span>`}
    </div>`
    )}</div>
    ${
      invites.length
        ? html`<p class="day">Open invites</p>
      <div class="list">${invites.map(
        i => html`<div class="item"><span class="face asked">?</span>
        <span><span class="what">Joins as ${roleLabel(roles.find(r => r.id === i.role) ?? {preset: true, name: i.role})}</span>
          <span class="meta">${i.waiting ? 'A person waits for approval' : `Made by ${nameOf(i.by)}${i.madeAt ? ` on ${day(i.madeAt)}` : ''}. Works until ${day(i.expires)}`}</span></span>
        <button class="link" @click=${() => cancelInvite(app, i.id)}>Cancel</button></div>`
      )}</div>`
        : nothing
    }
    <p class="day">Roles</p>
    <div class="group">${roles.map(r => html`<div class="kv"><span><b>${roleLabel(r)}</b><br><span class="dim">${describeRole(r)}</span></span><span class="dim">${r.members === 0 ? 'Nobody yet' : r.members === 1 ? '1 person' : `${r.members} people`}</span></div>`)}
      ${isEarner(app) ? html`<div class="kv"><button class="link" @click=${() => roleSheet(app)}>Make a role</button></div>` : nothing}</div>
    ${error(app.error)}`;
}

/**
 * Cancel an open invite, and then load the lists again.
 *
 * @param app - The app.
 * @param id - The ID of the invite.
 */
function cancelInvite(app: App, id: string): void {
  void app.run(async () => {
    await call('cancelInvite', app.current, id);
    await load(app);
  });
}

// --- One member --------------------------------------------------------------

/**
 * Show the page of one member.
 *
 * @param app - The app.
 * @returns The page. It is empty until the members load.
 * @throws Malformed if a field has an incorrect type.
 */
export function member(app: App): TemplateResult {
  const v = state(app);
  const id = app.path.split('/')[2];
  loadOnce(v, app, () => void load(app));
  const m = (v.members ?? []).find(x => x.userId === id);
  if (!m)
    return v.members
      ? html`<h1 class="title">Not a member</h1><p class="lede">They are no longer in ${wsName(app.workspace)}. <a class="link" href="/members">Members</a></p>`
      : html``;
  const roles = v.roles ?? [];
  /**
   * Give the member a different role, after the password.
   *
   * @param role - The ID of the role.
   * @returns The result of `app.run`.
   */
  const setRole = (role: string) =>
    app.run(async () => {
      await call('setRole', app.current, id, role);
      await load(app);
    }, "Type your password to change a member's role.");
  return html`<h1 class="title">${m.name}</h1>
    <p class="lede">${roleLabel(roles.find(r => r.id === m.role) ?? {preset: true, name: m.role})} in ${wsName(app.workspace)}</p>
    <p class="day">Role</p>
    <div class="group" role="radiogroup" aria-label="Role">${roles.map(r => html`<label class="choice"><input type="radio" name="role" .checked=${m.role === r.id} ?disabled=${!isEarner(app) || app.busy} @change=${() => setRole(r.id)}><i></i><b>${roleLabel(r)}</b><small>${r.preset ? PRESETS[r.id] : describeRole(r).replace('Your own role: ', '')}</small></label>`)}</div>
    <p class="day">Fingerprint</p>
    <div class="code fp" aria-label="Fingerprint">${readers
      .str(m.fingerprint)
      .split(' ')
      .map(g => html`<b>${g}</b>`)}</div>
    <p class="help">Matches what ${m.name} sees under their own name? Then this is really ${m.name}'s account.</p>
    ${error(app.error)}
    ${
      isEarner(app)
        ? html`<p class="stack"><button class="link danger" @click=${() => removeSheet(app, m, (v.invites ?? []).length)}>Remove ${m.name} from ${wsName(app.workspace)}</button></p>
      <p class="help">${wsName(app.workspace)} then gets new keys, so ${m.name} cannot read the data that members add after that.</p>`
        : nothing
    }`;
}

/**
 * Make the line that tells that the open invites are canceled too.
 *
 * @param app - The app.
 * @param open - The number of open invites.
 * @returns The line, or `nothing` if there are no open invites.
 */
const invitesLine = (app: App, open: number) =>
  open
    ? html`<p class="dim">${wsName(app.workspace)}'s ${open === 1 ? 'open invite is' : `${open} open invites are`} canceled too. If people wait to join, invite them again.</p>`
    : nothing;

/**
 * Open the sheet that removes a member from the household.
 *
 * @param app - The app.
 * @param m - The member.
 * @param open - The number of open invites.
 */
function removeSheet(app: App, m: Member, open: number): void {
  /**
   * Remove the member, after the password, and then go to Members.
   *
   * @returns The result of `app.run`.
   */
  const remove = () =>
    app.run(async () => {
      await call('removeMember', app.current, m.userId);
      app.closeSheet();
      app.go('/members');
    }, 'Type your password to remove a member.');
  app.openSheet(
    () => html`<h2 class="title small">Remove ${m.name} from ${wsName(app.workspace)}?</h2>
    <p>${wsName(app.workspace)} gets new keys, so ${m.name} cannot read the data that members add after this. What ${m.name}'s devices saved before stays on them.</p>
    ${invitesLine(app, open)}
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill danger" ?disabled=${app.busy} @click=${remove}>Remove ${m.name}</button></div>`
  );
}

/**
 * Open the sheet where the user leaves the household.
 *
 * @param app - The app.
 * @param open - The number of open invites.
 */
function leaveSheet(app: App, open: number): void {
  const name = wsName(app.workspace);
  /**
   * Leave the household, after the password, and then go to the Log.
   *
   * @returns The result of `app.run`.
   */
  const leave = () =>
    app.run(async () => {
      await call('leave', app.current);
      app.closeSheet();
      await app.refresh();
      app.go('/');
    }, `Type your password to leave ${name}.`);
  app.openSheet(
    () => html`<h2 class="title small">Leave ${name}?</h2>
    <p>${name} goes from all your devices, and you cannot see the data that members add after that. To join again, you must get a new invite.</p>
    ${open ? html`<p class="dim">tallybound cancels ${name}'s open invites, in case you saw the links.</p>` : nothing}
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Stay</button><button class="pill danger" ?disabled=${app.busy} @click=${leave}>Leave ${name}</button></div>`
  );
}

/**
 * Open the sheet where the user changes the name that the other members see.
 *
 * @param app - The app.
 * @param m - The member who is the user.
 */
function nameSheet(app: App, m: Member): void {
  app.openSheet(() => {
    /**
     * Check the name, and then save it.
     *
     * @param e - The submit event.
     * @throws Malformed if the target of the event is not a form.
     */
    const submit = (e: SubmitEvent) => {
      e.preventDefault();
      const name = field(
        new FormData(readers.elementOf(e.target, HTMLFormElement)),
        'name'
      ).trim();
      void app.run(async () => {
        if (!name) throw new Error('Pick a name');
        if (Array.from(name).length > NAME_MAX)
          throw new Error(`Keep the name to ${NAME_MAX} characters`);
        await call('setDisplayName', app.current, name);
        app.closeSheet();
        await load(app);
      });
    };
    return html`<h2 class="title small">Your name in ${wsName(app.workspace)}</h2>
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>Name others see</span><input name="name" required .value=${m.nameIsUsername ? '' : m.name}></label></div>
        <p class="help">Only members' devices can read it. Until you pick one, they see your username.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Save</button></div>
      </form>`;
  });
}

// --- Invites -----------------------------------------------------------------

/**
 * Open the sheet that makes an invite link.
 *
 * The new member gets the role that the user selects. The first selection is
 * "spender".
 *
 * @param app - The app.
 */
export function inviteSheet(app: App): void {
  const v: {
    role: string;
    link?: string;
    until?: number;
    roles?: Result<'roles'>;
    copied?: boolean;
  } = {role: 'spender'};
  /**
   * Make the invite link, after the password.
   *
   * @param e - The submit event.
   */
  const make = (e: SubmitEvent) => {
    e.preventDefault();
    void app.run(async () => {
      v.link = await call('invite', app.current, v.role);
      v.until = Date.now() + INVITE_DAYS * 86400000;
    }, 'Type your password to invite a person.');
  };
  /**
   * Share the invite link. If the browser cannot share, copy the link.
   *
   * @returns The promise of the share or of the copy.
   */
  const share = () =>
    navigator.share
      ? navigator
          .share({
            title: `Join ${wsName(app.workspace)} on tallybound`,
            url: v.link,
          })
          .catch(() => {})
      : copy();
  /**
   * Copy the invite link.
   *
   * @returns The promise of the copy.
   */
  const copy = () => copyText(v, app, v.link ?? '');
  void call('roles', app.current).then(r => {
    v.roles = r;
    app.requestUpdate();
  });
  app.openSheet(() =>
    v.link
      ? html`<h2 class="title small">Invite someone to ${wsName(app.workspace)}</h2>
      <div class="group"><div class="kv"><span>Joins as</span><span>${roleLabel((v.roles ?? []).find(r => r.id === v.role) ?? {preset: true, name: v.role})}</span></div>
        <label class="field"><span>Invite link</span><input readonly .value=${v.link} @focus=${(e: Event) => readers.elementOf(e.target, HTMLInputElement).select()}></label></div>
      <div class="actions"><button class="pill" @click=${share}>Share link</button><button class="pill quiet" @click=${copy}>${v.copied ? 'Copied' : 'Copy'}</button></div>
      <p class="help">Works for one person until ${day(v.until ?? 0)}. Send it privately: whoever has it can ask to join. An earner's device lets them in the next time it syncs. Lost the link? Cancel this invite under Members and make a new one.</p>
      <div class="actions"><button class="pill quiet" @click=${() => {
        app.closeSheet();
        state(app).loaded = -1;
        app.requestUpdate();
      }}>Done</button></div>`
      : html`<h2 class="title small">Invite someone to ${wsName(app.workspace)}</h2>
      <form @submit=${make} novalidate>
        <p class="day">Joins as</p>
        <div class="group" role="radiogroup" aria-label="Role">${(v.roles ?? []).map(r => html`<label class="choice"><input type="radio" name="role" .checked=${v.role === r.id} @change=${() => (v.role = r.id)}><i></i><b>${roleLabel(r)}</b><small>${r.preset ? PRESETS[r.id] : describeRole(r).replace('Your own role: ', '')}</small></label>`)}</div>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Make invite link</button></div>
      </form>`
  );
}

/**
 * Open the sheet that makes a role.
 *
 * @param app - The app.
 */
function roleSheet(app: App): void {
  /**
   * Check the name, and then make the role, after the password.
   *
   * @param e - The submit event.
   * @throws Malformed if the target of the event is not a form.
   */
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(readers.elementOf(e.target, HTMLFormElement));
    const name = field(form, 'name').trim();
    const scopes = form.getAll('scope').map(String);
    void app.run(async () => {
      if (!name) throw new Error('Give the role a name');
      await call('defineRole', app.current, name, scopes);
      app.closeSheet();
      await load(app);
    }, 'Type your password to make a role.');
  };
  app.openSheet(
    () => html`<h2 class="title small">Make a role</h2>
    <form @submit=${submit} novalidate>
      <div class="group"><label class="field"><span>Name</span><input name="name" maxlength="40" required autofocus></label></div>
      ${KINDS.map(([entity, label]) => html`<p class="day">${label}</p><div class="checks">${ACTIONS.map(([action, l]) => html`<label class="check"><input type="checkbox" name="scope" value="${entity}:${action}"><i></i><span>${l}</span></label>`)}</div>`)}
      ${app.hasConsole ? html`<p class="day">Analytics</p><div class="checks"><label class="check"><input type="checkbox" name="scope" value="console:create"><i></i><span>SQL console</span></label></div>` : ''}
      <p class="help">If no box is ticked, it works as Viewer does: its members' devices keep no saved copy.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Make role</button></div>
    </form>`
  );
}
