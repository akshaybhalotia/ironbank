// Who can do what in a workspace, as the log of the workspace shows it. This
// file is a port of server/workspaces/projection.py.
// It does the same checks in the same order. Thus each device and the server
// give the same verdict and the same code (spec/vectors/rules-v1.json).
// The code is pure: it does not use clocks or storage. The content rules
// (rule 4) are in a different file.

import * as wire from './wire.ts';
import * as readers from './check.ts';

type Bytes = Uint8Array;

const SPENDER_SCOPES = [
  ...['spend', 'refund', 'transfer', 'emi', 'debt', 'settle'].flatMap(e =>
    ['create', 'update', 'delete'].map(a => `${e}:${a}`)
  ),
  'import:create',
  'columns:create',
  'columns:update', // version 12: imports. Only an earner can undo an import.
  'view:create',
  'view:update',
  'view:delete', // content rules version 24: saved views (step 6, part 2, 3b)
  'export:create',
]; // version 25: exports
export const ROLE_PRESETS = new Map<string, Set<string>>([
  // Content rules version 25: all members record the exports that they make.
  ['viewer', new Set(['export:create'])],
  ['spender', new Set(SPENDER_SCOPES)],
  ['earner', new Set(['*'])],
]);
// The action `restore` (content rules version 15) puts a deleted record back.
const ACTIONS = ['create', 'update', 'delete', 'restore'];
// The entity type of the display name of a member in this workspace. Its
// entity ID is the user ID of the member.
export const PROFILE = 'profile';
const ENTITY_TYPE = /^[a-z][a-z_]{0,31}$/;
const SCOPE = /^[a-z][a-z_]{0,31}:(create|update|delete)$/;

/**
 * An entry that the protocol does not allow at this position in the log.
 *
 * The server uses the same `code`.
 */
export class Invalid extends Error {
  code: string;
  /**
   * Make the error.
   *
   * @param code - The rejection code, which the server also uses.
   * @param message - The message. If it is empty, the message is the code.
   */
  constructor(code: string, message = '') {
    super(message || code);
    this.code = code;
  }
}

/**
 * A change with a correct signature that follows content rules newer than the
 * caller knows.
 *
 * This is not a verdict. It tells that the app is out of date.
 */
export class NewerRules extends Error {}

type Member = {
  role: string;
  identityPk: Bytes;
  exchangePk: Bytes;
  active: boolean;
};
// If `replaced` is true, a key replacement by its owner revoked the
// certificate. Thus the device can get a certificate again under the new key
// (review B.1.2).
type DeviceCert = {
  userId: string;
  signPk: Bytes;
  exchangePk: Bytes;
  notifyPk: Bytes;
  name: string;
  revoked: boolean;
  replaced?: boolean;
};
// `used` is true if a join used the invite, or if a member canceled it.
export type Invite = {
  role: string;
  expires: number;
  used: boolean;
  invitePk: Bytes;
};
// The verdicts do not need `nameBox`. Devices keep it to show the names of
// roles.
type Role = {scopes: Set<string>; nameBox: Bytes};

// The maps use IDs as hex strings. The name of a custom role is the hex of its
// ID, as on the server.
export type State = {
  workspaceId: Bytes;
  kind: string;
  owner: string;
  createHash: Bytes | null;
  lastHash: Bytes | null;
  epoch: number;
  epochSince: Array<[number, number]>; // (first seq, epoch), the oldest first
  members: Map<string, Member>;
  devices: Map<string, DeviceCert>;
  invites: Map<string, Invite>;
  roles: Map<string, Role>;
  keyCommitments: Map<number, Bytes>;
  // True if, since the last rotation, a member left, lost a device or replaced
  // keys, or an earner removed a member.
  rotationDue: boolean;
};

/**
 * Make the state of a workspace before its first entry.
 *
 * @returns The empty state.
 */
export function emptyState(): State {
  return {
    workspaceId: new Uint8Array(),
    kind: '',
    owner: '',
    createHash: null,
    lastHash: null,
    epoch: 0,
    epochSince: [[0, 0]],
    members: new Map(),
    devices: new Map(),
    invites: new Map(),
    roles: new Map(),
    keyCommitments: new Map(),
    rotationDue: false,
  };
}

// --- questions that devices and the server ask -------------------------------

/**
 * Find the scopes of a member.
 *
 * @param state - The state of the workspace.
 * @param userId - The user ID of the member.
 * @returns The scopes of the role of the member. The set is empty if the user
 * is not an active member, or if the role is not known.
 */
export function scopes(state: State, userId: string): Set<string> {
  const m = state.members.get(userId);
  if (!m || !m.active) return new Set();
  return (
    ROLE_PRESETS.get(m.role) ?? state.roles.get(m.role)?.scopes ?? new Set()
  );
}

/**
 * Tell if a member writes to the workspace.
 *
 * A member who writes keeps a saved copy and can upload snapshots. The scope to
 * record an export does not count, because each role has it from version 25
 * (review A.14). The `State.writes` of the server is the same test.
 *
 * @param state - The state of the workspace.
 * @param userId - The user ID of the member.
 * @returns True if the member has a scope other than `export:create`.
 */
export const writes = (state: State, userId: string): boolean =>
  [...scopes(state, userId)].some(x => x !== 'export:create');

// Version 17: a recurring rule is for each member who can add an entry that a
// rule can make. An occurrence that waits for a yes is also for these members.
// The content rules check the kind (answer 2).
const REPEATS = ['spend', 'income', 'transfer', 'emi'].map(k => `${k}:create`);
const MODELS = ['head:update'];

// Records for which a different scope decides who writes them. Any one of these
// scopes lets a member write the record (versions 17, 19, 20, 26).
// This is the same as `DERIVED` in projection.py, and the test vectors in
// rules-v1.json check it. The screens also use `allows()` (review C.2.1).
export const DERIVED: Record<string, string[]> = {
  rule: REPEATS,
  due: REPEATS,
  statement: ['transfer:create'], // the members who can pay the card (5b)
  draft: MODELS,
  draft_head: MODELS,
  model: MODELS,
  scenario: MODELS, // drafts and models, for earners
  snippet: ['console:create'], // the members who have the console
};

/**
 * Tell if a set of scopes lets a member do an action on a type of record.
 *
 * @param s - The scopes.
 * @param entityType - The type of the record.
 * @param action - The action.
 * @returns True if the scopes let the member do the action.
 */
export function allows(
  s: ReadonlySet<string>,
  entityType: string,
  action: string
): boolean {
  if (s.has('*')) return true;
  const any = DERIVED[entityType];
  if (any) return any.some(x => s.has(x));
  // A member who can add a record can also restore it.
  return s.has(`${entityType}:${action === 'restore' ? 'create' : action}`);
}

/**
 * Tell if a member can do an action on a type of record.
 *
 * @param state - The state of the workspace.
 * @param userId - The user ID of the member.
 * @param entityType - The type of the record.
 * @param action - The action.
 * @returns True if the role of the member lets it do the action.
 */
export const may = (
  state: State,
  userId: string,
  entityType: string,
  action: string
): boolean => allows(scopes(state, userId), entityType, action);

/**
 * Tell if a user is an active member.
 *
 * @param state - The state of the workspace.
 * @param userId - The user ID.
 * @returns True if the user is an active member.
 */
export const isMember = (state: State, userId: string): boolean =>
  state.members.get(userId)?.active === true;

/**
 * Tell if a user is an active member with the earner role.
 *
 * @param state - The state of the workspace.
 * @param userId - The user ID.
 * @returns True if the user is an active earner.
 */
export function isEarner(state: State, userId: string): boolean {
  const m = state.members.get(userId);
  return !!m && m.active && m.role === 'earner';
}

/**
 * Tell if a member can do an action on a record.
 *
 * Only the member of a display name (profile) can write it. The role does not
 * change this.
 *
 * @param state - The state of the workspace.
 * @param userId - The user ID of the member.
 * @param entityType - The type of the record.
 * @param entityId - The ID of the record.
 * @param action - The action.
 * @returns True if the member can do the action.
 */
export function mayWrite(
  state: State,
  userId: string,
  entityType: string,
  entityId: string,
  action: string
): boolean {
  if (entityType !== PROFILE) return may(state, userId, entityType, action);
  return (
    entityId === userId &&
    (action === 'create' || action === 'update') &&
    isMember(state, userId)
  );
}

/**
 * Find the epoch that was current at a position in the log.
 *
 * @param state - The state of the workspace.
 * @param seq - The position in the log.
 * @returns The epoch.
 */
function epochAt(state: State, seq: number): number {
  let current = 0;
  for (const [since, epoch] of state.epochSince)
    if (since <= seq) current = epoch;
  return current;
}

/**
 * Count the active earners.
 *
 * @param state - The state of the workspace.
 * @returns The number of active earners.
 */
const activeEarners = (state: State) =>
  [...state.members.values()].filter(m => m.active && m.role === 'earner')
    .length;

// --- read the fields ---------------------------------------------------------

/**
 * Get a field of a body, but not a field that the prototype gives.
 *
 * @param body - The body.
 * @param name - The name of the field.
 * @returns The value, or undefined if the body does not have the field.
 */
const get = (body: wire.Fields, name: string): unknown =>
  Object.hasOwn(body, name) ? body[name] : undefined;

/**
 * Read a field as bytes.
 *
 * @param body - The body.
 * @param name - The name of the field.
 * @param size - The length that the bytes must have, or null for any length.
 * @returns The bytes.
 * @throws Invalid ('malformed') if the field is not bytes of that length.
 */
function bytes(
  body: wire.Fields,
  name: string,
  size: number | null = 32
): Bytes {
  const v = get(body, name);
  if (!(v instanceof Uint8Array) || (size !== null && v.length !== size)) {
    throw new Invalid(
      'malformed',
      size ? `${name} must be ${size} bytes` : `${name} must be bytes`
    );
  }
  return v;
}

/**
 * Read a field as an integer that is not negative.
 *
 * @param body - The body.
 * @param name - The name of the field.
 * @returns The integer.
 * @throws Invalid ('malformed') if the field is not an integer, or is negative.
 */
function int(body: wire.Fields, name: string): number {
  const v = get(body, name);
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0)
    throw new Invalid(
      'malformed',
      `${name} must be a whole number that is 0 or more`
    );
  return v;
}

/**
 * Read a field as text.
 *
 * @param body - The body.
 * @param name - The name of the field.
 * @param maxLen - The maximum number of characters.
 * @returns The text.
 * @throws Invalid ('malformed') if the field is not text, is empty, or has more
 * than `maxLen` characters.
 */
function text(body: wire.Fields, name: string, maxLen: number): string {
  const v = get(body, name);
  // characters (code points), as Python counts them
  const len = typeof v === 'string' ? Array.from(v).length : 0;
  if (typeof v !== 'string' || !(0 < len && len <= maxLen))
    throw new Invalid(
      'malformed',
      `${name} must be text with a maximum of ${maxLen} characters`
    );
  return v;
}

/**
 * Tell if a body is version 1.
 *
 * @param body - The body.
 * @returns True if the field `v` is 1.
 */
const isVersion1 = (body: wire.Fields) => get(body, 'v') === 1;

/**
 * Make sure that a role is a preset or a role that the workspace defines.
 *
 * @param state - The state of the workspace.
 * @param role - The role.
 * @returns The role.
 * @throws Invalid ('unknown_role') if the role is not known.
 */
function validRole(state: State, role: string): string {
  if (ROLE_PRESETS.has(role) || state.roles.has(role)) return role;
  throw new Invalid('unknown_role', 'unknown role');
}

/**
 * Decode canonical CBOR, and change a WireError into an Invalid error.
 *
 * @param data - The bytes.
 * @returns The fields.
 * @throws Invalid ('malformed') if the bytes are not canonical CBOR.
 */
function decodeOrMalformed(data: Bytes): wire.Fields {
  try {
    return wire.decode(data);
  } catch (e) {
    if (e instanceof wire.WireError) throw new Invalid('malformed', e.message);
    throw e;
  }
}

// --- control entries ---------------------------------------------------------

/**
 * Apply one control entry at position `seq`.
 *
 * @param state - The state before the entry.
 * @param bodyBytes - The body of the entry, as canonical CBOR.
 * @param signature - The signature of the body.
 * @param seq - The position of the entry in the log.
 * @returns The new state. The old state does not change.
 * @throws Invalid if the protocol does not allow the entry at this position.
 * @throws Malformed if a field has an incorrect type.
 */
export function applyControl(
  state: State,
  bodyBytes: Bytes,
  signature: Bytes,
  seq: number
): State {
  const body = decodeOrMalformed(bodyBytes);
  if (!isVersion1(body))
    throw new Invalid('unknown_version', 'unknown control version');
  const kind = get(body, 'type');
  const signer = wire.hex(bytes(body, 'signer', 16));
  int(body, 'time');
  const ws = bytes(body, 'workspace_id', 16);

  if (kind === 'create') {
    if (state.lastHash !== null)
      throw new Invalid('create_not_first', 'create must be the first entry');
    if (Object.hasOwn(body, 'prev'))
      throw new Invalid('malformed', 'a create entry must not have prev');
    const identityPk = bytes(body, 'identity_pk');
    const exchangePk = bytes(body, 'exchange_pk');
    const wsKind = get(body, 'kind');
    if (wsKind !== 'personal' && wsKind !== 'household')
      throw new Invalid('malformed', 'kind must be personal or household');
    if (
      !wire.verify(identityPk, wire.controlSigningInput(bodyBytes), signature)
    )
      throw new Invalid('bad_signature', 'the signature is not correct');
    const commitment = bytes(body, 'key_commitment');
    const hash = wire.controlHash(bodyBytes);
    return {
      ...emptyState(),
      keyCommitments: new Map([[0, commitment]]),
      workspaceId: ws,
      kind: wsKind,
      owner: signer,
      createHash: hash,
      lastHash: hash,
      members: new Map([
        [signer, {role: 'earner', identityPk, exchangePk, active: true}],
      ]),
    };
  }

  if (state.lastHash === null)
    throw new Invalid('create_not_first', 'the first entry must be create');
  if (!wire.equal(ws, state.workspaceId))
    throw new Invalid(
      'wrong_workspace',
      'the entry is for a different workspace'
    );
  const prev = get(body, 'prev');
  if (!(prev instanceof Uint8Array) || !wire.equal(prev, state.lastHash)) {
    throw new Invalid(
      'prev_mismatch',
      'prev is not the hash of the previous control entry'
    );
  }
  const signerMember = state.members.get(signer);
  if (!signerMember || !signerMember.active)
    throw new Invalid('not_a_member', 'the signer is not a member');
  if (
    !wire.verify(
      signerMember.identityPk,
      wire.controlSigningInput(bodyBytes),
      signature
    )
  ) {
    throw new Invalid('bad_signature', 'the signature is not correct');
  }

  const members = new Map(state.members);
  const devices = new Map(state.devices);
  const invites = new Map(state.invites);
  const roles = new Map(state.roles);
  let keyCommitments = state.keyCommitments;
  let epoch = state.epoch;
  let epochSince = state.epochSince;
  let rotationDue =
    state.rotationDue ||
    kind === 'remove' ||
    kind === 'leave' ||
    kind === 'replace-keys';
  const personal = state.kind === 'personal';
  let offEarner = false; // a role entry changed an earner to a different role

  /**
   * Make sure that the signer is an earner.
   *
   * @throws Invalid ('earners_only') if the signer is not an earner.
   */
  const requireEarner = () => {
    if (signerMember.role !== 'earner')
      throw new Invalid('earners_only', 'only an earner can do this');
  };

  if (kind === 'invite') {
    requireEarner();
    const inviteId = wire.hex(bytes(body, 'invite_id', 16));
    if (invites.has(inviteId))
      throw new Invalid('duplicate_id', 'there is an invite with this id');
    const role = validRole(state, text(body, 'role', 40));
    if (personal && role !== 'viewer')
      throw new Invalid(
        'personal_viewers_only',
        'an invite to a personal workspace must be for a viewer'
      );
    invites.set(inviteId, {
      role,
      expires: int(body, 'expires'),
      used: false,
      invitePk: bytes(body, 'invite_pk'),
    });
  } else if (kind === 'cancel-invite') {
    const inviteId = wire.hex(bytes(body, 'invite_id', 16));
    const invite = invites.get(inviteId);
    if (!invite || invite.used)
      throw new Invalid(
        'invite_unusable',
        'the invite is not there, or a person used it, or an earner canceled it'
      );
    requireEarner();
    invites.set(inviteId, {...invite, used: true});
  } else if (kind === 'join') {
    requireEarner();
    const inviteId = wire.hex(bytes(body, 'invite_id', 16));
    const invite = invites.get(inviteId);
    if (!invite || invite.used)
      throw new Invalid(
        'invite_unusable',
        'the invite is not there, or a person used it, or an earner canceled it'
      );
    const member = wire.hex(bytes(body, 'member', 16));
    if (members.get(member)?.active)
      throw new Invalid('already_a_member', 'the person is a member');
    const identityPk = bytes(body, 'identity_pk');
    const exchangePk = bytes(body, 'exchange_pk');
    const input = wire.joinSigningInput(
      ws,
      wire.fromHex(inviteId),
      wire.fromHex(member),
      identityPk,
      exchangePk
    );
    if (!wire.verify(invite.invitePk, input, bytes(body, 'proof', 64)))
      throw new Invalid(
        'bad_proof',
        'the key of the invite link did not sign the join entry'
      );
    members.set(member, {
      role: invite.role,
      identityPk,
      exchangePk,
      active: true,
    });
    invites.set(inviteId, {...invite, used: true});
  } else if (kind === 'role') {
    requireEarner();
    const member = wire.hex(bytes(body, 'member', 16));
    const current = members.get(member);
    if (!current || !current.active)
      throw new Invalid('not_a_member', 'the person is not a member');
    const role = validRole(state, text(body, 'role', 40));
    if (personal && role !== (member === state.owner ? 'earner' : 'viewer')) {
      throw new Invalid(
        'personal_viewers_only',
        'in a personal workspace, the owner is the earner and all other members are viewers'
      );
    }
    members.set(member, {...current, role});
    offEarner = current.role === 'earner' && role !== 'earner';
  } else if (kind === 'define-role') {
    requireEarner();
    const roleId = wire.hex(bytes(body, 'role_id', 16));
    if (roles.has(roleId))
      throw new Invalid('duplicate_id', 'there is a role with this id');
    const scopeList = get(body, 'scopes');
    if (
      !Array.isArray(scopeList) ||
      !scopeList.every(s => typeof s === 'string' && SCOPE.test(s))
    ) {
      throw new Invalid(
        'malformed',
        'each scope must be text in the form entity:action'
      );
    }
    roles.set(roleId, {
      scopes: new Set(readers.listOf(scopeList, readers.str)),
      nameBox: bytes(body, 'name_box', null),
    });
  } else if (kind === 'remove' || kind === 'leave') {
    const member =
      kind === 'leave' ? signer : wire.hex(bytes(body, 'member', 16));
    if (kind === 'remove') requireEarner();
    const current = members.get(member);
    if (!current || !current.active)
      throw new Invalid('not_a_member', 'the person is not a member');
    if (personal && member === state.owner)
      throw new Invalid(
        'owner_stays',
        'the owner of a personal workspace must stay a member'
      );
    members.set(member, {...current, active: false});
  } else if (kind === 'rotate') {
    requireEarner();
    if (int(body, 'epoch') !== state.epoch + 1)
      throw new Invalid('epoch_step', 'epoch must increase by one');
    epoch = state.epoch + 1;
    epochSince = [...state.epochSince, [seq, epoch]];
    rotationDue = false;
    keyCommitments = new Map(state.keyCommitments).set(
      epoch,
      bytes(body, 'key_commitment')
    );
  } else if (kind === 'device') {
    const deviceId = wire.hex(bytes(body, 'device_id', 16));
    const had = devices.get(deviceId);
    // A device ID can occur only one time, unless a key replacement revoked it.
    // Then the same device can occur again, and the new identity key signs for
    // it.
    if (
      had &&
      !(
        had.replaced &&
        had.userId === signer &&
        wire.equal(had.signPk, bytes(body, 'sign_pk'))
      )
    )
      throw new Invalid('duplicate_id', 'there is a device with this id');
    devices.set(deviceId, {
      userId: signer,
      signPk: bytes(body, 'sign_pk'),
      exchangePk: bytes(body, 'exchange_pk'),
      notifyPk: bytes(body, 'notify_pk'),
      name: text(body, 'name', 60),
      revoked: false,
      replaced: false,
    });
  } else if (kind === 'revoke-device') {
    const deviceId = wire.hex(bytes(body, 'device_id', 16));
    const cert = devices.get(deviceId);
    if (!cert || cert.userId !== signer || cert.revoked)
      throw new Invalid(
        'not_own_device',
        'the device is not a device of the signer'
      );
    if (typeof get(body, 'lost') !== 'boolean')
      throw new Invalid('malformed', 'lost must be true or false');
    devices.set(deviceId, {...cert, revoked: true});
    rotationDue ||= get(body, 'lost') === true;
  } else if (kind === 'replace-keys') {
    const identityPk = bytes(body, 'identity_pk');
    const exchangePk = bytes(body, 'exchange_pk');
    const proofInput = wire.replaceKeysProofInput(
      ws,
      signerMember.identityPk,
      identityPk,
      exchangePk
    );
    if (!wire.verify(identityPk, proofInput, bytes(body, 'proof', 64)))
      throw new Invalid('bad_proof', 'the proof of the new key is not correct');
    // Revoke all the other certificates that the old key signed, but not
    // `keep`. Thus a certificate that an attacker added with a stolen key does
    // not stay (review B.1.2).
    const keep = wire.hex(bytes(body, 'keep', 16));
    const kept = devices.get(keep);
    if (!kept || kept.userId !== signer || kept.revoked)
      throw new Invalid(
        'not_own_device',
        'keep must be an active device of the signer'
      );
    for (const [id, c] of devices)
      if (c.userId === signer && id !== keep && !c.revoked)
        devices.set(id, {...c, revoked: true, replaced: true});
    members.set(signer, {...signerMember, identityPk, exchangePk});
  } else {
    throw new Invalid('unknown_type', 'unknown control entry type');
  }

  // protocol.md, "Inviting someone": these entries cancel all the open invites.
  // Each person who left or stopped being an earner, or holds a lost device or
  // the replaced keys, possibly has the link of an invite.
  if (
    offEarner ||
    kind === 'remove' ||
    kind === 'leave' ||
    kind === 'replace-keys' ||
    (kind === 'revoke-device' && get(body, 'lost') === true)
  ) {
    for (const [id, invite] of invites)
      invites.set(id, {...invite, used: true});
  }

  const next: State = {
    ...state,
    lastHash: wire.controlHash(bodyBytes),
    members,
    devices,
    invites,
    roles,
    epoch,
    epochSince,
    keyCommitments,
    rotationDue,
  };
  if (activeEarners(next) === 0)
    throw new Invalid(
      'last_earner',
      'a workspace must have a minimum of one earner'
    );
  return next;
}

// --- data changes ------------------------------------------------------------

export type Change = {
  envelope: wire.Fields;
  changeId: Bytes;
  deviceId: string;
  author: string;
  deviceSeq: number | null;
};

/**
 * Do a check of rules 1 to 3 of protocol.md, "Validity", for a change at
 * position `seq`.
 *
 * The code checks rule 4 (content) after it decrypts the change.
 *
 * @param state - The state of the workspace.
 * @param envelopeBytes - The envelope, as canonical CBOR.
 * @param nonce - The nonce.
 * @param ciphertext - The ciphertext.
 * @param signature - The signature.
 * @param seq - The position of the change in the log.
 * @param lastDeviceSeq - A function that gives the last device seq of a device.
 * @param queued - True for a queued change, which has no device seq.
 * @param knownRules - The highest version of the content rules that the caller
 * knows.
 * @returns The change, with the decoded envelope.
 * @throws Invalid if the change does not obey rules 1 to 3.
 * @throws NewerRules if the change follows content rules newer than
 * `knownRules`.
 */
export function checkChange(
  state: State,
  envelopeBytes: Bytes,
  nonce: Bytes,
  ciphertext: Bytes,
  signature: Bytes,
  seq: number,
  lastDeviceSeq: (deviceId: string) => number,
  queued = false,
  knownRules = Infinity
): Change {
  const env = decodeOrMalformed(envelopeBytes);
  if (!isVersion1(env))
    throw new Invalid('unknown_version', 'unknown change version');
  const rulesVersion = int(env, 'rules');
  if (!wire.equal(bytes(env, 'workspace_id', 16), state.workspaceId))
    throw new Invalid(
      'wrong_workspace',
      'the entry is for a different workspace'
    );
  const changeId = bytes(env, 'change_id', 16);
  const deviceId = wire.hex(bytes(env, 'device_id', 16));
  const author = wire.hex(bytes(env, 'author', 16));
  const entityId = wire.hex(bytes(env, 'entity_id', 16));
  const entityType = get(env, 'entity_type');
  const action = get(env, 'action');
  if (
    typeof entityType !== 'string' ||
    !ENTITY_TYPE.test(entityType) ||
    typeof action !== 'string' ||
    !ACTIONS.includes(action)
  ) {
    throw new Invalid(
      'malformed',
      'the entity type or the action is not correct'
    );
  }
  if (nonce.length !== 24 || ciphertext.length < 16)
    throw new Invalid(
      'malformed',
      'the nonce or the ciphertext is not correct'
    );

  // Rule 1: the device has a current certificate from this author, and the
  // signature is correct.
  const cert = state.devices.get(deviceId);
  if (!cert || cert.revoked || cert.userId !== author)
    throw new Invalid(
      'device_not_current',
      'the device is not an active device of the author'
    );
  if (
    !wire.verify(
      cert.signPk,
      wire.changeSigningInput(envelopeBytes, nonce, ciphertext),
      signature
    )
  ) {
    throw new Invalid('bad_signature', 'the signature is not correct');
  }
  // Do this check before rule 2, because newer rules can give a role more
  // scopes. Do it after rule 1, so that only the change of a member can stop a
  // device.
  if (rulesVersion > knownRules)
    throw new NewerRules(
      'a change follows content rules that this app does not know yet'
    );

  // Rule 2: the author is a member with the scope. Only the member of a display
  // name (profile) can write it. The role does not change this.
  if (!mayWrite(state, author, entityType, entityId, action)) {
    throw new Invalid(
      'not_allowed',
      entityType === PROFILE
        ? 'a member can set only the display name of that member'
        : "the author's role does not allow this"
    );
  }

  // Rule 3: the epoch was current when the author last synced, or it is current
  // now.
  const epoch = int(env, 'epoch');
  const seenSeq = int(env, 'seen_seq');
  if (seenSeq >= seq)
    throw new Invalid(
      'seen_seq_ahead',
      'seen_seq is more than the last seq of the Log'
    );
  if (epoch !== state.epoch && epoch !== epochAt(state, seenSeq))
    throw new Invalid('stale_epoch', 'the key epoch is not the latest epoch');

  // Each device has a counter with no gaps, so that a check finds a lost
  // change. Queued changes do not have a counter.
  let deviceSeq: number | null = null;
  if (queued) {
    if (Object.hasOwn(env, 'device_seq'))
      throw new Invalid(
        'malformed',
        'a change in the queue must not have device_seq'
      );
  } else {
    deviceSeq = int(env, 'device_seq');
    if (deviceSeq !== lastDeviceSeq(deviceId) + 1)
      throw new Invalid('device_seq_gap', 'device_seq must increase by one');
  }
  int(env, 'client_time');
  return {envelope: env, changeId, deviceId, author, deviceSeq};
}

// --- the verdict on a full log, as in the shared vectors ---------------------

export type VectorEntry = {
  kind: 'control' | 'change';
  body?: Bytes;
  envelope?: Bytes;
  nonce?: Bytes;
  ciphertext?: Bytes;
  signature: Bytes;
  queued?: boolean;
};

/**
 * Find the verdict on each entry of a log, as in the shared test vectors.
 *
 * The function ignores the entries that are not valid, and continues with the
 * other entries.
 *
 * @param entries - The entries of the log, in sequence.
 * @returns For each entry, "accept" or the rejection code.
 * @throws An error that is not Invalid, if a check throws one.
 */
export function evaluate(entries: VectorEntry[]): string[] {
  let state = emptyState();
  const lastDeviceSeq = new Map<string, number>();
  return entries.map((e, i) => {
    const seq = i + 1;
    try {
      if (e.kind === 'control') {
        state = applyControl(state, e.body!, e.signature, seq);
      } else {
        const change = checkChange(
          state,
          e.envelope!,
          e.nonce!,
          e.ciphertext!,
          e.signature,
          seq,
          d => lastDeviceSeq.get(d) ?? 0,
          e.queued
        );
        if (change.deviceSeq !== null)
          lastDeviceSeq.set(change.deviceId, change.deviceSeq);
      }
      return 'accept';
    } catch (err) {
      if (err instanceof Invalid) return err.code;
      throw err;
    }
  });
}
