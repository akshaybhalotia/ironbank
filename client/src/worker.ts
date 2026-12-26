// The database worker, one for each tab. One tab leads (a Web Lock decides).
// The worker of that tab holds the local databases and talks to the server,
// with live updates. The workers of other tabs send the calls of their page to
// it over a BroadcastChannel. When the leading tab closes, the lock goes to a
// different tab, which then leads.

import type {Engine, EngineEvent} from './engine.ts';
import * as readers from './check.ts';
import {workerScope} from './workerscope.ts';

// What pages can call. All other methods of the engine stay in the worker.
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

// The calls that are safe to run two times. If a call that is not in this set
// goes to a leader that closes before it answers, the call possibly ran
// already.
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
const channel = new BroadcastChannel('tallybound');
let engine: Engine | null = null;
let leader: string | null = null; // the ID of a different tab, while it leads
let visible = false;
const unsent: Call[] = []; // the calls of this page, before a leader is known
// The calls of this page that went to the leader and have no answer yet.
const sent = new Map<string, Call>();

const page = workerScope();
/**
 * Send a message to the page of this tab.
 *
 * @param m - The message.
 * @returns Nothing (the result of postMessage).
 */
const toPage = (m: unknown) => page.postMessage(m, []);

/**
 * Send the calls again after a change of leader.
 *
 * The calls that never went out go now. The calls that went out and have no
 * answer go again only if that is safe. The worker reports all other calls (an
 * invite, a rotation) to the page, and does not run them two times.
 */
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
            'Another tallybound tab closed before this finished. Check, then try again.',
          code: 'try_again',
        },
      });
  }
}

/**
 * Run a call on the engine of this tab.
 *
 * @param c - The call.
 * @returns The reply, with the result or the error. The function catches
 *   the errors, and puts them in the reply.
 */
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

/**
 * Send a call to the engine: here if this tab leads, or to the leader.
 *
 * If there is no leader yet, the call waits.
 *
 * @param c - The call.
 */
function dispatch(c: Call): void {
  if (engine) void answer(c).then(toPage);
  else if (!leader) unsent.push(c);
  else {
    sent.set(c.id, c);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel.postMessage({call: c, from: tab});
  }
}

// --- Live updates, while a tab is visible (one connection for each device)
// ---

const visibleTabs = new Set<string>();
let live: AbortController | null = null;

/**
 * Record if a tab is visible, and start or stop the live updates.
 *
 * @param fromTab - The ID of the tab.
 * @param isVisible - True if the tab is visible.
 */
function setVisible(fromTab: string, isVisible: boolean): void {
  if (isVisible) visibleTabs.add(fromTab);
  else visibleTabs.delete(fromTab);
  updateLive();
}

/**
 * Start or stop the live updates.
 *
 * The updates are live while a tab is visible and the engine is ready (signed
 * in and unlocked).
 */
function updateLive(): void {
  const wanted = visibleTabs.size > 0 && engine?.status === 'ready';
  if (wanted && !live) {
    // When the app opens or wakes, get the changes that it does not have first.
    void engine!.catchUp().catch(() => {});
    void keepLive((live = new AbortController()));
  } else if (!wanted && live) {
    live.abort();
    live = null;
  }
}

/**
 * Keep the live connection open until the controller aborts it.
 *
 * After each break, the worker waits before it connects again. The wait starts
 * at 1 second and doubles each time, to a maximum of 60 seconds.
 *
 * @param c - The controller that stops the connection.
 */
async function keepLive(c: AbortController): Promise<void> {
  for (let wait = 1000; !c.signal.aborted; wait = Math.min(wait * 2, 60000)) {
    await engine!.live(c.signal).catch(() => {});
    if (!c.signal.aborted) await new Promise(r => setTimeout(r, wait));
  }
}

// --- The leader ---

void navigator.locks.request('tallybound-leader', async () => {
  // These modules load only when this tab leads. A tab that follows never
  // starts libsodium or SQLite.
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
  resendUnanswered(); // the calls of this page, which now run here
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

// --- The page of this tab ---

page.addEventListener('message', ({data}: MessageEvent<Call>) => {
  if (data.method === 'visible') {
    visible = readers.bool(data.args[0]);
    data.args = [tab, visible];
  }
  dispatch(data);
});
