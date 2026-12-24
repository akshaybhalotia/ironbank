// The database worker, one per tab. One tab leads (a Web Lock decides): its worker holds the local databases and
// talks to the server, live updates included. Other tabs' workers pass their page's calls to it over a
// BroadcastChannel. When the leading tab closes, the lock passes to another tab, which takes over.

import type {Engine, EngineEvent} from './engine.ts';
import * as readers from './check.ts';
import {workerScope} from './workerscope.ts';

// What pages may call. Everything else on the engine stays inside the worker.
const CALLS = new Set([
  'status',
  'setup',
  'whoami',
  'newRecoveryCode',
  'signUp',
  'signIn',
  'resetSignIn',
  'passkeyOptions',
  'passkeys',
  'addPasskey',
  'reauthWithPasskey',
  'signInWithPasskey',
  'pushKey',
  'savePushSubscription',
  'removePushSubscription',
  'unlockWithRecoveryCode',
  'needsPassword',
  'requireReauth',
  'startPairing',
  'checkPairing',
  'waitingDevice',
  'approveDevice',
  'reauth',
  'changePassword',
  'recoveryCode',
  'replaceRecoveryCode',
  'signOut',
  'devices',
  'revokeDevice',
  'listWorkspaces',
  'createHousehold',
  'renameWorkspace',
  'setDisplayName',
  'attention',
  'dismissAttention',
  'members',
  'roles',
  'openInvites',
  'invite',
  'cancelInvite',
  'checkInvite',
  'requestJoin',
  'waitingToJoin',
  'forgetJoin',
  'setRole',
  'defineRole',
  'removeMember',
  'leave',
  'rotate',
  'workspaceProblems',
  'entity',
  'syncAll',
  'catchUp',
  'reverify',
  'forgetWorkspace',
  'isOnline',
  'notifications',
  'unreadNotifications',
  'markRead',
  'openAlert',
  'setMainCurrency',
  'accounts',
  'addAccount',
  'editAccount',
  'closeAccount',
  'reopenAccount',
  'deleteAccount',
  'addEntry',
  'editEntry',
  'giveHead',
  'deleteEntry',
  'emiFromTransfer',
  'importView',
  'saveColumns',
  'saveImport',
  'drain',
  'imports',
  'undoView',
  'undoImport',
  'headless',
  'stickers',
  'stickersOn',
  'setStickers',
  'accountEntries',
  'log',
  'markLogSeen',
  'reconcileView',
  'saveReconcileDraft',
  'saveReconcile',
  'memberAccounts',
  'sharing',
  'shareAccount',
  'budget',
  'analytics',
  'headMonth',
  'tags',
  'tagEntries',
  'retag',
  'pivot',
  'views',
  'saveView',
  'deleteView',
  'exportData',
  'viewExport',
  'exportStatus',
  'setExportRemind',
  'setAutoExport',
  'consoleCopy',
  'snippets',
  'saveSnippet',
  'deleteSnippet',
  'drafts',
  'draft',
  'startDraft',
  'editDraft',
  'setDay',
  'startEarly',
  'undoEarly',
  'planHead',
  'unplanHead',
  'splitHead',
  'projection',
  'scenarios',
  'newScenario',
  'saveScenario',
  'deleteScenario',
  'draftFromScenario',
  'bringUpToDate',
  'deleteDraft',
  'makeLive',
  'headEntries',
  'addGroup',
  'editGroup',
  'deleteGroup',
  'addHead',
  'editHead',
  'deleteHead',
  'history',
  'restore',
  'addDebt',
  'editDebt',
  'deleteDebt',
  'settleUp',
  'deleteSettle',
  'debts',
  'addRule',
  'changeRule',
  'ruleOnce',
  'stopRule',
  'deleteRule',
  'confirmDue',
  'skipDue',
  'repeating',
  'rulePage',
  'waitingDues',
  'reminderPrefs',
  'setReminderPrefs',
  'setStatementMinimum',
  'upcomingReminders',
  'addMove',
  'deleteMove',
  'addHeld',
  'deleteHeld',
  'setMonthDay',
  'setRatio',
  'setShares',
  'answerTarget',
  'setExpected',
  'answerLeftovers',
  'savedCopy',
  'checkWorkspace',
  'stopCheck',
  'dismissSnapshotNotice',
]);

// Calls safe to run twice. Any other call, sent to a leader that closed before answering, may have run already.
const SAFE_AGAIN = new Set([
  'status',
  'whoami',
  'needsPassword',
  'checkPairing',
  'devices',
  'listWorkspaces',
  'attention',
  'members',
  'checkInvite',
  'waitingToJoin',
  'workspaceProblems',
  'entity',
  'syncAll',
  'catchUp',
  'visible',
  'waitingDevice',
  'openInvites',
  'isOnline',
  'roles',
  'passkeys',
  'pushKey',
  'savePushSubscription',
  'notifications',
  'unreadNotifications',
  'markRead',
  'openAlert',
  'accounts',
  'accountEntries',
  'log',
  'markLogSeen',
  'reconcileView',
  'saveReconcileDraft',
  'memberAccounts',
  'sharing',
  'setup',
  'newRecoveryCode',
  'requireReauth',
  'forgetJoin',
  'dismissAttention',
  'budget',
  'headEntries',
  'importView',
  'imports',
  'undoView',
  'headless',
  'stickers',
  'stickersOn',
  'history',
  'debts',
  'repeating',
  'rulePage',
  'waitingDues',
  'reminderPrefs',
  'upcomingReminders',
  'savedCopy',
  'stopCheck',
  'dismissSnapshotNotice',
]);

type Call = {id: string; method: string; args: unknown[]};
type Reply = {
  id: string;
  result?: unknown;
  error?: {message: string; code?: string};
};

const tab = crypto.randomUUID();
const channel = new BroadcastChannel('ironbank');
let engine: Engine | null = null;
let leader: string | null = null; // another tab's id, while it leads
let visible = false;
const unsent: Call[] = []; // this page's calls, before any leader is known
const sent = new Map<string, Call>(); // this page's calls, sent to the leader and not yet answered

const page = workerScope();
const toPage = (m: unknown) => page.postMessage(m, []);

// After a change of leader: calls never sent go out now; sent ones that weren't answered go again only if that's
// safe. Anything else (an invite, a rotation) is reported, not run twice.
function resendUnanswered(): void {
  const lost = [...sent.values()];
  sent.clear();
  for (const c of unsent.splice(0)) dispatch(c);
  for (const c of lost) {
    if (SAFE_AGAIN.has(c.method)) dispatch(c);
    else
      toPage({
        id: c.id,
        error: {
          message:
            'Another ironbank tab closed before this finished. Check, then try again.',
          code: 'try_again',
        },
      });
  }
}

async function answer(c: Call): Promise<Reply> {
  try {
    if (!CALLS.has(c.method) && c.method !== 'visible')
      throw new Error(`unknown call ${c.method}`);
    if (c.method === 'status') return {id: c.id, result: engine!.status};
    if (c.method === 'visible')
      return {
        id: c.id,
        result: setVisible(readers.str(c.args[0]), readers.bool(c.args[1])),
      };
    const method: unknown = Reflect.get(engine!, c.method);
    if (typeof method !== 'function')
      throw new Error(`unknown call ${c.method}`);
    return {id: c.id, result: await Reflect.apply(method, engine, c.args)};
  } catch (e) {
    const r = readers.isRec(e) ? e : {};
    return {
      id: c.id,
      error: {
        message: String(r.message ?? e),
        code: typeof r.code === 'string' ? r.code : undefined,
      },
    };
  }
}

function dispatch(c: Call): void {
  if (engine) void answer(c).then(toPage);
  else if (!leader) unsent.push(c);
  else {
    sent.set(c.id, c);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel.postMessage({call: c, from: tab});
  }
}

// --- live updates, while any tab is visible (one connection per device) -----------------------------------------

const visibleTabs = new Set<string>();
let live: AbortController | null = null;

function setVisible(fromTab: string, isVisible: boolean): void {
  if (isVisible) visibleTabs.add(fromTab);
  else visibleTabs.delete(fromTab);
  updateLive();
}

// Live while a tab is visible and the engine is ready (signed in and unlocked).
function updateLive(): void {
  const wanted = visibleTabs.size > 0 && engine?.status === 'ready';
  if (wanted && !live) {
    void engine!.catchUp().catch(() => {}); // on open or wake: catch up first
    void keepLive((live = new AbortController()));
  } else if (!wanted && live) {
    live.abort();
    live = null;
  }
}

async function keepLive(c: AbortController): Promise<void> {
  for (let wait = 1000; !c.signal.aborted; wait = Math.min(wait * 2, 60000)) {
    await engine!.live(c.signal).catch(() => {});
    if (!c.signal.aborted) await new Promise(r => setTimeout(r, wait));
  }
}

// --- leading ---------------------------------------------------------------------------------------------------

void navigator.locks.request('ironbank-leader', async () => {
  // Loaded only once this tab leads: a tab that follows never starts libsodium or SQLite.
  const [{Api}, {Engine}, {openStorage}] = await Promise.all([
    import('./api.ts'),
    import('./engine.ts'),
    import('./storage.ts'),
  ]);
  engine = new Engine(
    new Api(fetch.bind(globalThis)),
    await openStorage(true),
    location.origin
  );
  await engine.start();
  engine.on((e: EngineEvent) => {
    if (e.type === 'status') updateLive();
    toPage({event: e});
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel.postMessage({event: e});
  });
  leader = null;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
  channel.postMessage({leader: tab});
  resendUnanswered(); // this page's calls, now run here
  setVisible(tab, visible);
  return new Promise(() => {}); // lead until the tab closes
});

channel.addEventListener('message', async ({data}) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
  if (data.hello && engine) channel.postMessage({leader: tab});
  if (data.leader && !engine && data.leader !== leader) {
    leader = data.leader;
    resendUnanswered();
    dispatch({
      id: crypto.randomUUID(),
      method: 'visible',
      args: [tab, visible],
    });
  }
  if (data.call && engine)
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel.postMessage({reply: await answer(data.call), to: data.from});
  if (data.reply?.id && data.to === tab && sent.delete(data.reply.id))
    toPage(data.reply);
  if (data.event && !engine) toPage({event: data.event});
});
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
channel.postMessage({hello: tab});

// --- this tab's page ---------------------------------------------------------------------------------------------

page.addEventListener('message', ({data}: MessageEvent<Call>) => {
  if (data.method === 'visible') {
    visible = readers.bool(data.args[0]);
    data.args = [tab, visible];
  }
  dispatch(data);
});
