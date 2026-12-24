// Who may do what in a workspace, worked out from its log: a port of server/workspaces/projection.py.
// Same checks in the same order, so every device and the server give the same verdict and the same code
// (spec/vectors/rules-v1.json). Pure: no clocks, no storage. Content rules (rule 4) live elsewhere.

import * as wire from './wire.ts';
import * as readers from './check.ts';

type Bytes = Uint8Array;

const SPENDER_SCOPES = [
  ...['spend', 'refund', 'transfer', 'emi', 'debt', 'settle'].flatMap(e =>
    ['create', 'update', 'delete'].map(a => `${e}:${a}`)
  ),
  'import:create',
  'columns:create',
  'columns:update', // version 12: importing; undoing one is an earner's
  'view:create',
  'view:update',
  'view:delete', // content rules version 24: saved views (step 6, part 2, 3b)
  'export:create',
]; // version 25: exports
export const ROLE_PRESETS = new Map<string, Set<string>>([
  ['viewer', new Set(['export:create'])], // content rules version 25: everyone records the exports they make
  ['spender', new Set(SPENDER_SCOPES)],
  ['earner', new Set(['*'])],
]);
const ACTIONS = ['create', 'update', 'delete', 'restore']; // restore: content rules version 15, a deleted record back
export const PROFILE = 'profile'; // a member's display name here; its entity id is the member's user id
const ENTITY_TYPE = /^[a-z][a-z_]{0,31}$/;
const SCOPE = /^[a-z][a-z_]{0,31}:(create|update|delete)$/;

// An entry the protocol doesn't allow at this point in the log. `code` is shared with the server.
export class Invalid extends Error {
  code: string;
  constructor(code: string, message = '') {
    super(message || code);
    this.code = code;
  }
}

// A genuine change under content rules newer than the caller knows: not a verdict, the app is out of date.
export class NewerRules extends Error {}

type Member = {
  role: string;
  identityPk: Bytes;
  exchangePk: Bytes;
  active: boolean;
};
// `replaced`: revoked by its owner's key replacement, so it may certify again under the new key (review B.1.2).
type DeviceCert = {
  userId: string;
  signPk: Bytes;
  exchangePk: Bytes;
  notifyPk: Bytes;
  name: string;
  revoked: boolean;
  replaced?: boolean;
};
// nameBox isn't needed for verdicts; devices keep it to show role names.
// used: taken by a join, or cancelled.
export type Invite = {
  role: string;
  expires: number;
  used: boolean;
  invitePk: Bytes;
};
type Role = {scopes: Set<string>; nameBox: Bytes};

// Ids are hex strings in maps. Custom roles are named by their id's hex, as on the server.
export type State = {
  workspaceId: Bytes;
  kind: string;
  owner: string;
  createHash: Bytes | null;
  lastHash: Bytes | null;
  epoch: number;
  epochSince: Array<[number, number]>; // (first seq, epoch), oldest first
  members: Map<string, Member>;
  devices: Map<string, DeviceCert>;
  invites: Map<string, Invite>;
  roles: Map<string, Role>;
  keyCommitments: Map<number, Bytes>;
  rotationDue: boolean; // someone left, was removed, lost a device or replaced keys since the last rotation
};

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

// --- questions devices and the server ask -----------------------------------------------------------------

export function scopes(state: State, userId: string): Set<string> {
  const m = state.members.get(userId);
  if (!m || !m.active) return new Set();
  return (
    ROLE_PRESETS.get(m.role) ?? state.roles.get(m.role)?.scopes ?? new Set()
  );
}

// Whether a member writes the workspace, and so keeps a saved copy and may upload snapshots: recording an export
// doesn't count, since every role has it from version 25 (review A.14). The server's State.writes is the same test.
export const writes = (state: State, userId: string): boolean =>
  [...scopes(state, userId)].some(x => x !== 'export:create');

// Version 17: a recurring rule, and an occurrence waiting for a yes, are for whoever may add an entry a rule can make; the
// content rules check the kind (answer 2).
const REPEATS = ['spend', 'income', 'transfer', 'emi'].map(k => `${k}:create`);
const MODELS = ['head:update'];

// Records whose writing another scope decides: any one of these allows it (versions 17, 19, 20, 26). As projection.py's
// DERIVED, checked against rules-v1.json; the screens use allows() too (review C.2.1).
export const DERIVED: Record<string, string[]> = {
  rule: REPEATS,
  due: REPEATS,
  statement: ['transfer:create'], // whoever may pay the card (5b)
  draft: MODELS,
  draft_head: MODELS,
  model: MODELS,
  scenario: MODELS, // drafts and models, for earners
  snippet: ['console:create'], // whoever has the console
};

export function allows(
  s: ReadonlySet<string>,
  entityType: string,
  action: string
): boolean {
  if (s.has('*')) return true;
  const any = DERIVED[entityType];
  if (any) return any.some(x => s.has(x));
  return s.has(`${entityType}:${action === 'restore' ? 'create' : action}`); // whoever may add it may restore it
}

export const may = (
  state: State,
  userId: string,
  entityType: string,
  action: string
): boolean => allows(scopes(state, userId), entityType, action);

export const isMember = (state: State, userId: string) =>
  state.members.get(userId)?.active === true;

export function isEarner(state: State, userId: string): boolean {
  const m = state.members.get(userId);
  return !!m && m.active && m.role === 'earner';
}

// A display name (profile) is written only by its own member, whatever the role.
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

function epochAt(state: State, seq: number): number {
  let current = 0;
  for (const [since, epoch] of state.epochSince)
    if (since <= seq) current = epoch;
  return current;
}

const activeEarners = (state: State) =>
  [...state.members.values()].filter(m => m.active && m.role === 'earner')
    .length;

// --- reading fields ---------------------------------------------------------------------------------------

const get = (body: wire.Fields, name: string): unknown =>
  Object.hasOwn(body, name) ? body[name] : undefined;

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

function int(body: wire.Fields, name: string): number {
  const v = get(body, name);
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0)
    throw new Invalid('malformed', `${name} must be a non-negative integer`);
  return v;
}

function text(body: wire.Fields, name: string, maxLen: number): string {
  const v = get(body, name);
  const len = typeof v === 'string' ? Array.from(v).length : 0; // characters (code points), as Python counts them
  if (typeof v !== 'string' || !(0 < len && len <= maxLen))
    throw new Invalid(
      'malformed',
      `${name} must be text of at most ${maxLen} characters`
    );
  return v;
}

const isVersion1 = (body: wire.Fields) => get(body, 'v') === 1;

function validRole(state: State, role: string): string {
  if (ROLE_PRESETS.has(role) || state.roles.has(role)) return role;
  throw new Invalid('unknown_role', 'unknown role');
}

function decodeOrMalformed(data: Bytes): wire.Fields {
  try {
    return wire.decode(data);
  } catch (e) {
    if (e instanceof wire.WireError) throw new Invalid('malformed', e.message);
    throw e;
  }
}

// --- control entries --------------------------------------------------------------------------------------

// Apply one control entry at position `seq`. Returns the new state (the old one is untouched), or throws Invalid.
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
      throw new Invalid('malformed', 'create has no previous entry');
    const identityPk = bytes(body, 'identity_pk');
    const exchangePk = bytes(body, 'exchange_pk');
    const wsKind = get(body, 'kind');
    if (wsKind !== 'personal' && wsKind !== 'household')
      throw new Invalid('malformed', 'kind must be personal or household');
    if (
      !wire.verify(identityPk, wire.controlSigningInput(bodyBytes), signature)
    )
      throw new Invalid('bad_signature', 'bad signature');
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
    throw new Invalid('wrong_workspace', 'wrong workspace');
  const prev = get(body, 'prev');
  if (!(prev instanceof Uint8Array) || !wire.equal(prev, state.lastHash)) {
    throw new Invalid(
      'prev_mismatch',
      "prev doesn't match the previous control entry"
    );
  }
  const signerMember = state.members.get(signer);
  if (!signerMember || !signerMember.active)
    throw new Invalid('not_a_member', "signer isn't a member");
  if (
    !wire.verify(
      signerMember.identityPk,
      wire.controlSigningInput(bodyBytes),
      signature
    )
  ) {
    throw new Invalid('bad_signature', 'bad signature');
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
  let offEarner = false; // a role entry moved an earner off earner

  const requireEarner = () => {
    if (signerMember.role !== 'earner')
      throw new Invalid('earners_only', 'only an earner can do this');
  };

  if (kind === 'invite') {
    requireEarner();
    const inviteId = wire.hex(bytes(body, 'invite_id', 16));
    if (invites.has(inviteId))
      throw new Invalid('duplicate_id', 'invite id already used');
    const role = validRole(state, text(body, 'role', 40));
    if (personal && role !== 'viewer')
      throw new Invalid(
        'personal_viewers_only',
        'a personal workspace only takes viewers'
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
      throw new Invalid('invite_unusable', 'invite missing, used or cancelled');
    requireEarner();
    invites.set(inviteId, {...invite, used: true});
  } else if (kind === 'join') {
    requireEarner();
    const inviteId = wire.hex(bytes(body, 'invite_id', 16));
    const invite = invites.get(inviteId);
    if (!invite || invite.used)
      throw new Invalid('invite_unusable', 'invite missing, used or cancelled');
    const member = wire.hex(bytes(body, 'member', 16));
    if (members.get(member)?.active)
      throw new Invalid('already_a_member', 'already a member');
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
        "the join wasn't signed with the invite link's key"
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
      throw new Invalid('not_a_member', 'not a member');
    const role = validRole(state, text(body, 'role', 40));
    if (personal && role !== (member === state.owner ? 'earner' : 'viewer')) {
      throw new Invalid(
        'personal_viewers_only',
        'in a personal workspace the owner is the earner and everyone else a viewer'
      );
    }
    members.set(member, {...current, role});
    offEarner = current.role === 'earner' && role !== 'earner';
  } else if (kind === 'define-role') {
    requireEarner();
    const roleId = wire.hex(bytes(body, 'role_id', 16));
    if (roles.has(roleId))
      throw new Invalid('duplicate_id', 'role id already used');
    const scopeList = get(body, 'scopes');
    if (
      !Array.isArray(scopeList) ||
      !scopeList.every(s => typeof s === 'string' && SCOPE.test(s))
    ) {
      throw new Invalid('malformed', 'scopes must be entity:action strings');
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
      throw new Invalid('not_a_member', 'not a member');
    if (personal && member === state.owner)
      throw new Invalid(
        'owner_stays',
        "the owner can't leave their personal workspace"
      );
    members.set(member, {...current, active: false});
  } else if (kind === 'rotate') {
    requireEarner();
    if (int(body, 'epoch') !== state.epoch + 1)
      throw new Invalid('epoch_step', 'epoch must go up by one');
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
    // Once only, unless a key replacement revoked it: then the same device, signed for by the new key.
    if (
      had &&
      !(
        had.replaced &&
        had.userId === signer &&
        wire.equal(had.signPk, bytes(body, 'sign_pk'))
      )
    )
      throw new Invalid('duplicate_id', 'device already registered');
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
      throw new Invalid('not_own_device', "not one of the signer's devices");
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
      throw new Invalid('bad_proof', "the new key's proof doesn't verify");
    // Every other certificate the old key signed goes: one planted with a stolen key doesn't survive (review B.1.2).
    const keep = wire.hex(bytes(body, 'keep', 16));
    const kept = devices.get(keep);
    if (!kept || kept.userId !== signer || kept.revoked)
      throw new Invalid(
        'not_own_device',
        "keep must be one of the signer's current devices"
      );
    for (const [id, c] of devices)
      if (c.userId === signer && id !== keep && !c.revoked)
        devices.set(id, {...c, revoked: true, replaced: true});
    members.set(signer, {...signerMember, identityPk, exchangePk});
  } else {
    throw new Invalid('unknown_type', 'unknown control entry type');
  }

  // protocol.md, Inviting someone: these cancel every open invite. Whoever left or stopped being an earner, or holds a
  // lost device or the replaced keys, may have its link.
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
      'a workspace must keep at least one earner'
    );
  return next;
}

// --- data changes -----------------------------------------------------------------------------------------

export type Change = {
  envelope: wire.Fields;
  changeId: Bytes;
  deviceId: string;
  author: string;
  deviceSeq: number | null;
};

// Rules 1-3 of protocol.md "Validity" for a change at position `seq`. Rule 4 (content) is checked after decrypting.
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
    throw new Invalid('wrong_workspace', 'wrong workspace');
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
    throw new Invalid('malformed', 'bad entity type or action');
  }
  if (nonce.length !== 24 || ciphertext.length < 16)
    throw new Invalid('malformed', 'bad nonce or ciphertext');

  // Rule 1: a current certificate from this author, and a good signature.
  const cert = state.devices.get(deviceId);
  if (!cert || cert.revoked || cert.userId !== author)
    throw new Invalid(
      'device_not_current',
      "the device isn't a current device of the author"
    );
  if (
    !wire.verify(
      cert.signPk,
      wire.changeSigningInput(envelopeBytes, nonce, ciphertext),
      signature
    )
  ) {
    throw new Invalid('bad_signature', 'bad signature');
  }
  // Before rule 2: newer rules may give a role more scopes. After rule 1, so only a member's change can stop a device.
  if (rulesVersion > knownRules)
    throw new NewerRules(
      "a change follows content rules this app doesn't know yet"
    );

  // Rule 2: a member with the scope. A display name (profile) is written only by its own member, whatever the role.
  if (!mayWrite(state, author, entityType, entityId, action)) {
    throw new Invalid(
      'not_allowed',
      entityType === PROFILE
        ? 'members set only their own display name'
        : "the author's role doesn't allow this"
    );
  }

  // Rule 3: the epoch was current when the author last synced, or is current now.
  const epoch = int(env, 'epoch');
  const seenSeq = int(env, 'seen_seq');
  if (seenSeq >= seq)
    throw new Invalid('seen_seq_ahead', 'seen_seq is ahead of the log');
  if (epoch !== state.epoch && epoch !== epochAt(state, seenSeq))
    throw new Invalid('stale_epoch', 'stale key epoch');

  // Per-device counter: no gaps, so a dropped change is noticed. Queued changes have none.
  let deviceSeq: number | null = null;
  if (queued) {
    if (Object.hasOwn(env, 'device_seq'))
      throw new Invalid('malformed', 'queued changes have no device_seq');
  } else {
    deviceSeq = int(env, 'device_seq');
    if (deviceSeq !== lastDeviceSeq(deviceId) + 1)
      throw new Invalid('device_seq_gap', 'device_seq must go up by one');
  }
  int(env, 'client_time');
  return {envelope: env, changeId, deviceId, author, deviceSeq};
}

// --- judging a whole log, as in the shared vectors --------------------------------------------------------

export type VectorEntry = {
  kind: 'control' | 'change';
  body?: Bytes;
  envelope?: Bytes;
  nonce?: Bytes;
  ciphertext?: Bytes;
  signature: Bytes;
  queued?: boolean;
};

// Invalid entries are ignored and the rest carry on. Returns "accept" or the rejection code per entry.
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
