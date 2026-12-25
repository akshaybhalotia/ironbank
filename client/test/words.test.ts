// The tests of what the screens say and check, in Node. The tests examine
// words, usernames, the recovery-code check, roles, devices and notifications.
// They also examine the month of a budget head, and the reconcile line of
// Books.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import type {Node} from 'typescript/ast';
import * as w from '../src/ui/words.ts';

const NOW = Date.UTC(2026, 11, 8, 12);

/**
 * Make the row of a notification, for a household with the name Home.
 *
 * @param n - The notification.
 * @returns The row.
 */
function homeNote(n: Record<string, unknown>): w.NoteRow {
  return w.noteRow(n, 'Home');
}

/**
 * Make the months of a target before today, with the money of one month put
 * in and left.
 *
 * @param put - The money put in.
 * @returns The months.
 */
function putBefore(
  put: number
): Array<{start: string; put: number; left: number}> {
  return [{start: '2026-11-01', put, left: put}];
}

/**
 * Make the title of a change, in a household with the name Home.
 *
 * @param entityType - The type of the changed record.
 * @param fields - The fields that the change changed.
 * @param action - What the change did.
 * @returns The title.
 */
function changeTitle(
  entityType: string,
  fields: string[],
  action = 'update'
): string {
  return w.changeTitle({entity_type: entityType, action, fields}, 'Home');
}

test('messages become sentences', () => {
  assert.equal(
    w.sentence(new Error('no new device is waiting with that code')),
    'No new device is waiting with that code.'
  );
  assert.equal(w.sentence('Already one?'), 'Already one?');
});

test("days: the year only when it isn't this one", () => {
  assert.equal(w.day(Date.UTC(2026, 11, 7, 12), NOW), '7 Dec');
  assert.equal(w.day(Date.UTC(2025, 11, 7, 12), NOW), '7 Dec 2025');
});

test('usernames as the server takes them', () => {
  for (const ok of ['abc', 'owner.1', 'a-b_c', 'x'.repeat(40)])
    assert.equal(w.usernameProblem(ok), '', ok);
  for (const bad of ['ab', '-abc', 'Abc', 'x'.repeat(41), 'a b'])
    assert.notEqual(w.usernameProblem(bad), '', bad);
});

test('the recovery-code check forgives case, spaces, and I, L and O', () => {
  const code = '7KQM-2XRD-9F1A-4WNE-H3TB-6C0S-8VGZ-5YMR';
  assert.ok(w.groupsMatch(code, [2, 5], ['9fia', ' 6co s']));
  assert.ok(w.groupsMatch(code, [2, 5], ['9FLA', '6COS']));
  assert.ok(!w.groupsMatch(code, [2, 5], ['9F1A', '6C0T']));
  assert.ok(
    !w.groupsMatch(code, [2, 5], ['9F1A']),
    "a missing group doesn't match"
  );
});

test('sign-up asks for two different groups, in order', () => {
  for (const [a, b] of [
    [0, 0],
    [0.99, 0.99],
    [0.5, 0],
    [0.3, 0.7],
  ]) {
    let n = 0;
    const picks = w.pickGroups(() => [a, b][n++]);
    assert.equal(picks.length, 2);
    assert.ok(
      picks[0] < picks[1] && picks[0] >= 0 && picks[1] <= 7,
      String(picks)
    );
  }
});

test('roles in words', () => {
  assert.equal(w.roleLabel({preset: true, name: 'spender'}), 'Spender');
  assert.equal(
    w.describeRole({id: 'viewer', preset: true}),
    'Sees everything, changes nothing'
  );
  assert.equal(
    w.describeRole({
      preset: false,
      scopes: ['spend:create', 'refund:create', 'refund:update'],
    }),
    'Your own role: add spends; add, edit refunds'
  );
  assert.equal(
    w.describeRole({preset: false, scopes: []}),
    'Your own role: sees everything, changes nothing'
  );
});

test('workspaces and devices', () => {
  assert.equal(w.wsName({kind: 'personal', name: null}), 'Personal');
  assert.equal(w.wsName({kind: 'household', name: 'Home'}), 'Home');
  assert.equal(w.initial('  home'), 'H');
  assert.deepEqual(['Phone', 'iPad', 'Laptop (Firefox)'].map(w.deviceIcon), [
    'phone',
    'tablet',
    'laptop',
  ]);
  assert.equal(w.since(new Date(NOW - 30_000).toISOString(), NOW), 'just now');
  assert.equal(
    w.since(new Date(NOW - 5 * 60_000).toISOString(), NOW),
    '5 minutes ago'
  );
  assert.equal(
    w.lastUsed(new Date(NOW - 3600_000).toISOString(), NOW),
    'Last used today'
  );
  assert.equal(
    w.lastUsed(new Date(NOW - 95 * 86400_000).toISOString(), NOW),
    'Last used 3 months ago'
  );
});

test('problems and refused changes in words', () => {
  assert.equal(
    w.problemLine(214, 'bad_signature'),
    'Change 214 was changed after it was signed.'
  );
  assert.equal(
    w.problemLine(3, 'something_new'),
    'Change 3 was refused (something_new).'
  );
  assert.equal(
    w.changeTitle(
      {entity_type: 'workspace', action: 'update', fields: ['name']},
      'Home'
    ),
    'An edit to the name in Home'
  );
  assert.equal(
    w.changeTitle({entity_type: 'spend', action: 'create'}, 'Home'),
    'A spend in Home'
  );
  assert.equal(w.changeWhy('not_allowed'), 'Your role no longer allows this');
  assert.equal(
    w.changeWhy('anything_else'),
    'The rules did not allow it any more'
  );
});

test("snapshots in words: the download line, Status' details, and the earners' notification", () => {
  assert.equal(
    w.downloadLine('Home', {got: 3_200_000, size: 8_400_000}),
    'Downloading a saved copy of Home: 3.2 of 8.4 MB'
  );
  assert.equal(
    w.snapshotLine({
      kind: 'bad',
      seq: 3120,
      maker: "Partner's Phone",
      why: "its signature doesn't match",
    }),
    "The saved copy up to change 3,120, made by Partner's Phone, did not pass the check: its signature doesn't match. This device replayed the log instead."
  );
  assert.match(
    w.snapshotLine({kind: 'too_big', size: 214_000_000}),
    /^This device's saved copy, 214\.0 MB, is more than the server's limit of 200 MB/
  );
  const n = w.noteRow(
    {kind: 'snapshot-bad', maker: "Partner's Phone", madeAt: NOW},
    'Home'
  );
  assert.deepEqual(
    [n.what, n.path, n.label],
    ["Home's saved copy did not pass the check", '/settings/backups', 'Backups']
  );
  assert.equal(
    n.meta,
    `Made by Partner's Phone on ${w.day(NOW)}. Your devices use the log`
  );
});

test('checking a workspace in words: progress, the notice until dismissed, and Status', () => {
  assert.equal(
    w.checkWords('Home', {done: 1240, total: 3000}),
    'Checking Home: 1,240 of 3,000 changes replayed'
  );
  const n = {seq: 3120, madeAt: NOW, maker: "Partner's phone"};
  assert.equal(
    w.differedLine('Home', {...n, mine: true}, 'laptop'),
    `Home's saved copy of ${w.day(NOW)}, made by Partner's phone, was different from the log. This laptop now uses a copy rebuilt from the log.`
  );
  assert.match(
    w.differedLine('Home', {...n, replaced: true}, 'laptop'),
    /This laptop uploaded a new one, rebuilt from the log\.$/
  );
  assert.match(
    w.differedLine('Home', {...n, mine: true, replaced: true}, 'phone'),
    /This phone now uses a copy rebuilt from the log, and uploaded it in its place\.$/
  );
  assert.equal(
    w.differedLine('Home', {seq: 0, mine: true}, 'laptop'),
    "Home's copy on this laptop was different from the log. It now uses a copy rebuilt from the log."
  );
  assert.match(
    w.snapshotLine({
      kind: 'differed',
      seq: 3120,
      maker: "Partner's phone",
      at: NOW,
    }),
    /^The saved copy up to change 3,120, made by Partner's phone, was different from the log when this device checked it on /
  );
  assert.equal(
    w.noteRow(
      {kind: 'snapshot-bad', differed: true, maker: "Partner's phone"},
      'Home'
    ).what,
    "Home's saved copy was different from its log"
  );
});

test('notifications in words, and where each one opens', () => {
  assert.equal(w.dayLabel(NOW - 60_000, NOW), 'Today');
  assert.equal(w.dayLabel(NOW - 86_400_000, NOW), 'Yesterday');
  assert.equal(
    w.dayLabel(NOW - 3 * 86_400_000, NOW),
    w.day(NOW - 3 * 86_400_000, NOW)
  );
  const member = 'ab'.repeat(16);
  assert.deepEqual(
    homeNote({kind: 'joined', who: 'Housemate', member, roleName: 'spender'}),
    {
      what: 'Housemate joined Home as Spender',
      meta: 'Check their role and fingerprint',
      path: `/members/${member}`,
      label: 'Members',
    }
  );
  assert.equal(
    homeNote({kind: 'joined', member, roleName: 'Groceries only'}).what,
    'Someone new joined Home as Groceries only',
    'a custom role keeps its name'
  );
  assert.equal(
    homeNote({kind: 'role', roleName: 'viewer', byName: 'Partner'}).what,
    'Your role in Home is now Viewer'
  );
  assert.equal(
    homeNote({kind: 'role', roleName: 'viewer', byName: 'Partner'}).meta,
    'Changed by Partner'
  );
  assert.equal(
    homeNote({kind: 'cancelled', workspaceId: member}).path,
    `/waiting/${member}`
  );
  assert.deepEqual(
    [
      homeNote({kind: 'device-waiting', name: 'Tablet (Safari)'}).what,
      homeNote({kind: 'device-waiting'}).path,
    ],
    [
      'A new device waits for your approval: Tablet (Safari)',
      '/settings/devices',
    ]
  );
  assert.equal(
    homeNote({kind: 'device-revoked', name: 'Old phone', lost: true}).what,
    'Old phone was reported lost'
  );
  assert.equal(
    homeNote({kind: 'didnt-count', code: 'not_allowed'}).meta,
    'In Home. Your role no longer allows this'
  );
  assert.equal(
    homeNote({kind: 'server-problem', count: 2}).what,
    'The server stored 2 changes to Home that are not correct'
  );
  assert.deepEqual(
    [homeNote({kind: 'gone'}).path, homeNote({kind: 'let-in'}).path],
    ['/workspace', '/']
  );
  assert.equal(
    homeNote({kind: 'from-a-newer-version'}).what,
    'Something changed'
  );
});

test('search ranks exact matches, then word starts, then the rest', () => {
  const {matchRank} = w;
  assert.equal(matchRank('usd', 'USD'), 0);
  assert.equal(matchRank('dol', 'US dollar'), 1);
  assert.equal(matchRank('sav', 'Joint savings'), 1);
  assert.equal(matchRank('ollar', 'US dollar'), 2);
  assert.equal(matchRank('e', 'é'), null, 'accents count');
  assert.equal(matchRank('कि', 'का'), null, 'so do vowel signs');
  assert.equal(matchRank('वेत', 'दिसंबर का वेतन'), 1, 'any script');
  assert.equal(matchRank(' ', 'anything'), null);
});

test("an account's type, side and start day", () => {
  const {typeLabel, owes, isoDay, localDay} = w;
  assert.equal(typeLabel({type: 'pf'}), 'Provident fund');
  assert.equal(typeLabel({type: 'own', own_type: 'Gold'}), 'Gold');
  assert.deepEqual(
    [
      owes('card', false),
      owes('own', true),
      owes('own', false),
      owes('savings', true),
    ],
    [true, true, false, false]
  );
  assert.equal(isoDay('2026-12-01', new Date(2026, 11, 13).getTime()), '1 Dec');
  assert.equal(localDay(new Date(2026, 0, 5)), '2026-01-05');
});

test("a budget head's month: yearly and every few years spread, a target over the months left, this one included", () => {
  const inr = {currency: 'INR', minor: 2};
  assert.equal(w.perMonth({...inr, kind: 'monthly', amount: 800000}), 800000);
  assert.equal(
    w.perMonth({...inr, kind: 'yearly', amount: 1000000}),
    83333,
    'to the nearest paisa'
  );
  assert.equal(
    w.perMonth({...inr, kind: 'years', every: 3, amount: 3600000}),
    100000
  );
  const holiday = {...inr, kind: 'target', target: 12000000, by: '2027-11-30'};
  assert.equal(
    w.perMonth(holiday, '2026-12-17'),
    1000000,
    'the agreed figure: ₹1,20,000.00 by November 2027'
  );
  assert.equal(
    w.perMonth({...holiday, months: putBefore(100)}, '2026-12-17'),
    999992,
    'rounded up'
  );
  assert.equal(
    w.perMonth({...holiday, months: putBefore(12000000)}, '2026-12-17'),
    0,
    'saved'
  );
  // As months.ts gives it (review C.1.4). The money of this month does not
  // count against the target. After the date of the target, the month asks.
  assert.equal(
    w.perMonth(
      {
        ...holiday,
        months: [{start: '2026-12-01', put: 1000000, left: 1000000}],
      },
      '2026-12-17'
    ),
    1000000,
    'not ₹9,167'
  );
  assert.equal(
    w.perMonth({...holiday, by: '2026-10-31'}, '2026-12-17'),
    0,
    'past its date: the month asks instead'
  );
  assert.deepEqual(
    [
      w.kindLine({...inr, kind: 'monthly', amount: 800000}),
      w.kindLine({...inr, kind: 'yearly', amount: 1000000}),
      w.kindLine({...inr, kind: 'years', every: 3, amount: 3600000}),
      w.kindLine(holiday),
    ],
    [
      'Monthly, ₹8,000.00',
      'Yearly, ₹10,000.00',
      'Every 3 years, ₹36,000.00',
      'Save ₹1,20,000.00 by November 2027',
    ]
  );
  assert.equal(
    w.perMonth(holiday, '2026-12-28', 25),
    1090910,
    "the workspace's months: from the 25th, 11 left to the one named November"
  );
});

test("Budget rows: each kind's line, a target as its choices left it, and what repays a head that's over", () => {
  const inr = {currency: 'INR', minor: 2};
  const now = w.localDay().slice(0, 7);
  const name = new Date(
    +now.slice(0, 4),
    +now.slice(5, 7) - 1,
    1
  ).toLocaleDateString('en-GB', {month: 'long'});
  assert.deepEqual(
    [
      w.monthWord('2027-01', '2026-12-18'),
      w.monthWord('2028-01', '2026-12-18'),
      w.monthWord('2025-12', '2026-12-18'),
    ],
    ['January', 'January 2028', 'December 2025']
  );
  const target = {
    ...inr,
    kind: 'target',
    target: 25000000,
    by: '2029-03-31',
    refill: true,
    balance: 4750000,
  };
  assert.deepEqual(
    [
      w.headLine({...inr, kind: 'monthly', amount: 350000, balance: 100}, now),
      w.headLine(
        {...inr, kind: 'monthly', amount: 350000, balance: -30000},
        now
      ),
      w.headLine(
        {
          ...inr,
          kind: 'yearly',
          amount: 1800000,
          balance: 900000,
          month: {given: 150000},
        },
        now
      ),
      w.headLine(
        {
          ...inr,
          kind: 'years',
          every: 3,
          amount: 7200000,
          balance: 0,
          month: {given: 200000},
        },
        now
      ),
      w.headLine(
        {
          ...target,
          month: {
            state: 'saving',
            given: 750000,
            target: 25000000,
            by: '2029-03',
            put: 4750000,
          },
        },
        now
      ),
      w.headLine({...target, month: {state: 'waiting'}}, now),
      w.headLine({...target, month: {state: 'stopped', by: '2027-11'}}, now),
      w.headLine({...target, month: {state: 'reached', by: '2027-06'}}, now),
      w.headLine(
        {
          ...target,
          refill: false,
          balance: 4000000,
          month: {
            state: 'saving',
            given: 600000,
            target: 12000000,
            by: '2027-11',
            put: 6000000,
          },
        },
        now
      ),
    ],
    [
      'Monthly',
      `Monthly. ${name}'s money repays this first`,
      'Yearly, ₹1,500.00 a month',
      'Every 3 years, ₹2,000.00 a month',
      'Target by March 2029, ₹7,500.00 a month',
      'Waiting for a choice',
      'Target by November 2027, stopped',
      'Target by June 2027, reached',
      'Target by November 2027, ₹6,000.00 a month. ₹60,000.00 of ₹1,20,000.00 added',
    ]
  );
  assert.equal(
    w.headLede({
      ...target,
      month: {state: 'saving', given: 750000, by: '2029-03'},
    }),
    'Target by March 2029, ₹7,500.00 a month'
  );
});

test("Books' reconcile line: cash isn't counted; changed since and never balanced are left; the stamp takes the latest day", () => {
  assert.equal(w.toReconcile([]), null);
  assert.equal(w.toReconcile([{id: 'c', type: 'cash'}]), null);
  const savings = {id: 's', type: 'savings', balancedOn: '2026-12-07'};
  const card = {
    id: 'k',
    type: 'card',
    balancedOn: '2026-12-10',
    changedSince: true,
  };
  const deposit = {id: 'd', type: 'deposit'};
  const r = w.toReconcile([savings, {id: 'c', type: 'cash'}, card, deposit])!;
  assert.deepEqual([r.left.map(a => a.id), r.last], [['k', 'd'], '2026-12-10']);
  assert.deepEqual(w.toReconcile([savings, {...card, changedSince: false}]), {
    left: [],
    last: '2026-12-10',
  });
});

test("the income check's days, and a second amount's label", () => {
  const now = new Date(2026, 11, 18).getTime();
  assert.equal(w.daysWord(['2026-12-01', '2026-12-15'], now), '1 and 15 Dec');
  assert.equal(w.daysWord(['2026-12-01'], now), '1 Dec');
  assert.equal(
    w.daysWord(['2026-12-01', '2026-12-15', '2026-12-28'], now),
    '1, 15 and 28 Dec'
  );
  assert.equal(
    w.daysWord(['2026-12-28', '2027-01-03'], now),
    '28 Dec and 3 Jan 2027',
    'across two calendar months'
  );
  assert.equal(w.inMain('INR'), 'In Indian rupees');
});

test("a change that didn't count: a month's leftover, and a change to the workspace's record by the setting it changed", () => {
  assert.equal(
    changeTitle('leftover', ['month', 'account'], 'create'),
    "A month's leftover in Home"
  );
  assert.equal(
    changeTitle('workspace', ['expected']),
    'An edit to your expected income in Home'
  );
  assert.equal(
    changeTitle('workspace', ['ratio']),
    "An edit to Home's ratio in Home"
  );
  assert.equal(
    changeTitle('workspace', ['month_day']),
    "An edit to the month's day in Home"
  );
  assert.equal(
    changeTitle('workspace', ['currency'], 'create'),
    'An edit to the main currency in Home',
    "a personal workspace's first record"
  );
  assert.equal(
    changeTitle('workspace', ['name']),
    'An edit to the name in Home'
  );
  assert.equal(
    changeTitle('spend', ['amount']),
    'An edit to a spend in Home',
    'other types as before'
  );
});

test('refusals have words for every content type, workspace setting and code (review C.3.5)', async () => {
  const {CONTENT_TYPES, WORKSPACE_FIELDS} = await import('../src/content.ts');
  const {readFileSync} = await import('node:fs');
  for (const t of CONTENT_TYPES) assert.ok(w.worded.type(t), t);
  for (const k of WORKSPACE_FIELDS) assert.ok(w.worded.setting(k), k);
  const {API} = await import('typescript/sync');
  const {
    isConditionalExpression,
    isParenthesizedExpression,
    isReturnStatement,
    isStringLiteral,
  } = await import('typescript/ast');
  const source = readFileSync(
    new URL('../src/content.ts', import.meta.url),
    'utf8'
  );
  // Find each code that a rule returns. A code is text that the rule returns
  // directly, or as a branch of `?:`.
  const api = new API();
  const file = api.createSourceFile('content.ts', source);
  const codes = new Set<string>();
  /**
   * Add the codes in an expression that a rule returns.
   *
   * @param n - The node of the expression.
   */
  const returned = (n: Node): void => {
    if (isStringLiteral(n) && /^[a-z]+(?:_[a-z]+)*$/.test(n.text))
      codes.add(n.text);
    else if (isConditionalExpression(n))
      [n.whenTrue, n.whenFalse].forEach(returned);
    else if (isParenthesizedExpression(n)) returned(n.expression);
  };
  /**
   * Find each return statement under a node, and add its codes.
   *
   * @param n - The node.
   */
  const visit = (n: Node): void => {
    if (isReturnStatement(n) && n.expression) returned(n.expression);
    n.forEachChild(visit);
  };
  visit(file.sourceFile);
  file.dispose();
  api[Symbol.dispose]();
  assert.ok(codes.size > 30);
  for (const c of codes) assert.ok(w.worded.code(c), c);
});
